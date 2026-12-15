/*
 * Merging the light and dark mode trees of one sample into a tree with color references: a pair of values
 * is looked up among the tokens (colorMatch), otherwise it stays as literals. The trees are structurally
 * identical (one DOM); a structure mismatch is a warning, and the light tree is taken.
 */

import type {
  IEffectToken,
  IFrameNode,
  INumberToken,
  IRgba,
  ISvgNode,
  ITextNode,
  TColorRef,
  TEffect,
  TLayerNode,
  TPaint,
} from './capture/types.ts'
import { matchPair, type TPairIndex } from './colorMatch.ts'

export interface IMergeReport {
  unbound: Map<string, { light: IRgba; dark: IRgba; count: number; where: Set<string> }>
  ambiguous: Map<string, { light: IRgba; dark: IRgba; candidates: string[]; chosen: string }>
  mismatches: string[]
}

/** Paint role of a color: the token priority is chosen by it. */
type TColorRole = 'fill' | 'text' | 'stroke'

/**
 * Surroundings of a color. `group` is the token group of the neighbors: the children of a primary button prefer
 * `primary.*` tokens. `owners` are the components of the nearest layer with classes (`MuiSlider-track` is
 * `Slider`): among equal tokens the component's own group wins.
 */
interface IMergeScope {
  group: string | undefined
  owners?: readonly string[]
  /**
   * The first tree of the merge is the dark one: the result keeps the layers and sizes of the dark mode, and
   * every color pair is read the other way round.
   */
  darkGeometry?: boolean
}

/**
 * Components named by the classes of a layer, `Block-element` with one capitalized library prefix:
 * `MuiSlider-track` and `MuiButtonBase-root` give `Slider` and `ButtonBase`.
 */
export function componentsOf(classes: readonly string[] | undefined): string[] {
  const names = new Set<string>()
  for (const name of classes ?? []) {
    const match = /^[A-Z][a-z0-9]*([A-Z][A-Za-z0-9]*)-[A-Za-z]/.exec(name)
    if (match) names.add(match[1])
  }
  return [...names]
}

/** A color written as literals of both modes; the capture of one mode writes its color into `light`. */
type TLiteralColor = Extract<TColorRef, { light: IRgba }>

type TLinearPaint = Extract<TPaint, { kind: 'linear' }>

export function createMergeReport(): IMergeReport {
  return { unbound: new Map(), ambiguous: new Map(), mismatches: [] }
}

function resolveColor(
  index: TPairIndex,
  report: IMergeReport,
  where: string,
  role: TColorRole,
  ownRef: TColorRef,
  otherRef: TColorRef,
  scope: IMergeScope,
): TColorRef {
  if (!ownRef || !otherRef) return ownRef ?? otherRef
  if ('token' in ownRef) return ownRef
  // The tree that gives the layers is the light one, unless the merge keeps the layers of the dark mode.
  const [lightRef, darkRef] = scope.darkGeometry ? [otherRef as TLiteralColor, ownRef] : [ownRef, otherRef]
  const light = lightRef.light
  const dark = (darkRef as TLiteralColor).light
  if (lightRef.approx || (darkRef as TLiteralColor).approx) return { light, dark, approx: true }
  const match = matchPair(index, light, dark, role, { prefer: scope.group, owners: scope.owners })
  if (match) {
    if (match.candidates.length > 1) {
      const key = `${match.token}|${match.candidates.join(',')}`
      if (!report.ambiguous.has(key))
        report.ambiguous.set(key, { light, dark, candidates: match.candidates, chosen: match.token })
    }
    scope.group ??= match.group
    if (match.opacity === undefined) return { token: match.token }
    return {
      token: match.token,
      opacity: match.opacity,
      ...(match.darkOpacity === undefined ? {} : { darkOpacity: match.darkOpacity }),
    }
  }
  const key = `${JSON.stringify(light)}|${JSON.stringify(dark)}`
  const entry = report.unbound.get(key) ?? { light, dark, count: 0, where: new Set<string>() }
  entry.count += 1
  if (entry.where.size < 5) entry.where.add(where)
  report.unbound.set(key, entry)
  return { light, dark }
}

