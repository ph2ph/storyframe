/*
 * Parsing of CSS values into Figma units. The module is pure (no DOM, no Node): it is used both by the
 * converter in the catalog page and by the export builder in Node.
 */

import type { IRgba, TEffect } from './types.ts'

const NAMED: Record<string, string> = { transparent: 'rgba(0, 0, 0, 0)', white: '#ffffff', black: '#000000' }

/** Channel rounding: Figma stores colors in 0–1, comparison uses a tolerance of half an 8-bit channel step. */
export function channel(value: number): number {
  return Math.round(value * 10000) / 10000
}

/**
 * CSS color → RGBA 0–1: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()` with commas or spaces,
 * `transparent`. Everything else (gradients, `currentColor`, names) gives `null`.
 */
export function parseColor(input: string | null | undefined): IRgba | null {
  if (!input) return null
  const text = NAMED[input.trim().toLowerCase()] ?? input.trim()
  const hex = /^#([0-9a-f]{3,8})$/i.exec(text)
  if (hex) {
    const digits = hex[1]
    if (![3, 4, 6, 8].includes(digits.length)) return null
    const wide = digits.length <= 4 ? [...digits].map((d) => d + d).join('') : digits
    const part = (i: number) => parseInt(wide.slice(i, i + 2), 16) / 255
    return {
      r: channel(part(0)),
      g: channel(part(2)),
      b: channel(part(4)),
      a: wide.length === 8 ? channel(part(6)) : 1,
    }
  }
  const rgb = /^rgba?\(\s*([^)]+)\)$/i.exec(text)
  if (rgb) {
    const parts = rgb[1]
      .replace('/', ' ')
      .split(/[\s,]+/)
      .filter(Boolean)
    if (parts.length < 3) return null
    const byte = (value: string) => (value.endsWith('%') ? parseFloat(value) / 100 : parseFloat(value) / 255)
    const alpha =
      parts[3] === undefined ? 1 : parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])
    const result = {
      r: channel(byte(parts[0])),
      g: channel(byte(parts[1])),
      b: channel(byte(parts[2])),
      a: channel(alpha),
    }
    return [result.r, result.g, result.b, result.a].every((v) => Number.isFinite(v)) ? result : null
  }
  return null
}

export function isTransparent(color: IRgba | null): boolean {
  return color === null || color.a === 0
}

export function sameColor(a: IRgba, b: IRgba, epsilon = 1 / 512): boolean {
  return (
    Math.abs(a.r - b.r) < epsilon &&
    Math.abs(a.g - b.g) < epsilon &&
    Math.abs(a.b - b.b) < epsilon &&
    Math.abs(a.a - b.a) < epsilon
  )
}

/** Color key for indexes: channels in 8 bits, alpha to thousandths. */
export function colorKey(color: IRgba): string {
  const byte = (v: number) => Math.round(v * 255)
  return `${byte(color.r)},${byte(color.g)},${byte(color.b)},${Math.round(color.a * 1000) / 1000}`
}

export function parsePx(value: string | null | undefined): number {
  if (!value) return 0
  const number = parseFloat(value)
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : 0
}

/**
 * A computed `min-width` or `min-height` a Figma frame can keep: pixels above zero. The browser leaves `auto`,
 * keywords (`min-content`) and functions with a percentage (`min(170px, 100%)`) unresolved; such a minimum
 * depends on the parent and the frame gets none.
 */
export function minSizeOf(value: string): number | undefined {
  if (!/^\d+(\.\d+)?px$/.test(value)) return undefined
  const px = parsePx(value)
  return px > 0 ? px : undefined
}

