import { describe, expect, it } from 'vitest'
import { DARK_MATTE } from './capture/types.ts'
import { compareImages, matteOf, triptych } from './compare.ts'
import type { IRgbaImage } from './png.ts'

const image = (width: number, height: number, rgba: number[]): IRgbaImage => ({
  width,
  height,
  data: new Uint8Array(width * height * 4).map((_, i) => rgba[i % 4]),
})

describe('screenshot comparison', () => {
  it('counts the share of differing pixels over the intersection and the size difference', () => {
    const reference = image(4, 4, [255, 0, 0, 255])
    const candidate = image(4, 2, [255, 0, 0, 255])
    candidate.data.set([0, 0, 255, 255], 0)
    const { mismatch, sizeDelta, diff } = compareImages(reference, candidate)
    expect(mismatch).toBeCloseTo(1 / 8, 5)
    expect(sizeDelta).toEqual([0, -2])
    expect(diff.width).toBe(4)
    expect(diff.height).toBe(4)
    expect(triptych(reference, candidate, diff).width).toBe(4 + 4 + 4 + 16)
  })

  it('a transparent Figma export is compared over white', () => {
    const reference = image(2, 2, [255, 255, 255, 255])
    const candidate = image(2, 2, [0, 0, 0, 0])
    expect(compareImages(reference, candidate).mismatch).toBe(0)
  })

  it('a dark copy is compared over the dark matte: a transparent snapshot against an opaque reference', () => {
    expect(matteOf('Button/Variant=text.png')).toEqual([255, 255, 255])
    expect(matteOf('Button@dark/Variant=text.png')).toEqual(DARK_MATTE)
    expect(matteOf('stories/button--sizes.png')).toEqual([255, 255, 255])
    // The browser reference of the dark mode is opaque matte, the Figma snapshot is transparent there.
    const [r, g, b] = DARK_MATTE
    const reference = { width: 1, height: 1, data: new Uint8Array([r, g, b, 255]) }
    const snapshot = { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 0]) }
    expect(compareImages(reference, snapshot, 24, DARK_MATTE).mismatch).toBe(0)
    // Over white the same pair would differ in every pixel.
    expect(compareImages(reference, snapshot).mismatch).toBe(1)
  })
})
