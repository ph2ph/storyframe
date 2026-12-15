import { describe, expect, it } from 'vitest'
import {
  absorbOffsets,
  alignOf,
  flexLayout,
  gapsVary,
  justifyOf,
  lineBox,
  uniformGap,
  unstretched,
  wrapGaps,
} from './layout.ts'
import type { TLayout } from './types.ts'

const flow = (
  mode: 'row' | 'column',
  padding: [number, number, number, number],
  justify: 'min' | 'center',
  align: 'min' | 'center' | 'stretch',
): TLayout => ({
  mode,
  gap: 0,
  padding,
  justify,
  align,
  wrap: false,
})

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h })
const style = (overrides: Record<string, string>) =>
  ({
    flexDirection: 'column',
    flexWrap: 'nowrap',
    columnGap: '0px',
    rowGap: '0px',
    paddingTop: '0px',
    paddingRight: '0px',
    paddingBottom: '0px',
    paddingLeft: '0px',
    borderTopWidth: '0px',
    borderRightWidth: '0px',
    borderBottomWidth: '0px',
    borderLeftWidth: '0px',
    justifyContent: 'flex-start',
    alignItems: 'stretch',
    ...overrides,
  }) as unknown as CSSStyleDeclaration

describe('layout gaps', () => {
  it('equal gaps give a gap, a deviation of up to 1 px is tolerated', () => {
    expect(uniformGap([box(0, 0, 10, 10), box(0, 18, 10, 10), box(0, 36.8, 10, 10)], false)).toBe(8)
    expect(gapsVary([box(0, 0, 10, 10), box(0, 18, 10, 10)], false)).toBe(false)
  })

  it('differing gaps (margins on children) leave the container without a layout', () => {
    const boxes = [box(0, 0, 100, 19), box(0, 50, 100, 44), box(0, 122, 100, 63), box(0, 213, 100, 45)]
    expect(gapsVary(boxes, false)).toBe(true)
    expect(flexLayout(style({}), boxes)).toEqual({ mode: 'none' })
  })

  it('a wrapping row does not measure gaps and is marked wrap', () => {
    const layout = flexLayout(style({ flexDirection: 'row', flexWrap: 'wrap', columnGap: '16px' }), [
      box(0, 0, 200, 40),
      box(216, 0, 200, 40),
      box(0, 56, 200, 40),
    ])
    expect(layout).toMatchObject({ mode: 'row', gap: 16, wrap: true })
  })

  it('a wrapping row filled edge to edge is exported without wrapping', () => {
    // DataTable toolbar filters: two fields and a checkbox filling the row width edge to edge.
    const layout = flexLayout(
      style({ flexDirection: 'row', flexWrap: 'wrap', columnGap: '16px', rowGap: '16px' }),
      [box(0, 0, 170, 50.41), box(186, 0, 150, 50.41), box(352, 19.41, 140.47, 31)],
      box(0, 0, 492.47, 50.41),
    )
    expect(layout).toEqual({
      mode: 'row',
      gap: 16,
      padding: [0, 0, 0, 0],
      justify: 'min',
      align: 'stretch',
      wrap: false,
    })
  })

  it('a wrapping row with free space keeps wrapping, even on a single line', () => {
    // DataTable toolbar: filters on the left, actions on the right, free space of the table width between them.
    const layout = flexLayout(
      style({
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        columnGap: '16px',
        rowGap: '16px',
      }),
      [box(0, 0, 492.47, 50.41), box(938.38, 8.2, 261.63, 34)],
      box(0, 0, 1200, 50.41),
    )
    expect(layout).toMatchObject({ mode: 'row', justify: 'space-between', wrap: true, crossGap: 16 })
  })

  it('the first child margin goes into padding, an asymmetric center goes to the start', () => {
    const chip = absorbOffsets(flow('row', [4, 6, 4, 6], 'center', 'center'), [box(11, 10, 6, 6), box(17, 4, 35, 18)], {
      w: 58,
      h: 26,
    })
    expect(chip).toMatchObject({ justify: 'min', padding: [4, 6, 4, 11] })
    expect(
      absorbOffsets(flow('column', [1, 1, 1, 1], 'min', 'min'), [box(23, 19, 274, 74)], { w: 320, h: 112 }),
    ).toMatchObject({
      padding: [19, 1, 1, 23],
    })
  })

  it('differing cross-axis offsets of children leave the container without a layout', () => {
    expect(
      absorbOffsets(flow('column', [0, 0, 0, 0], 'min', 'min'), [box(0, 0, 100, 34), box(9, 34, 90, 20)], {
        w: 100,
        h: 54,
      }),
    ).toEqual({ mode: 'none' })
  })

  it('content not fitting the CSS padding sets padding by geometry; beyond the box edge, no layout', () => {
    // Vertical fullWidth tab: a 24 px box with 12 + 12 padding, the 19 px text spills into the padding.
    const squeezed = absorbOffsets(flow('row', [12, 14, 12, 14], 'min', 'center'), [box(14, 2.25, 51, 19)], {
      w: 1183,
      h: 24,
    })
    expect(squeezed).toMatchObject({ mode: 'row', padding: [2.25, 14, 2.75, 14] })
    expect(absorbOffsets(flow('row', [0, 0, 0, 0], 'min', 'min'), [box(-41, 0, 10, 10)], { w: 100, h: 10 })).toEqual({
      mode: 'none',
    })
  })

  it('a wrapping row measures the gap within a line and between lines by geometry (Stack with margins)', () => {
    const boxes = [box(0, 0, 56, 80), box(68, 0, 56, 80), box(136, 0, 56, 80), box(0, 100, 56, 80)]
    expect(wrapGaps(boxes, true)).toEqual({ main: 12, cross: 20 })
    expect(
      flexLayout(style({ flexDirection: 'row', flexWrap: 'wrap', columnGap: '0px', rowGap: '0px' }), boxes),
    ).toMatchObject({ mode: 'row', gap: 12, crossGap: 20, wrap: true })
  })

  it('stretch does not pull a child with its own cross-axis size (a 22×22 icon in the Alert column)', () => {
    const icon = flow('row', [7, 0, 7, 0], 'min', 'stretch')
    expect(unstretched(icon, [box(0, 7, 22, 22)], { w: 22, h: 60 })).toEqual([true])
    expect(unstretched(icon, [box(0, 7, 22, 46)], { w: 22, h: 60 })).toEqual([false])
    expect(unstretched(flow('row', [0, 0, 0, 0], 'min', 'center'), [box(0, 0, 22, 22)], { w: 22, h: 60 })).toEqual([
      false,
    ])
  })

  it('a wrapping row with differing gaps in a line is left without a layout, not squeezed to the CSS gap', () => {
    const boxes = [box(0, 0, 58, 17), box(100, 0, 80, 32), box(192, 0, 80, 32)]
    expect(
      flexLayout(style({ flexDirection: 'row', flexWrap: 'wrap', columnGap: '0px', rowGap: '0px' }), boxes),
    ).toEqual({ mode: 'none' })
  })
})

