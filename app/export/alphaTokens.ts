/*
 * "Token + opacity" pairs in fills, strokes, shadows and text become separate color tokens with alpha: when
 * a bound fill is assigned, Figma resets its opacity to the variable's alpha, so "primary/main at 8 %" lives
 * only as its own variable `primary/main-08`.
 */

import type { IColorToken, IRgba, TColorRef, TLayerNode } from './capture/types.ts'

/**
 * The part of the export the derivation reads and rewrites: the palette and the trees of the sets and stories.
 */
export interface IAlphaTokensBundle {
  tokens: { colors: IColorToken[] }
  components: { variants: { tree: TLayerNode; darkTree?: TLayerNode }[] }[]
  stories?: { tree: TLayerNode }[]
}

const round = (value: number): number => Math.round(value * 10000) / 10000

/** Id of a derived token; `darkOpacity` is the dark mode's own alpha, when it differs from the light one. */
export function alphaTokenId(token: string, opacity: number, darkOpacity?: number): string {
  return darkOpacity === undefined ? `${token}@${opacity}` : `${token}@${opacity}|${darkOpacity}`
}

function derive(base: IColorToken, opacity: number, darkOpacity?: number): IColorToken {
  const percent = (value: number): number => Math.round(value * 100)
  const padded = (value: number): string => String(percent(value)).padStart(2, '0')
  const withAlpha = (color: IRgba, alpha: number): IRgba => ({
    r: color.r,
    g: color.g,
    b: color.b,
    a: round(color.a * alpha),
  })
  const code = base.code ?? base.id
  const perMode = darkOpacity !== undefined
  return {
    id: alphaTokenId(base.id, opacity, darkOpacity),
    name: perMode ? `${base.name}-${padded(opacity)}-${padded(darkOpacity)}` : `${base.name}-${padded(opacity)}`,
    light: withAlpha(base.light, opacity),
    dark: withAlpha(base.dark, darkOpacity ?? opacity),
    description: perMode
      ? `${base.name} at ${percent(opacity)} % opacity in the light mode and ${percent(darkOpacity)} % in the dark one: alpha(${code}, ${opacity}) and alpha(${code}, ${darkOpacity})`
      : `${base.name} at ${percent(opacity)} % opacity: alpha(${code}, ${opacity})`,
    ...(base.code === undefined ? {} : { code: alphaTokenId(base.code, opacity, darkOpacity) }),
    // A semi-transparent text color is still a text color.
    ...(base.text === undefined ? {} : { text: base.text }),
  }
}

/**
 * Rewrites `{ token, opacity }` references to derived tokens (adding them to `bundle.tokens.colors`) and
 * removes fully transparent fills, strokes and shadows. Returns the added tokens.
 */
export function deriveAlphaTokens(bundle: IAlphaTokensBundle): IColorToken[] {
  const byId = new Map(bundle.tokens.colors.map((token) => [token.id, token]))
  const added = new Map<string, IColorToken>()
  const transparent = (ref: TColorRef): boolean =>
    Boolean(ref) && 'token' in ref && ref.opacity === 0 && (ref.darkOpacity ?? 0) === 0
  const rewrite = (ref: TColorRef): TColorRef => {
    if (!ref || !('token' in ref) || ref.opacity === undefined) return ref
    const base = byId.get(ref.token)
    if (!base) return ref
    if (ref.opacity >= 1 && (ref.darkOpacity ?? 1) >= 1) return { token: ref.token }
    const token = derive(base, ref.opacity, ref.darkOpacity)
    if (!added.has(token.id)) added.set(token.id, token)
    return { token: token.id }
  }
  const walk = (node: TLayerNode): void => {
    if (node.type === 'text' || node.type === 'svg') {
      if (node.color) node.color = rewrite(node.color)
      if (node.type === 'text' && node.decorationColor) node.decorationColor = rewrite(node.decorationColor)
      return
    }
    if (node.type !== 'frame') return
    node.fills = node.fills
      .filter((paint) => !(paint.kind === 'solid' && transparent(paint.color)))
      .map((paint) =>
        paint.kind === 'solid'
          ? { ...paint, color: rewrite(paint.color) }
          : { ...paint, stops: paint.stops.map((stop) => ({ ...stop, color: rewrite(stop.color) })) },
      )
    if (node.stroke) {
      if (transparent(node.stroke.color)) delete node.stroke
      else {
        node.stroke.color = rewrite(node.stroke.color)
        if (node.stroke.paint) {
          node.stroke.paint = {
            ...node.stroke.paint,
            stops: node.stroke.paint.stops.map((stop) => ({ ...stop, color: rewrite(stop.color) })),
          }
        }
      }
    }
    node.effects = node.effects
      .filter((effect) => effect.type === 'backgroundBlur' || !transparent(effect.color))
      .map((effect) => (effect.type === 'backgroundBlur' ? effect : { ...effect, color: rewrite(effect.color) }))
    for (const child of node.children) walk(child)
  }
  for (const component of bundle.components) {
    for (const variant of component.variants) {
      walk(variant.tree)
      if (variant.darkTree) walk(variant.darkTree)
    }
  }
  for (const story of bundle.stories ?? []) walk(story.tree)
  const tokens = [...added.values()].sort((a, b) => a.id.localeCompare(b.id))
  bundle.tokens.colors.push(...tokens)
  return tokens
}
