import { describe, expect, it } from 'vitest'
import {
  brighten,
  clipsContent,
  colorKey,
  firstFamily,
  isCollapsedTransform,
  layerText,
  minSizeOf,
  parseBackdropBlur,
  parseBoxShadow,
  parseBrightness,
  parseColor,
  parseLinearGradient,
  parseRadius,
  parseRepeatingLinearGradient,
  splitTopLevel,
} from './css.ts'

describe('CSS parsing', () => {
  it('colors: hex, rgb, rgba, short forms, transparent', () => {
    expect(parseColor('#403e3c')).toEqual({ r: 0.251, g: 0.2431, b: 0.2353, a: 1 })
    expect(parseColor('#fff')).toEqual({ r: 1, g: 1, b: 1, a: 1 })
    expect(parseColor('#00000080')?.a).toBeCloseTo(0.502, 3)
    expect(parseColor('rgb(64, 62, 60)')).toEqual(parseColor('#403e3c'))
    expect(parseColor('rgba(54, 50, 47, 0.08)')).toEqual({ r: 0.2118, g: 0.1961, b: 0.1843, a: 0.08 })
    expect(parseColor('rgba(220,34,11,.10)')?.a).toBe(0.1)
    expect(parseColor('rgb(0 0 0 / 0.5)')?.a).toBe(0.5)
    expect(parseColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 })
    expect(parseColor('radial-gradient(#fff, #000)')).toBeNull()
    expect(parseColor('currentColor')).toBeNull()
    expect(colorKey({ r: 0.251, g: 0.2431, b: 0.2353, a: 1 })).toBe('64,62,60,1')
  })

  it('shadows: several layers, inset, color first and last', () => {
    const effects = parseBoxShadow('inset 1px 2px 0 rgba(54, 50, 47, 0.2), rgb(0, 0, 0) 0px 2px 10px -1px')
    expect(effects).toHaveLength(2)
    expect(effects[0]).toMatchObject({ type: 'inner', offset: { x: 1, y: 2 }, blur: 0, spread: 0 })
    expect(effects[1]).toMatchObject({ type: 'drop', offset: { x: 0, y: 2 }, blur: 10, spread: -1 })
    expect(parseBoxShadow('none')).toEqual([])
  })

  it('radii, brightness, blur, gradient, family', () => {
    expect(parseRadius('11px', 80, 32)).toBe(11)
    expect(parseRadius('50%', 24, 24)).toBe(12)
    expect(parseBrightness('brightness(1.08)')).toBe(1.08)
    expect(parseBrightness('brightness(90%)')).toBe(0.9)
    expect(parseBrightness('none')).toBeNull()
    expect(brighten({ r: 0.5, g: 1, b: 0, a: 0.5 }, 1.1)).toEqual({ r: 0.55, g: 1, b: 0, a: 0.5 })
    expect(parseBackdropBlur('blur(3px)')).toBe(3)
    const gradient = parseLinearGradient('linear-gradient(90deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)')
    expect(gradient?.angle).toBe(90)
    expect(gradient?.stops.map((stop) => stop.pos)).toEqual([0, 1])
    expect(parseLinearGradient('linear-gradient(to right, #fff, #000)')?.stops[1]).toEqual({
      pos: 1,
      color: parseColor('#000'),
    })
    expect(parseLinearGradient('radial-gradient(#fff, #000)')).toBeNull()
    expect(firstFamily('Manrope, system-ui, -apple-system, "Segoe UI", sans-serif')).toBe('Manrope')
    expect(firstFamily('"JetBrains Mono", ui-monospace')).toBe('JetBrains Mono')
    expect(splitTopLevel('a, rgba(1, 2, 3, 0.5) b, c')).toEqual(['a', 'rgba(1, 2, 3, 0.5) b', 'c'])
  })

  it('transform that collapsed the element: scale(0) and squeeze along one axis, but not rotation', () => {
    // translateY(-100%) scale(0) of a closed slider value tooltip.
    expect(isCollapsedTransform('matrix(0, 0, 0, 0, 0, -32)')).toBe(true)
    expect(isCollapsedTransform('matrix(1, 0, 0, 0, 0, 0)')).toBe(true)
    expect(isCollapsedTransform('matrix(0.707107, 0.707107, -0.707107, 0.707107, 0, 0)')).toBe(false)
    expect(isCollapsedTransform('matrix(0.75, 0, 0, 0.75, 0, 0)')).toBe(false)
    expect(isCollapsedTransform('none')).toBe(false)
  })

  it('a repeating gradient is unrolled into an ordinary one over the whole gradient line', () => {
    const CLEAR = { r: 0, g: 0, b: 0, a: 0 }
    const LINE = { r: 0.2118, g: 0.1961, b: 0.1843, a: 0.08 }
    // A horizontal hatch on a 20 px wide box: a 4 px period, the last 1 px of it is the line.
    const hatch = parseRepeatingLinearGradient(
      'repeating-linear-gradient(90deg, rgba(0, 0, 0, 0), rgba(0, 0, 0, 0) 3px, rgba(54, 50, 47, 0.08) 3px, rgba(54, 50, 47, 0.08) 4px)',
      20,
      10,
    )
    expect(hatch?.angle).toBe(90)
    expect(hatch?.stops).toHaveLength(20)
    expect(hatch?.stops.slice(0, 5)).toEqual([
      { pos: 0, color: CLEAR },
      { pos: 0.15, color: CLEAR },
      { pos: 0.15, color: LINE },
      { pos: 0.2, color: LINE },
      { pos: 0.2, color: CLEAR },
    ])
    expect(hatch?.stops.at(-1)).toEqual({ pos: 1, color: LINE })

    // At 45 degrees the gradient line runs from corner to corner: 30·sin + 40·cos ≈ 49.5 px, eight periods of 7.
    const diagonal = parseRepeatingLinearGradient(
      'repeating-linear-gradient(45deg, rgba(0, 0, 0, 0) 0px, rgba(0, 0, 0, 0) 6px, rgb(54, 50, 47) 6px, rgb(54, 50, 47) 7px)',
      30,
      40,
    )
    expect(diagonal?.stops[1].pos).toBeCloseTo(6 / 49.4975, 3)
    expect(diagonal?.stops.at(-1)?.pos).toBe(1)
    expect(diagonal?.stops.every((stop, i, all) => i === 0 || stop.pos >= all[i - 1].pos)).toBe(true)

    // Positions in percent are fractions of the gradient line; a period of zero and a hatch too fine are not transferred.
    expect(
      parseRepeatingLinearGradient('repeating-linear-gradient(90deg, #000 0%, #fff 50%)', 20, 10)?.stops,
    ).toHaveLength(4)
    expect(parseRepeatingLinearGradient('repeating-linear-gradient(90deg, #000 2px, #fff 2px)', 20, 10)).toBeNull()
    expect(parseRepeatingLinearGradient('repeating-linear-gradient(90deg, #000, #fff 1px)', 2000, 10)).toBeNull()
    expect(parseRepeatingLinearGradient('linear-gradient(90deg, #000, #fff)', 20, 10)).toBeNull()
    expect(parseLinearGradient('repeating-linear-gradient(90deg, #000, #fff 4px)')).toBeNull()
  })
})