describe('line box', () => {
  it('puts the leading half rounded down above the glyphs, as Blink does', () => {
    // CriteriaSearchField label: 15 px of glyphs in a 21.16 px line, 3 px above (half is 3.08).
    expect(lineBox({ x: 8, y: 2.42, w: 17, h: 15 }, 21.16)).toEqual({ x: 8, y: -0.58, w: 17, h: 21.16 })
    // IconButton caption: 17 px of glyphs in a 19.92 px line, 1 px above (half is 1.46).
    expect(lineBox({ x: 0, y: 33, w: 41, h: 17 }, 19.92)).toEqual({ x: 0, y: 32, w: 41, h: 19.92 })
    // Chip label: half is 0.875, the glyphs start at the line top.
    expect(lineBox({ x: 6, y: 0, w: 24, h: 17 }, 18.75)).toEqual({ x: 6, y: 0, w: 24, h: 18.75 })
  })

  it('puts the line below the glyph top when the glyphs are taller than the line', () => {
    // Inter 24 px with leading-none: 29 px of glyphs in a 24 px line, half is -2.5, rounded down to -3.
    expect(lineBox({ x: 0, y: -3, w: 100, h: 29 }, 24)).toEqual({ x: 0, y: 0, w: 100, h: 24 })
  })

  it('rounds in CSS pixels in a zoomed story', () => {
    // The same caption at half size: 1 CSS pixel above is 0.5 on screen.
    expect(lineBox({ x: 0, y: 16.5, w: 20, h: 8.5 }, 9.96, 0.5)).toEqual({ x: 0, y: 16, w: 20, h: 9.96 })
  })

  it('keeps a box that is already the line or has no height', () => {
    expect(lineBox({ x: 0, y: 0, w: 40, h: 20 }, 20)).toEqual({ x: 0, y: 0, w: 40, h: 20 })
    expect(lineBox({ x: 0, y: 0, w: 40, h: 0 }, 20)).toEqual({ x: 0, y: 0, w: 40, h: 0 })
  })
})

