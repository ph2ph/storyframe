/*
 * Binding of layer colors to palette tokens by the pair of values of both modes (design, decision 3): a match
 * in only one mode is misleading, while the pair is unambiguous. Several tokens with the same pair: the choice
 * goes by token priority for the paint role and then by token path length, the order is deterministic.
 * Priorities and groups are set by the theme (the adapter): the core does not know how the project's token
 * paths are structured.
 */

import { colorKey } from './capture/css.ts'
import type { IColorToken, IRgba } from './capture/types.ts'

/** Index of palette pairs: pair key → tokens in export order. */
export type TPairIndex = Map<string, IColorToken[]>

/**
 * The bound token, its group, the fill opacity of a semi-transparent pair (with the dark mode's own one, if it
 * differs) and all candidates in rank order.
 */
export interface IPairMatch {
  token: string
  group: string
  opacity?: number
  darkOpacity?: number
  candidates: string[]
}

/** What the surroundings of a color say about its token: the neighbor's group and the components of the layer. */
export interface IPairHint {
  /** Token group a neighbor is already bound to: the label of a primary button is `primary.contrastText`. */
  prefer?: string
  /**
   * Components the layer belongs to, by its classes (`MuiSlider-track` is `Slider`): among equal tokens the
   * one of the component's own group wins, the track of a slider is `Slider.primaryTrack`, not
   * `LinearProgress.primaryBg`.
   */
  owners?: readonly string[]
}

export function pairKey(light: IRgba, dark: IRgba): string {
  return `${colorKey(light)}|${colorKey(dark)}`
}

/** Index of palette pairs: pair key → tokens in export order. */
export function buildPairIndex(colors: IColorToken[]): TPairIndex {
  const index: TPairIndex = new Map()
  for (const token of colors) {
    const key = pairKey(token.light, token.dark)
    const list = index.get(key) ?? []
    list.push(token)
    index.set(key, list)
  }
  return index
}

/** Token priority for a role (`text`, `stroke`, other roles count as fill); without a priority it goes last. */
function rank(role: string, token: IColorToken): number {
  return token.priority?.[role === 'text' || role === 'stroke' ? role : 'fill'] ?? Infinity
}

function compare(role: string): (a: IColorToken, b: IColorToken) => number {
  // `Infinity - Infinity` yields NaN: it is falsy, so the comparison moves on to the path length, as with equal
  // priority.
  return (a, b) => rank(role, a) - rank(role, b) || a.id.length - b.id.length || a.id.localeCompare(b.id)
}

function pick(candidates: IColorToken[], role: string, hint: IPairHint): IPairMatch {
  const sorted = [...candidates].sort(compare(role))
  // With equal priority the group a neighbor is already bound to wins: the label of a primary button is
  // `primary.contrastText`. Then the group of the layer's own component.
  const best = sorted.filter((token) => rank(role, token) === rank(role, sorted[0]))
  const kin = hint.prefer ? best.find((token) => (token.group ?? '') === hint.prefer) : undefined
  const own = hint.owners?.length ? best.find((token) => hint.owners!.includes(token.group ?? '')) : undefined
  const chosen = kin ?? own ?? sorted[0]
  return { token: chosen.id, group: chosen.group ?? '', candidates: sorted.map((token) => token.id) }
}

/** The alpha of the modes within this distance counts as one: `alpha(ink, .07)` against `alpha(white, .08)`. */
const SAME_ALPHA = 0.02

/**
 * Token for a color pair and a role (`fill` | `text` | `stroke`); `hint` is what the surroundings say, a
 * string is the token group of a neighbor. A semi-transparent pair is bound to the opaque token with a fill
 * `opacity`: this is how the theme writes hover backdrops, `alpha(main, 0.08)`. When the modes take different
 * alphas (a selected row is `alpha(main, 0.08)` in the light mode and `alpha(main, 0.16)` in the dark one), the
 * dark one comes as `darkOpacity`.
 */
export function matchPair(
  index: TPairIndex,
  light: IRgba,
  dark: IRgba,
  role: string,
  hint: IPairHint | string = {},
): IPairMatch | null {
  const surroundings = typeof hint === 'string' ? { prefer: hint } : hint
  const exact = index.get(pairKey(light, dark))
  if (exact && exact.length > 0) return pick(exact, role, surroundings)
  if (light.a < 1 && dark.a < 1) {
    const opaque = index.get(pairKey({ ...light, a: 1 }, { ...dark, a: 1 }))
    if (opaque && opaque.length > 0) {
      const match = { ...pick(opaque, role, surroundings), opacity: light.a }
      // A difference in the hundredths is rounding: the light alpha is taken for both modes.
      return Math.abs(light.a - dark.a) <= SAME_ALPHA ? match : { ...match, darkOpacity: dark.a }
    }
  }
  return null
}
