import { describe, expect, it } from 'vitest'
import type {
  IColorToken,
  IEffectToken,
  IFrameNode,
  INumberToken,
  IRgba,
  IStroke,
  ITextNode,
  TEffect,
  TLayerNode,
  TPaint,
} from './capture/types.ts'
import { buildPairIndex, matchPair } from './colorMatch.ts'
import { bindRadii, componentsOf, createMergeReport, matchEffectStyle, mergeTrees } from './merge.ts'

const INK = { r: 0.251, g: 0.2431, b: 0.2353, a: 1 }
const BLUSH = { r: 0.8902, g: 0.5176, b: 0.4941, a: 1 }
const WHITE = { r: 1, g: 1, b: 1, a: 1 }
const CHARCOAL = { r: 0.102, g: 0.102, b: 0.102, a: 1 }

/** The fixtures' frame: solid fills and a stroke, as `frame()` builds it. */
type TFixtureFrame = IFrameNode & { fills: Extract<TPaint, { kind: 'solid' }>[]; stroke: IStroke }

// Groups and priorities as the MUI adapter sets them (`MUI_COLOR_PRIORITY`): the core does not parse token paths.
const COLORS = [
  {
    id: 'palette.primary.main',
    name: 'primary/main',
    light: INK,
    dark: BLUSH,
    description: '',
    group: 'primary',
    priority: { fill: 1, text: 2, stroke: 2 },
  },
  {
    id: 'palette.background.paper',
    name: 'background/paper',
    light: WHITE,
    dark: CHARCOAL,
    description: '',
    group: 'background',
    priority: { fill: 0 },
  },
  {
    id: 'palette.primary.contrastText',
    name: 'primary/contrastText',
    light: WHITE,
    dark: CHARCOAL,
    description: '',
    group: 'primary',
    priority: { text: 1 },
  },
  {
    id: 'palette.text.primary',
    name: 'text/primary',
    light: INK,
    dark: WHITE,
    description: '',
    group: 'text',
    priority: { text: 0 },
  },
] satisfies IColorToken[]

const lit = (color: IRgba) => ({ light: color, dark: color })

function frame(fill: IRgba, children: TLayerNode[] = [], dark = false): TFixtureFrame {
  return {
    type: 'frame',
    path: '',
    name: 'Button',
    box: { x: 0, y: 0, w: 80, h: 32 },
    layout: { mode: 'none' },
    fills: [{ kind: 'solid', color: lit(fill) }],
    stroke: { color: lit(dark ? BLUSH : INK), weights: [1, 1, 1, 1] },
    radius: { values: [11, 11, 11, 11] },
    effects: [],
    clip: false,
    children,
  }
}

function text(color: IRgba): ITextNode {
  return {
    type: 'text',
    path: '/0',
    name: 'Label',
    box: { x: 0, y: 0, w: 40, h: 20 },
    text: 'Button',
    style: {
      family: 'Manrope',
      weight: 700,
      sizePx: 13,
      lineHeightPx: 22,
      letterSpacingPx: 0,
      textCase: 'original',
      decoration: 'none',
      align: 'center',
    },
    color: lit(color),
    autoResize: 'both',
  }
}

