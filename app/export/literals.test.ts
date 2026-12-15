import { describe, expect, it } from 'vitest'
import type { IFrameNode, IRgba, IStoryExport, TLayerNode } from './capture/types.ts'
import { collectUnbound } from './dataset.ts'
import { checkBundle } from './invariants.ts'
import { emptyBundle } from './schema.ts'

const HOVER_LIGHT = { r: 0.2235, g: 0.2157, b: 0.2118, a: 1 }
const HOVER_DARK = { r: 0.898, g: 0.5647, b: 0.5412, a: 1 }
const SWATCH = { r: 0.949, g: 0.3176, b: 0.2392, a: 1 }

function frame(light: IRgba, dark: IRgba, children: TLayerNode[] = []): IFrameNode {
  return {
    type: 'frame',
    path: '',
    name: 'root',
    box: { x: 0, y: 0, w: 10, h: 10 },
    layout: { mode: 'none' },
    fills: [{ kind: 'solid', color: { light, dark } }],
    radius: { values: [0, 0, 0, 0] },
    effects: [],
    clip: false,
    children,
  }
}

const button = {
  id: 'Button',
  variants: [{ variant: { State: 'hover' }, tree: frame(HOVER_LIGHT, HOVER_DARK), signature: [] }],
}
const story = (id: string, tree: TLayerNode): IStoryExport => ({ id, name: id, storyUrl: '', tree })

describe('literal colors of an export', () => {
  it('lists every set and story of a pair and leaves it undecided without a word from the configuration', () => {
    const { colors } = collectUnbound([button], [story('card--composed', frame(HOVER_LIGHT, HOVER_DARK))])
    expect(colors).toHaveLength(1)
    expect(colors[0]).toMatchObject({ count: 2, owners: ['Button', 'card--composed'] })
    expect(colors[0]).not.toHaveProperty('allowed')
  })

  it('a pair named in literalColors is allowed wherever it occurs; a pair that matched nothing is stale', () => {
    const { colors, stale } = collectUnbound([button], [story('card--composed', frame(HOVER_LIGHT, HOVER_DARK))], {
      exceptions: {},
      literalColors: [
        { light: '#393736', dark: 'rgb(229, 144, 138)', reason: 'hover border: darken(main, 0.1)' },
        { light: '#123456', reason: 'left from an older theme' },
      ],
    })
    expect(colors[0].allowed).toBe('hover border: darken(main, 0.1)')
    expect(stale).toEqual(['#123456 / #123456'])
  })

  it('a pair is allowed by exceptions only when every set and story it occurs in has one', () => {
    const swatches = story('palette--brand', frame(SWATCH, SWATCH))
    const rules = { exceptions: { 'palette--brand': 'swatches of one mode' }, literalColors: [] }
    expect(collectUnbound([], [swatches], rules).colors[0].allowed).toBe('swatches of one mode')
    // The same color in a story without an exception keeps the pair undecided.
    const both = collectUnbound([], [swatches, story('card--composed', frame(SWATCH, SWATCH))], rules)
    expect(both.colors[0]).not.toHaveProperty('allowed')
  })

  it('the shadows of a frame linked to an effect style are not literals', () => {
    const shadow = { r: 0.2118, g: 0.1961, b: 0.1843, a: 0.12 }
    const paper = frame(SWATCH, SWATCH)
    paper.fills = []
    paper.effects = [
      { type: 'drop', color: { light: shadow, dark: shadow }, offset: { x: 0, y: 12 }, blur: 32, spread: 0 },
    ]
    expect(collectUnbound([], [story('menu', paper)]).colors).toHaveLength(1)
    paper.effectStyle = 'shadows.3'
    expect(collectUnbound([], [story('menu', paper)]).colors).toEqual([])
  })

  it('a set from the configuration fails the build on an undecided pair and passes on an allowed one', () => {
    const check = (allowed?: string) => {
      const bundle = emptyBundle()
      bundle.components = [
        {
          ...button,
          name: 'Inputs/Button',
          description: '',
          storyUrl: '',
          axes: [{ name: 'State', values: ['hover'] }],
          textProps: [],
          dependsOn: [],
        },
      ]
      bundle.report.unboundColors = [
        {
          light: HOVER_LIGHT,
          dark: HOVER_DARK,
          count: 1,
          where: ['Button State=hover'],
          owners: ['Button'],
          ...(allowed ? { allowed } : {}),
        },
      ]
      const violations: string[] = []
      const warnings: string[] = []
      checkBundle(
        bundle,
        { violation: (text) => violations.push(text), warning: (text) => warnings.push(text) },
        { bytes: 0, strictIds: ['Button'] },
      )
      return violations
    }
    expect(check()).toEqual(['Button: 1 unbound colors - add a token to the theme or an exception with a reason'])
    expect(check('hover border: darken(main, 0.1)')).toEqual([])
  })
})