function mergePaint(
  index: TPairIndex,
  report: IMergeReport,
  where: string,
  light: TPaint,
  dark: TPaint | undefined,
  scope: IMergeScope,
): TPaint {
  if (light.kind === 'solid') {
    return {
      kind: 'solid',
      color: resolveColor(
        index,
        report,
        where,
        'fill',
        light.color,
        dark?.kind === 'solid' ? dark.color : light.color,
        scope,
      ),
    }
  }
  return {
    kind: 'linear',
    angle: light.angle,
    stops: light.stops.map((stop, i) => ({
      pos: stop.pos,
      color: resolveColor(
        index,
        report,
        where,
        'fill',
        stop.color,
        dark?.kind === 'linear' ? (dark.stops[i]?.color ?? stop.color) : stop.color,
        scope,
      ),
    })),
  }
}

function mergeEffect(
  index: TPairIndex,
  report: IMergeReport,
  where: string,
  light: TEffect,
  dark: TEffect | undefined,
  scope: IMergeScope,
): TEffect {
  if (light.type === 'backgroundBlur') return light
  return {
    ...light,
    color: resolveColor(
      index,
      report,
      where,
      'fill',
      light.color,
      dark?.type === light.type ? dark.color : light.color,
      scope,
    ),
  }
}

type TShadow = Exclude<TEffect, { type: 'backgroundBlur' }>

/** The color a single-mode capture or a shadow token of one mode carries: both write it into `light`. */
function modeColor(ref: TColorRef): IRgba | null {
  return ref && 'light' in ref ? ref.light : null
}

function sameShadow(a: TEffect, b: TEffect): boolean {
  if (a.type === 'backgroundBlur' || b.type === 'backgroundBlur' || a.type !== b.type) return false
  const near = (x: number, y: number, epsilon: number): boolean => Math.abs(x - y) <= epsilon
  const ca = modeColor(a.color)
  const cb = modeColor(b.color)
  return (
    near(a.offset.x, b.offset.x, 0.01) &&
    near(a.offset.y, b.offset.y, 0.01) &&
    near(a.blur, b.blur, 0.01) &&
    near(a.spread, b.spread, 0.01) &&
    ca !== null &&
    cb !== null &&
    (['r', 'g', 'b', 'a'] as const).every((channel) => near(ca[channel], cb[channel], 0.005))
  )
}

/**
 * Shadow token whose shadows a frame carries: the same list in the light mode and, when the dark tree is
 * there, in the dark one, geometry and color alike. A theme shadow is an effect style in Figma, so such a
 * frame links to the style, and its shadow colors are not literals waiting for a palette token.
 */
export function matchEffectStyle(tokens: IEffectToken[], light: TEffect[], dark: TEffect[] | null): string | null {
  if (light.length === 0) return null
  const same = (own: TEffect[], theirs: TEffect[]): boolean =>
    own.length === theirs.length && own.every((effect, i) => sameShadow(effect, theirs[i]))
  return tokens.find((token) => same(light, token.light) && (dark === null || same(dark, token.dark)))?.id ?? null
}

/**
 * @param index index of palette pairs
 * @param where sample name for the report
 * @param light the tree that gives the layers and sizes: the light mode, or the dark one with
 *   `scope.darkGeometry`, when the result is the tree of the dark mode for the dark copy of a set
 * @param dark the tree of the other mode: only its colors are read
 * @param effectTokens shadow tokens of the theme: a frame with the shadows of one links to its effect style
 */