describe('merging modes and tokens', () => {
  it('a pair matched in both modes becomes a token; a match in one mode only is not bound', () => {
    const index = buildPairIndex(COLORS)
    const report = createMergeReport()
    const merged = mergeTrees(
      index,
      report,
      'Button',
      frame(INK, [text(WHITE)]),
      frame(BLUSH, [text(CHARCOAL)], true),
    ) as TFixtureFrame & { children: ITextNode[] }
    expect(merged.fills[0].color).toEqual({ token: 'palette.primary.main' })
    expect(merged.stroke.color).toEqual({ token: 'palette.primary.main' })
    expect(merged.children[0].color).toEqual({ token: 'palette.primary.contrastText' })
    expect(report.unbound.size).toBe(0)

    // A translucent backdrop `alpha(primary.main, 0.08)` is a token with fill opacity.
    const soft = createMergeReport()
    const faded = mergeTrees(
      index,
      soft,
      'Button',
      frame({ ...INK, a: 0.08 }, []),
      frame({ ...BLUSH, a: 0.08 }, []),
    ) as TFixtureFrame
    expect(faded.fills[0].color).toEqual({ token: 'palette.primary.main', opacity: 0.08 })

    const lonely = createMergeReport()
    const half = mergeTrees(index, lonely, 'Button', frame(INK, []), frame(INK, [])) as TFixtureFrame
    expect(half.fills[0].color).toEqual({ light: INK, dark: INK })
    expect([...lonely.unbound.values()][0]).toMatchObject({ count: 2 })
  })

  it('the role resolves ambiguity: white on a surface is background for a fill, contrast text for text', () => {
    const index = buildPairIndex(COLORS)
    expect(matchPair(index, WHITE, CHARCOAL, 'fill')!.token).toBe('palette.background.paper')
    expect(matchPair(index, WHITE, CHARCOAL, 'text')!.token).toBe('palette.primary.contrastText')
    const report = createMergeReport()
    mergeTrees(index, report, 'Card', frame(WHITE, []), frame(CHARCOAL, []))
    expect([...report.ambiguous.values()][0]).toMatchObject({ chosen: 'palette.background.paper' })
  })

  it('priorities and groups come from the theme: token paths without dots and without the MUI scheme', () => {
    const SOFT = { r: 0.96, g: 0.96, b: 0.96, a: 1 }
    const DEEP = { r: 0.15, g: 0.15, b: 0.15, a: 1 }
    const index = buildPairIndex([
      { id: 'muted', name: 'muted', light: SOFT, dark: DEEP, description: '', group: 'muted' },
      {
        id: 'secondary',
        name: 'secondary',
        light: SOFT,
        dark: DEEP,
        description: '',
        group: 'secondary',
        priority: { fill: 0 },
      },
      { id: 'accent', name: 'accent', light: SOFT, dark: DEEP, description: '', group: 'accent' },
    ])
    // Priority decides before path length; without a priority, the shorter path wins, then alphabetical order.
    expect(matchPair(index, SOFT, DEEP, 'fill')).toMatchObject({ token: 'secondary', group: 'secondary' })
    expect(matchPair(index, SOFT, DEEP, 'text')!.candidates).toEqual(['muted', 'accent', 'secondary'])
    // With equal priority the neighbor's group wins.
    expect(matchPair(index, SOFT, DEEP, 'text', 'accent')!.token).toBe('accent')
    // Then the group of the layer's own component; the neighbor still comes first.
    expect(matchPair(index, SOFT, DEEP, 'text', { owners: ['accent'] })!.token).toBe('accent')
    expect(matchPair(index, SOFT, DEEP, 'text', { prefer: 'muted', owners: ['accent'] })!.token).toBe('muted')
  })

  it('a semi-transparent pair with a different alpha per mode is the opaque token with both opacities', () => {
    const index = buildPairIndex(COLORS)
    // `alpha(main, 0.08)` in the light mode and `alpha(main, 0.16)` in the dark one.
    expect(matchPair(index, { ...INK, a: 0.08 }, { ...BLUSH, a: 0.16 }, 'fill')).toMatchObject({
      token: 'palette.primary.main',
      opacity: 0.08,
      darkOpacity: 0.16,
    })
    // A difference in the hundredths is rounding: one opacity for both modes.
    const rounded = matchPair(index, { ...INK, a: 0.07 }, { ...BLUSH, a: 0.08 }, 'fill')
    expect(rounded).toMatchObject({ token: 'palette.primary.main', opacity: 0.07 })
    expect(rounded).not.toHaveProperty('darkOpacity')
    // An opaque color in one of the modes is not a transparent use of the token.
    expect(matchPair(index, INK, { ...BLUSH, a: 0.16 }, 'fill')).toBeNull()

    const report = createMergeReport()
    const merged = mergeTrees(
      index,
      report,
      'TableRow',
      frame({ ...INK, a: 0.08 }, []),
      frame({ ...BLUSH, a: 0.16 }, []),
    ) as TFixtureFrame
    expect(merged.fills[0].color).toEqual({ token: 'palette.primary.main', opacity: 0.08, darkOpacity: 0.16 })
  })

  it('the classes of a layer name its components for the choice among equal tokens', () => {
    expect(componentsOf(['MuiSlider-track', 'css-1x2y3z', 'MuiButtonBase-root', 'btn'])).toEqual([
      'Slider',
      'ButtonBase',
    ])
    expect(componentsOf(undefined)).toEqual([])
    const PALE = { r: 0.71, g: 0.71, b: 0.71, a: 1 }
    const DIM = { r: 0.44, g: 0.26, b: 0.25, a: 1 }
    // MUI derives the same color for the buffer of a progress bar and the track of a slider.
    const index = buildPairIndex([
      {
        id: 'palette.LinearProgress.primaryBg',
        name: 'LinearProgress/primaryBg',
        light: PALE,
        dark: DIM,
        description: '',
        group: 'LinearProgress',
      },
      {
        id: 'palette.Slider.primaryTrack',
        name: 'Slider/primaryTrack',
        light: PALE,
        dark: DIM,
        description: '',
        group: 'Slider',
      },
    ])
    const bar = { ...frame(PALE, []), classes: ['MuiLinearProgress-bar'] }
    const merged = mergeTrees(index, createMergeReport(), 'LinearProgress', bar, frame(DIM, [])) as TFixtureFrame
    expect(merged.fills[0].color).toEqual({ token: 'palette.LinearProgress.primaryBg' })
    // A layer without classes takes the shorter path, as before.
    const plain = mergeTrees(index, createMergeReport(), 'Box', frame(PALE, []), frame(DIM, [])) as TFixtureFrame
    expect(plain.fills[0].color).toEqual({ token: 'palette.Slider.primaryTrack' })
  })

  it('a color recomputed by brightness stays a literal, a structure mismatch goes to the report', () => {
    const index = buildPairIndex(COLORS)
    const report = createMergeReport()
    const hover = frame(INK, [])
    hover.fills[0].color = { ...lit(INK), approx: true }
    const merged = mergeTrees(index, report, 'Button', hover, frame(BLUSH, [])) as TFixtureFrame
    expect(merged.fills[0].color).toEqual({ light: INK, dark: BLUSH, approx: true })
    mergeTrees(index, report, 'Chip', frame(INK, [text(WHITE)]), frame(BLUSH, []))
    expect(report.mismatches).toHaveLength(1)
  })

  it('radii are bound to shape tokens, a circle to circle', () => {
    const numbers = [
      { id: 'shape.borderRadiusMd', name: 'radius/md', value: 11, scope: 'radius', description: '' },
      {
        id: 'shape.borderRadiusCircle',
        name: 'radius/circle',
        value: 999,
        scope: 'radius',
        description: '',
        circle: true,
      },
    ] satisfies INumberToken[]
    const tree = frame(INK, [
      { ...frame(INK), path: '/0', box: { x: 0, y: 0, w: 6, h: 6 }, radius: { values: [3, 3, 3, 3] } },
    ])
    bindRadii(tree, numbers)
    expect(tree.radius.token).toBe('shape.borderRadiusMd')
    expect((tree.children[0] as IFrameNode).radius.token).toBe('shape.borderRadiusCircle')
    const round: IFrameNode = { ...frame(INK), box: { x: 0, y: 0, w: 22, h: 22 }, radius: { values: [11, 11, 11, 11] } }
    bindRadii(round, numbers)
    expect(round.radius.token).toBe('shape.borderRadiusCircle')
  })
})