describe('minimum size', () => {
  it('keeps pixels above zero and drops what the browser leaves unresolved', () => {
    expect(minSizeOf('170px')).toBe(170)
    expect(minSizeOf('0.5px')).toBe(0.5)
    expect(minSizeOf('0px')).toBeUndefined()
    expect(minSizeOf('auto')).toBeUndefined()
    expect(minSizeOf('50%')).toBeUndefined()
    expect(minSizeOf('min-content')).toBeUndefined()
    expect(minSizeOf('min(170px, 100%)')).toBeUndefined()
    expect(minSizeOf('calc(100% - 16px)')).toBeUndefined()
  })
})

describe('layer text', () => {
  const style = (whiteSpace: string) => ({ whiteSpace }) as CSSStyleDeclaration

  it('collapses and trims spaces as the browser does', () => {
    expect(layerText('  Hello \n  world ', style('normal'))).toBe('Hello world')
    expect(layerText('ID: ', style('nowrap'))).toBe('ID:')
  })

  it('keeps spaces as written when white-space keeps them', () => {
    expect(layerText('ID: ', style('pre'))).toBe('ID: ')
    expect(layerText('a  b', style('pre-wrap'))).toBe('a  b')
    expect(layerText(' x ', style('break-spaces'))).toBe(' x ')
  })
})

describe('content clipping', () => {
  const style = (overflowX: string, overflowY: string) => ({ overflowX, overflowY }) as CSSStyleDeclaration

  it('clips when either axis is not visible: the shorthand of differing axes matches no single keyword', () => {
    expect(clipsContent(style('visible', 'visible'))).toBe(false)
    expect(clipsContent(style('hidden', 'hidden'))).toBe(true)
    // A drawer that scrolls vertically and hides the horizontal overflow: `overflow: hidden auto`.
    expect(clipsContent(style('hidden', 'auto'))).toBe(true)
    expect(clipsContent(style('visible', 'scroll'))).toBe(true)
  })

  it('takes the list of clipping values', () => {
    expect(clipsContent(style('auto', 'auto'), ['hidden', 'clip'])).toBe(false)
    expect(clipsContent(style('clip', 'visible'), ['hidden', 'clip'])).toBe(true)
  })
})