describe('uniform gap of touching boxes', () => {
  it('reads a gap of a few hundredths below zero as touching', () => {
    const boxes = [
      { x: 0, y: 0, w: 111, h: 21.34 },
      { x: 0, y: 21.33, w: 110, h: 19.68 },
    ]
    expect(uniformGap(boxes, false)).toBe(0)
  })

  it('still sees an overlap of half a pixel or more', () => {
    const boxes = [
      { x: 0, y: 0, w: 32, h: 32 },
      { x: 0, y: 31.4, w: 41, h: 19.92 },
    ]
    expect(uniformGap(boxes, false)).toBeNull()
  })
})

describe('alignment keywords', () => {
  it('reads the keywords of every browser version: flex-end is flow-end in Chrome 158', () => {
    expect(justifyOf('flex-end')).toBe('max')
    expect(justifyOf('flow-end')).toBe('max')
    expect(justifyOf('flow-start')).toBe('min')
    expect(alignOf('flow-start')).toBe('min')
    expect(alignOf('flow-end')).toBe('max')
    expect(alignOf('flex-start')).toBe('min')
  })

  it('drops the overflow and baseline modifiers', () => {
    expect(justifyOf('safe center')).toBe('center')
    expect(justifyOf('unsafe end')).toBe('max')
    expect(alignOf('first baseline')).toBe('baseline')
    expect(alignOf('last baseline')).toBe('baseline')
  })

  it('an unknown keyword is the default of the property', () => {
    expect(justifyOf('whatever')).toBe('min')
    expect(alignOf('whatever')).toBe('stretch')
  })

  it('a wrapping row pressed to the end keeps its free space instead of turning it into padding', () => {
    // DialogActions of a 358 px dialog: two buttons at the right edge, 24 px of padding on both sides.
    const boxes = [box(136.55, 8, 83.7, 32), box(228.25, 8, 105.75, 32)]
    const css = style({
      flexDirection: 'row',
      flexWrap: 'wrap',
      columnGap: '8px',
      rowGap: '8px',
      paddingTop: '8px',
      paddingRight: '24px',
      paddingBottom: '20px',
      paddingLeft: '24px',
      justifyContent: 'flow-end',
      alignItems: 'center',
    })
    const layout = absorbOffsets(flexLayout(css, boxes, box(0, 0, 358, 60)), boxes, { w: 358, h: 60 })
    expect(layout).toMatchObject({ mode: 'row', justify: 'max', align: 'center', wrap: true, padding: [8, 24, 20, 24] })
  })
})