describe('the tree of the dark mode for the dark copy of a set', () => {
  it('keeps the layers and sizes of the dark mode and binds the same color pairs', () => {
    const index = buildPairIndex(COLORS)
    // The border of a button is 1.6 px in the light theme and 2 px in the dark one.
    const light = frame(INK, [text(WHITE)])
    const dark = frame(BLUSH, [text(CHARCOAL)], true)
    light.stroke.weights = [1.6, 1.6, 1.6, 1.6]
    dark.stroke.weights = [2, 2, 2, 2]
    dark.box = { ...dark.box, w: dark.box.w + 0.8 }

    const lightTree = mergeTrees(index, createMergeReport(), 'Button', light, dark) as TFixtureFrame
    const report = createMergeReport()
    const darkTree = mergeTrees(index, report, 'Button', dark, light, {
      group: undefined,
      darkGeometry: true,
    }) as TFixtureFrame & { children: ITextNode[] }

    expect(lightTree.stroke.weights).toEqual([1.6, 1.6, 1.6, 1.6])
    expect(darkTree.stroke.weights).toEqual([2, 2, 2, 2])
    expect(darkTree.box.w).toBe(dark.box.w)
    // The pairs are read as (light, dark) whichever tree comes first: the tokens are the same.
    expect(darkTree.fills[0].color).toEqual(lightTree.fills[0].color)
    expect(darkTree.fills[0].color).toEqual({ token: 'palette.primary.main' })
    expect(darkTree.children[0].color).toEqual({ token: 'palette.primary.contrastText' })
    expect(report.unbound.size).toBe(0)
  })

  it('a literal keeps the light value in `light` and the dark one in `dark`', () => {
    const index = buildPairIndex(COLORS)
    const PALE = { r: 0.9, g: 0.9, b: 0.9, a: 1 }
    const DIM = { r: 0.2, g: 0.2, b: 0.2, a: 1 }
    const merged = mergeTrees(index, createMergeReport(), 'Card', frame(DIM, [], true), frame(PALE, []), {
      group: undefined,
      darkGeometry: true,
    }) as TFixtureFrame
    expect(merged.fills[0].color).toEqual({ light: PALE, dark: DIM })
  })

  it('the shadow of a theme token is matched with the dark tree first, and takes the geometry of the dark mode', () => {
    const drop = (color: IRgba, y: number, blur: number): TEffect => ({
      type: 'drop',
      color: { light: color, dark: color },
      offset: { x: 0, y },
      blur,
      spread: 0,
    })
    const INK_12 = { r: 0.2118, g: 0.1961, b: 0.1843, a: 0.12 }
    const BLACK_50 = { r: 0, g: 0, b: 0, a: 0.5 }
    const float: IEffectToken = {
      id: 'shadows.3',
      name: 'Shadow/float',
      light: [drop(INK_12, 12, 32)],
      dark: [drop(BLACK_50, 8, 28)],
    }
    const paper = (fill: IRgba, effects: TEffect[]): IFrameNode => ({ ...frame(fill, []), stroke: undefined, effects })
    const merged = mergeTrees(
      buildPairIndex(COLORS),
      createMergeReport(),
      'Menu',
      paper(CHARCOAL, [drop(BLACK_50, 8, 28)]),
      paper(WHITE, [drop(INK_12, 12, 32)]),
      { group: undefined, darkGeometry: true },
      [float],
    ) as IFrameNode
    expect(merged.effectStyle).toBe('shadows.3')
    expect(merged.effects).toEqual([{ ...drop(BLACK_50, 8, 28), color: { light: INK_12, dark: BLACK_50 } }])
  })
})