export function mergeTrees(
  index: TPairIndex,
  report: IMergeReport,
  where: string,
  light: TLayerNode,
  dark: TLayerNode | null,
  scope: IMergeScope = { group: undefined },
  effectTokens: IEffectToken[] = [],
): TLayerNode {
  if (!dark || dark.type !== light.type) {
    if (dark) report.mismatches.push(`${where}: dark mode structure differs at ${light.path || 'root'}`)
    dark = null
  }
  const at = `${where}${light.path ? ` ${light.path}` : ''}`
  // A layer with classes of its own names the components for itself and for the layers below without any.
  const named = componentsOf(light.classes)
  if (named.length > 0) scope = { ...scope, owners: named }
  switch (light.type) {
    case 'text':
      return {
        ...light,
        color: resolveColor(
          index,
          report,
          at,
          'text',
          light.color,
          (dark as ITextNode | null)?.color ?? light.color,
          scope,
        ),
        ...(light.decorationColor
          ? {
              decorationColor: resolveColor(
                index,
                report,
                at,
                'text',
                light.decorationColor,
                (dark as ITextNode | null)?.decorationColor ?? light.decorationColor,
                scope,
              ),
            }
          : {}),
      }
    case 'svg':
      return light.color
        ? {
            ...light,
            color: resolveColor(
              index,
              report,
              at,
              'text',
              light.color,
              (dark as ISvgNode | null)?.color ?? light.color,
              scope,
            ),
          }
        : light
    case 'instance':
      return light
    default: {
      // Root fill and stroke set the token group for the children: the label of a primary button takes
      // `primary.contrastText`.
      const fills = light.fills.map((paint, i) =>
        mergePaint(index, report, at, paint, (dark as IFrameNode | null)?.fills?.[i], scope),
      )
      const stroke = light.stroke
        ? {
            ...light.stroke,
            color: resolveColor(
              index,
              report,
              at,
              'stroke',
              light.stroke.color,
              (dark as IFrameNode | null)?.stroke?.color ?? light.stroke.color,
              scope,
            ),
            ...(light.stroke.paint
              ? {
                  paint: mergePaint(
                    index,
                    report,
                    at,
                    light.stroke.paint,
                    (dark as IFrameNode | null)?.stroke?.paint,
                    scope,
                  ) as TLinearPaint,
                }
              : {}),
          }
        : undefined
      const darkEffects = (dark as IFrameNode | null)?.effects ?? null
      // The shadows are compared without the background blur: a blurred surface (a dialog) still carries the
      // shadow of the theme, though the layer cannot link to the style then.
      const shadowsOf = (list: TEffect[]): TEffect[] => list.filter((effect) => effect.type !== 'backgroundBlur')
      // With the dark geometry the first tree is the dark one: the token is matched as (light, dark) all the same.
      const ownShadows = shadowsOf(light.effects)
      const otherShadows = darkEffects ? shadowsOf(darkEffects) : null
      const effectStyle = scope.darkGeometry
        ? otherShadows && matchEffectStyle(effectTokens, otherShadows, ownShadows)
        : matchEffectStyle(effectTokens, ownShadows, otherShadows)
      const effects = light.effects.map((effect, i) => {
        if (!effectStyle || effect.type === 'backgroundBlur')
          return mergeEffect(index, report, at, effect, darkEffects?.[i], scope)
        // The style carries the shadows: the colors stay the pair of both modes, without a search for a token.
        const other = darkEffects?.[i] as TShadow | undefined
        const own = modeColor(effect.color) as IRgba
        const theirs = (other && modeColor(other.color)) ?? own
        return { ...effect, color: scope.darkGeometry ? { light: theirs, dark: own } : { light: own, dark: theirs } }
      })
      const children = light.children.map((child, i) => {
        const darkChild = dark ? ((dark as IFrameNode).children[i] ?? null) : null
        if (dark && !darkChild) report.mismatches.push(`${where}: no layer in dark mode: ${child.path}`)
        return mergeTrees(
          index,
          report,
          where,
          child,
          darkChild,
          { group: scope.group, owners: scope.owners, darkGeometry: scope.darkGeometry },
          effectTokens,
        )
      })
      return { ...light, fills, stroke, effects, ...(effectStyle ? { effectStyle } : {}), children }
    }
  }
}

/**
 * Radii equal to a corner radius token get a reference to it (on all four corners); corners of at least half
 * the shorter side get the circle token, if the theme marked one.
 */
export function bindRadii(tree: TLayerNode, numbers: INumberToken[]): void {
  const radii = numbers.filter((token) => token.scope === 'radius')
  const visit = (node: TLayerNode): void => {
    if (node.type !== 'frame') return
    const [a, b, c, d] = node.radius.values
    if (a === b && b === c && c === d && a > 0) {
      const circle = radii.find((token) => token.circle)
      const exact = radii.find((token) => token.value === a)
      if (circle && a >= Math.min(node.box.w, node.box.h) / 2 - 0.01) node.radius.token = circle.id
      else if (exact) node.radius.token = exact.id
    }
    for (const child of node.children) visit(child)
  }
  visit(tree)
}