/** Splits a CSS list by top-level commas (commas inside `rgba()` do not count). */
export function splitTopLevel(input: string, separator = ','): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of input) {
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (char === separator && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else current += char
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

/** Tokens of one shadow layer: the color may come first or last, `inset` anywhere. */
function shadowLayer(layer: string, color: (text: string) => IRgba | null): TEffect | null {
  const tokens = splitTopLevel(layer, ' ').filter(Boolean)
  const inset = tokens.includes('inset')
  const numbers: number[] = []
  let rgba: IRgba | null = null
  for (const token of tokens) {
    if (token === 'inset') continue
    const parsed = color(token)
    if (parsed) rgba = parsed
    else numbers.push(parsePx(token))
  }
  if (!rgba || numbers.length < 2) return null
  const [x, y, blur = 0, spread = 0] = numbers
  return { type: inset ? 'inner' : 'drop', color: { light: rgba, dark: rgba }, offset: { x, y }, blur, spread }
}

/** `box-shadow` → Figma effects (the color is a literal for both modes for now; the builder merges the modes). */
export function parseBoxShadow(value: string | null | undefined): TEffect[] {
  if (!value || value === 'none') return []
  return splitTopLevel(value)
    .map((layer) => shadowLayer(layer, parseColor))
    .filter((effect): effect is TEffect => effect !== null)
}

/** Radius of one corner: `px` or `%` of the smaller side (as the browser computes it for a circle). */
export function parseRadius(value: string, width: number, height: number): number {
  const first = value.trim().split(/\s+/)[0] ?? '0'
  if (first.endsWith('%')) return Math.round((parseFloat(first) / 100) * Math.min(width, height) * 100) / 100
  return parsePx(first)
}

/**
 * The computed `transform` collapses the element into a point or a line (`scale(0)` of a closed slider value
 * tooltip): the box is zero, but children and pseudo-elements keep their sizes from CSS.
 */
export function isCollapsedTransform(transform: string | null | undefined): boolean {
  const match = /matrix\(([^)]+)\)/.exec(transform ?? '')
  if (!match) return false
  const [a, b, c, d] = match[1].split(',').map((part) => parseFloat(part))
  return Math.abs(a * d - b * c) < 1e-6
}

/** Factor of `filter: brightness(k)`; `null` means there is no filter. */
export function parseBrightness(filter: string | null | undefined): number | null {
  const match = /brightness\(\s*([\d.]+)(%?)\s*\)/.exec(filter ?? '')
  if (!match) return null
  const value = parseFloat(match[1])
  return match[2] ? value / 100 : value
}

/** Applies brightness to a color: the channels are multiplied, alpha stays. */
export function brighten(color: IRgba, factor: number): IRgba {
  const clamp = (v: number) => channel(Math.min(1, Math.max(0, v * factor)))
  return { r: clamp(color.r), g: clamp(color.g), b: clamp(color.b), a: color.a }
}

/** Radius of `backdrop-filter: blur(n)`; `null` means there is no blur. */
export function parseBackdropBlur(filter: string | null | undefined): number | null {
  const match = /blur\(\s*([\d.]+)px\s*\)/.exec(filter ?? '')
  return match ? parseFloat(match[1]) : null
}

export interface ILinearGradient {
  angle: number
  stops: { pos: number; color: IRgba }[]
}

/**
 * `linear-gradient(90deg, c1 0%, c2 100%)` → angle and stops. Directions given as words (`to right`) are
 * converted to degrees; stops without a position are spread evenly. Other gradients give `null`.
 */
/** Direction of a linear gradient from its first argument, in degrees; the argument is removed from `parts`. */
function gradientAngle(parts: string[]): number {
  const first = parts[0] ?? ''
  if (/deg$/.test(first)) {
    parts.shift()
    return parseFloat(first)
  }
  if (first.startsWith('to ')) {
    const sides: Record<string, number> = { 'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270 }
    parts.shift()
    return sides[first] ?? 180
  }
  return 180
}

/** How many periods of a repeating gradient are unrolled; a finer hatch stays a warning. */
const MAX_GRADIENT_REPEATS = 120

/**
 * `repeating-linear-gradient(45deg, c1, c1 6px, c2 6px, c2 7px)` → an ordinary linear gradient over a box of
 * the given size with the period repeated along the whole gradient line. Figma has no repeating gradients, but
 * a hatch is the same stops laid one period after another. Stop positions are `px` or `%` of the gradient
 * line; a stop without a position takes the place between its neighbors, as in CSS. `null`: not such a
 * gradient, a zero period, or a hatch finer than `MAX_GRADIENT_REPEATS` periods.
 */
export function parseRepeatingLinearGradient(
  value: string | null | undefined,
  width: number,
  height: number,
): ILinearGradient | null {
  const match = /^repeating-linear-gradient\((.*)\)$/s.exec((value ?? '').trim())
  if (!match || width <= 0 || height <= 0) return null
  const parts = splitTopLevel(match[1])
  const angle = gradientAngle(parts)
  const radians = (angle * Math.PI) / 180
  // Length of the CSS gradient line: the corners of the box get the first and the last color.
  const length = Math.abs(width * Math.sin(radians)) + Math.abs(height * Math.cos(radians))
  const stops = parts.map((part) => {
    const tokens = splitTopLevel(part, ' ')
    const last = tokens[tokens.length - 1] ?? ''
    const placed = tokens.length > 1 && /(px|%)$/.test(last)
    const color = parseColor(placed ? tokens.slice(0, -1).join(' ') : part.trim())
    const at = !placed ? NaN : last.endsWith('%') ? (parseFloat(last) / 100) * length : parseFloat(last)
    return { color, at }
  })
  if (stops.length < 2 || stops.some((stop) => stop.color === null) || length <= 0) return null
  if (Number.isNaN(stops[0].at)) stops[0].at = 0
  if (Number.isNaN(stops[stops.length - 1].at)) stops[stops.length - 1].at = length
  for (let i = 1; i < stops.length - 1; i += 1) {
    if (!Number.isNaN(stops[i].at)) continue
    let next = i + 1
    while (Number.isNaN(stops[next].at)) next += 1
    const step = (stops[next].at - stops[i - 1].at) / (next - i + 1)
    for (let j = i; j < next; j += 1) stops[j].at = stops[i - 1].at + step * (j - i + 1)
  }
  const start = stops[0].at
  const period = stops[stops.length - 1].at - start
  const repeats = Math.ceil((length - start) / period)
  if (!(period > 0) || repeats > MAX_GRADIENT_REPEATS) return null
  const unrolled: ILinearGradient['stops'] = []
  for (let k = 0; k < repeats; k += 1) {
    for (const stop of stops) {
      const pos = (stop.at + k * period) / length
      // The last period ends at the end of the line: Figma clamps the stops to the unit range.
      unrolled.push({ pos: Math.min(1, Math.max(0, Math.round(pos * 10000) / 10000)), color: stop.color as IRgba })
      if (pos >= 1) return { angle, stops: unrolled }
    }
  }
  return { angle, stops: unrolled }
}

export function parseLinearGradient(value: string | null | undefined): ILinearGradient | null {
  const match = /^linear-gradient\((.*)\)$/s.exec((value ?? '').trim())
  if (!match) return null
  const parts = splitTopLevel(match[1])
  const angle = gradientAngle(parts)
  const stops = parts.map((part) => {
    const tokens = splitTopLevel(part, ' ')
    const color = parseColor(tokens[0]) ?? parseColor(tokens.slice(0, -1).join(' '))
    const position = tokens.find((token) => token.endsWith('%'))
    return { color, pos: position ? parseFloat(position) / 100 : NaN }
  })
  if (stops.some((stop) => stop.color === null) || stops.length < 2) return null
  return {
    angle,
    stops: stops.map((stop, i) => ({
      pos: Number.isNaN(stop.pos) ? i / (stops.length - 1) : stop.pos,
      color: stop.color as IRgba,
    })),
  }
}

/** Family from `font-family`: the first name without quotes. */
export function firstFamily(fontFamily: string | null | undefined): string {
  return (fontFamily ?? '')
    .split(',')[0]
    .trim()
    .replace(/^["']|["']$/g, '')
}

/** `white-space` values that keep spaces as written (a chip label `"ID: "` before the value). */
const KEEPS_SPACES = /^(pre|pre-wrap|break-spaces)$/

/** Text of a layer as the browser shows it: spaces collapse and trim unless `white-space` keeps them. */
export function layerText(raw: string, style: CSSStyleDeclaration): string {
  return KEEPS_SPACES.test(style.whiteSpace) ? raw : raw.replace(/\s+/g, ' ').trim()
}

/**
 * The element clips its content: an `overflow` other than `visible` on either axis. The computed shorthand
 * lists both axes when they differ (`hidden auto` of a drawer that scrolls only vertically) and matches no single
 * keyword, so the axes are read one by one. Figma has one clip flag for both axes.
 */
export function clipsContent(style: CSSStyleDeclaration, values = ['hidden', 'clip', 'auto', 'scroll']): boolean {
  return values.includes(style.overflowX) || values.includes(style.overflowY)
}