describe('shadows of a theme shadow token', () => {
  const drop = (color: IRgba, y: number, blur: number): TEffect => ({
    type: 'drop',
    color: { light: color, dark: color },
    offset: { x: 0, y },
    blur,
    spread: 0,
  })
  const INK_12 = { r: 0.2118, g: 0.1961, b: 0.1843, a: 0.12 }
  const BLACK_50 = { r: 0, g: 0, b: 0, a: 0.5 }
  // The dark mode of a theme shadow may differ in geometry as well as in color.
  const FLOAT: IEffectToken = {
    id: 'shadows.3',
    name: 'Shadow/float',
    light: [drop(INK_12, 12, 32)],
    dark: [drop(BLACK_50, 8, 28)],
  }

  it('a frame with the shadows of the token in both modes links to its effect style', () => {
    expect(matchEffectStyle([FLOAT], [drop(INK_12, 12, 32)], [drop(BLACK_50, 8, 28)])).toBe('shadows.3')
    // Without the dark tree the light mode decides.
    expect(matchEffectStyle([FLOAT], [drop(INK_12, 12, 32)], null)).toBe('shadows.3')
    // Another blur, the light shadow kept in the dark mode, a frame without shadows: not the token.
    expect(matchEffectStyle([FLOAT], [drop(INK_12, 12, 24)], [drop(BLACK_50, 8, 28)])).toBeNull()
    expect(matchEffectStyle([FLOAT], [drop(INK_12, 12, 32)], [drop(INK_12, 12, 32)])).toBeNull()
    expect(matchEffectStyle([FLOAT], [], [])).toBeNull()
  })

  it('the shadow colors of a linked frame stay a pair of both modes and are not reported as unbound', () => {
    const index = buildPairIndex(COLORS)
    const paper = (fill: IRgba, effects: TEffect[]): IFrameNode => ({
      ...frame(fill, []),
      stroke: undefined,
      effects,
    })
    const linked = createMergeReport()
    const merged = mergeTrees(
      index,
      linked,
      'Menu',
      paper(WHITE, [drop(INK_12, 12, 32)]),
      paper(CHARCOAL, [drop(BLACK_50, 8, 28)]),
      undefined,
      [FLOAT],
    ) as IFrameNode
    expect(merged.effectStyle).toBe('shadows.3')
    expect(merged.effects).toEqual([{ ...drop(INK_12, 12, 32), color: { light: INK_12, dark: BLACK_50 } }])
    expect(linked.unbound.size).toBe(0)

    // A blurred surface carries the same shadow: the token is named, the blur stays, nothing is reported.
    const blurred = createMergeReport()
    const dialog = mergeTrees(
      index,
      blurred,
      'Dialog',
      paper(WHITE, [drop(INK_12, 12, 32), { type: 'backgroundBlur', radius: 10 }]),
      paper(CHARCOAL, [drop(BLACK_50, 8, 28), { type: 'backgroundBlur', radius: 10 }]),
      undefined,
      [FLOAT],
    ) as IFrameNode
    expect(dialog.effectStyle).toBe('shadows.3')
    expect(dialog.effects).toHaveLength(2)
    expect(blurred.unbound.size).toBe(0)

    // The same shadows without the token in the theme stay literals, and the report lists them.
    const loose = createMergeReport()
    const plain = mergeTrees(
      index,
      loose,
      'Menu',
      paper(WHITE, [drop(INK_12, 12, 32)]),
      paper(CHARCOAL, [drop(BLACK_50, 8, 28)]),
    )
    expect((plain as IFrameNode).effectStyle).toBeUndefined()
    expect(loose.unbound.size).toBe(1)
  })
})
