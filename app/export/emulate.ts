/*
 * Emulation of the plugin in a browser (`storyframe emulate`): the layer tree of every variant and story from
 * `kit.json` is drawn as HTML by the rules of Figma auto layout (hug, fill, fixed, absolute children, inside
 * stroke) and captured the same way as the `storyframe export --shots` references. The comparison
 * `storyframe compare --figma <workDir>/shots/emulated` catches converter and layout errors without Figma. What
 * the emulation does not know: Figma font metrics, its SVG import and text rendering; only screenshots from
 * Figma itself check those.
 *
 *   storyframe emulate [--kit <export>/kit.json] [--out <workDir>/shots/emulated]
 *                      [--only <substring of a component set or story id>] [--dark]
 *
 * `--dark` also draws the dark copy of every component set, as the plugin builds it on a plan without variable
 * modes: the same layers with the dark values of the colors, into the folders `<set>@dark`.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { evaluate, launchChrome, openTab, serveStatic } from '../lib/storybook-shots.ts'
import {
  DARK_MATTE,
  darkCopyId,
  SVG_TINT,
  type IColorToken,
  type IComponentAxis,
  type IComponentExport,
  type IEffectToken,
  type IKitBundle,
  type TColorRef,
  type TEffect,
  type TLayerNode,
  type TLayout,
  type TPaint,
} from './capture/types.ts'
import { loadProject } from './paths.ts'

/** Which values of the colors a tree is drawn with: the dark ones for the dark copy of a set. */
type TScheme = 'light' | 'dark'

/**
 * What `render` needs from the export: color tokens by id, SVG markup by key, component sets by id, shadow
 * tokens by id and the scheme of the tree.
 */
interface IRenderContext {
  tokens: Map<string, IColorToken>
  assets: Record<string, string>
  components: Map<string, IComponentExport>
  effects: Map<string, IEffectToken>
  scheme: TScheme
}

/** The parent's layout and whether it hugs its content along the main and cross axes. */
interface IParentPlacement {
  // Readonly: `inFlow` narrows the parent's layout to a flow one only through a readonly property.
  readonly layout: TLayout
  mainHug: boolean
  crossHug: boolean
}

/** A layer tree to draw and capture into `<out>/<folder>/<name>.png`. */
interface IEmulationJob {
  folder: string
  name: string
  tree: TLayerNode
  scheme: TScheme
}

/** CSS color of a reference in the scheme of the tree: the value of the token from the export, or the literal. */
function cssColor(context: IRenderContext, ref: TColorRef | undefined): string {
  if (!ref) return 'transparent'
  const value = 'token' in ref ? context.tokens.get(ref.token)?.[context.scheme] : ref[context.scheme]
  if (!value) return 'magenta'
  const alpha = value.a * ('token' in ref && ref.opacity !== undefined ? ref.opacity : 1)
  return `rgba(${Math.round(value.r * 255)}, ${Math.round(value.g * 255)}, ${Math.round(value.b * 255)}, ${alpha})`
}

function cssPaint(context: IRenderContext, paint: TPaint): string {
  if (paint.kind === 'solid')
    return `linear-gradient(${cssColor(context, paint.color)}, ${cssColor(context, paint.color)})`
  return `linear-gradient(${paint.angle}deg, ${paint.stops.map((stop) => `${cssColor(context, stop.color)} ${stop.pos * 100}%`).join(', ')})`
}

/**
 * Shadows of a frame in the scheme of the tree. The dark mode of a theme shadow may differ in geometry, while
 * the tree keeps the light one: a frame that names a shadow token takes the dark shadows from the token, as
 * the plugin does for a dark copy.
 */
function shadowsOf(context: IRenderContext, effects: TEffect[], effectStyle: string | undefined): TEffect[] {
  const shadows = effects.filter((effect) => effect.type !== 'backgroundBlur')
  if (context.scheme === 'light' || !effectStyle) return shadows
  // The colors of a token's mode are literals of that mode, written into `light`: read as the dark values here.
  return (context.effects.get(effectStyle)?.dark ?? shadows).map((effect) =>
    effect.type === 'backgroundBlur' || !('light' in effect.color)
      ? effect
      : { ...effect, color: { light: effect.color.light, dark: effect.color.light } },
  )
}

const JUSTIFY = { min: 'flex-start', center: 'center', max: 'flex-end', 'space-between': 'space-between' }
const ALIGN = { min: 'flex-start', center: 'center', max: 'flex-end', baseline: 'baseline', stretch: 'flex-start' }
const ALIGN_SELF = { min: 'flex-start', center: 'center', max: 'flex-end' }

/**
 * HTML of a node. `parent` is the parent's layout and sizing behavior (as in the plugin's `syncChildPlacement`):
 * FILL on a child of a hug-content parent or inside a wrapping row becomes FIXED.
 */
function render(node: TLayerNode, context: IRenderContext, parent: IParentPlacement | null): string {
  const { assets, components } = context
  const style = ['box-sizing: border-box', 'position: relative', 'flex: none']
  const inFlow = parent && parent.layout.mode !== 'none' && !node.absolute
  if (!parent || parent.layout.mode === 'none' || node.absolute) {
    if (parent) style.push('position: absolute', `left: ${node.box.x}px`, `top: ${node.box.y}px`)
  }
  if (node.opacity !== undefined) style.push(`opacity: ${node.opacity}`)
  // Sizing by the plugin's rules.
  const hugs =
    (node.type === 'frame' && node.layout.mode !== 'none') || (node.type === 'text' && node.autoResize === 'both')
  let width = 'fixed'
  let height = 'fixed'
  if (node.type === 'frame' && node.layout.mode !== 'none') {
    width = node.sizing?.w === 'fixed' ? 'fixed' : 'hug'
    height = node.sizing?.h === 'fixed' ? 'fixed' : 'hug'
  } else if (node.type === 'text') {
    width = node.autoResize === 'both' ? 'hug' : 'fixed'
    height = 'hug'
  }
  if (inFlow) {
    const horizontal = parent.layout.mode === 'row'
    const stretch = node.alignSelf ? node.alignSelf === 'stretch' : parent.layout.align === 'stretch'
    const axis = (hint: string | undefined, fallback: string) =>
      hint === 'fill' ? 'fill' : hint === 'fixed' ? 'fixed' : hint === 'hug' ? (hugs ? 'hug' : 'fixed') : fallback
    const sizing = node.type === 'frame' ? node.sizing : undefined
    let main = node.grow ? 'fill' : axis(horizontal ? sizing?.w : sizing?.h, hugs ? 'hug' : 'fixed')
    let cross = stretch ? 'fill' : axis(horizontal ? sizing?.h : sizing?.w, hugs ? 'hug' : 'fixed')
    if (node.type === 'text') {
      main = horizontal ? (node.autoResize === 'both' ? 'hug' : 'fixed') : 'hug'
      cross = stretch ? 'fill' : horizontal ? 'hug' : node.autoResize === 'both' ? 'hug' : 'fixed'
    }
    if (main === 'fill' && (parent.mainHug || parent.layout.wrap)) main = 'fixed'
    if (cross === 'fill' && parent.crossHug) cross = 'fixed'
    if (horizontal) {
      width = main
      height = cross
    } else {
      height = main
      width = cross
    }
    if ((horizontal ? width : height) === 'fill')
      style.push('flex: 1 1 0', horizontal ? 'min-width: 0' : 'min-height: 0')
    if ((horizontal ? height : width) === 'fill') style.push('align-self: stretch')
    else if (node.alignSelf && node.alignSelf !== 'stretch') style.push(`align-self: ${ALIGN_SELF[node.alignSelf]}`)
  }
  if (width === 'fixed') style.push(`width: ${node.box.w}px`)
  else if (width === 'hug') style.push('width: max-content')
  if (height === 'fixed') style.push(`height: ${node.box.h}px`)
  else if (height === 'hug') style.push('height: max-content')

  switch (node.type) {
    case 'text': {
      const s = node.style
      style.push(
        `font-family: '${s.family}'`,
        `font-weight: ${s.weight}`,
        `font-size: ${s.sizePx}px`,
        `line-height: ${s.lineHeightPx}px`,
        `letter-spacing: ${s.letterSpacingPx}px`,
        `color: ${cssColor(context, node.color)}`,
        `text-align: ${s.align}`,
        `white-space: ${node.autoResize === 'both' ? 'pre' : 'pre-wrap'}`,
        `text-transform: ${{ original: 'none', upper: 'uppercase', lower: 'lowercase', title: 'capitalize' }[s.textCase]}`,
        `text-decoration: ${{ none: 'none', underline: 'underline', strike: 'line-through' }[s.decoration]}`,
      )
      if (node.decorationColor) style.push(`text-decoration-color: ${cssColor(context, node.decorationColor)}`)
      if (node.decorationThickness) style.push(`text-decoration-thickness: ${node.decorationThickness}px`)
      if (node.decorationOffset) style.push(`text-underline-offset: ${node.decorationOffset}px`)
      if (node.truncate) style.push('overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap')
      const text = node.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
      return `<div style="${style.join('; ')}">${text}</div>`
    }
    case 'svg': {
      const markup = (assets[node.asset] ?? '').replaceAll(SVG_TINT, cssColor(context, node.color))
      style.push('overflow: hidden', `width: ${node.box.w}px`, `height: ${node.box.h}px`)
      return `<div style="${style.join('; ')}">${markup.replace('<svg', '<svg style="display:block;width:100%;height:100%"')}</div>`
    }
    case 'instance': {
      const set = components.get(node.component)
      const variant = set?.variants.find((entry) =>
        Object.entries(node.variant).every(([axis, value]) => entry.variant[axis] === value),
      )
      if (!variant) return `<div style="${style.join('; ')}; outline: 1px dashed magenta"></div>`
      const label = Object.values(node.overrides.text)[0]
      // A variant was found among the set's variants: the set exists.
      const labelPath = set!.textProps[0]?.path
      // Inside a dark copy the instance is of the dark copy: its dark tree, where the set has one.
      const source = context.scheme === 'dark' ? (variant.darkTree ?? variant.tree) : variant.tree
      const tree = label !== undefined && labelPath ? withText(source, labelPath, label) : source
      // An instance is the variant root with the node's placement in its parent.
      return render(
        { ...tree, box: node.box, absolute: node.absolute, grow: node.grow, alignSelf: node.alignSelf },
        context,
        parent,
      )
    }
    default: {
      if (node.layout.mode !== 'none') {
        const l = node.layout
        style.push(
          'display: flex',
          `flex-direction: ${l.mode === 'row' ? 'row' : 'column'}`,
          `justify-content: ${JUSTIFY[l.justify]}`,
          `align-items: ${ALIGN[l.align]}`,
          `gap: ${l.justify === 'space-between' ? 0 : l.gap}px`,
          `padding: ${l.padding.map((value) => `${value}px`).join(' ')}`,
        )
        if (l.wrap)
          style.push('flex-wrap: wrap', `${l.mode === 'row' ? 'row' : 'column'}-gap: ${l.crossGap ?? l.gap}px`)
      }
      if (node.fills.length)
        style.push(
          `background: ${[...node.fills]
            .reverse()
            .map((paint) => cssPaint(context, paint))
            .join(', ')}`,
        )
      const [tl, tr, br, bl] = node.radius.values
      style.push(`border-radius: ${tl}px ${tr}px ${br}px ${bl}px`)
      const shadows = shadowsOf(context, node.effects, node.effectStyle)
        .filter((effect) => effect.type !== 'backgroundBlur')
        .map(
          (effect) =>
            `${effect.type === 'inner' ? 'inset ' : ''}${effect.offset.x}px ${effect.offset.y}px ${effect.blur}px ${effect.spread}px ${cssColor(context, effect.color)}`,
        )
      if (shadows.length) style.push(`box-shadow: ${shadows.join(', ')}`)
      const blur = node.effects.find((effect) => effect.type === 'backgroundBlur')
      if (blur) style.push(`backdrop-filter: blur(${blur.radius}px)`)
      if (node.clip) style.push('overflow: hidden')
      if (node.minWidth) style.push(`min-width: ${node.minWidth}px`)
      if (node.minHeight) style.push(`min-height: ${node.minHeight}px`)
      const own = {
        layout: node.layout,
        mainHug:
          node.layout.mode === 'row' ? width !== 'fixed' && width !== 'fill' : height !== 'fixed' && height !== 'fill',
        crossHug:
          node.layout.mode === 'row' ? height !== 'fixed' && height !== 'fill' : width !== 'fixed' && width !== 'fill',
      }
      const children = node.children.map((child) => render(child, context, own)).join('')
      let stroke = ''
      if (node.stroke) {
        const [t, r, b, l] = node.stroke.weights
        const color = cssColor(context, node.stroke.color)
        const image = node.stroke.paint ? `border-image: ${cssPaint(context, node.stroke.paint)} 1;` : ''
        stroke = `<div style="position:absolute; inset:0; box-sizing:border-box; pointer-events:none; border-style:${node.stroke.dash ? 'dashed' : 'solid'}; border-color:${color}; border-width:${t}px ${r}px ${b}px ${l}px; border-radius:${tl}px ${tr}px ${br}px ${bl}px; ${image}"></div>`
      }
      return `<div style="${style.join('; ')}">${children}${stroke}</div>`
    }
  }
}

function withText(tree: TLayerNode, labelPath: string, text: string): TLayerNode {
  if (tree.type === 'text') return tree.path === labelPath ? { ...tree, text } : tree
  if (tree.type !== 'frame') return tree
  return { ...tree, children: tree.children.map((child) => withText(child, labelPath, text)) }
}

function variantKey(variant: Record<string, string>, axes: IComponentAxis[]): string {
  return axes.map((axis) => `${axis.name}=${variant[axis.name]}`).join(', ')
}

export async function main(argv = process.argv.slice(2), root = process.cwd()): Promise<number> {
  const { paths } = await loadProject(root)
  const { values } = parseArgs({
    args: argv,
    options: {
      kit: { type: 'string', default: path.join(paths.out, 'kit.json') },
      out: { type: 'string', default: paths.shots.emulated },
      only: { type: 'string' },
      dark: { type: 'boolean', default: false },
    },
  })
  const bundle = JSON.parse(await readFile(path.resolve(root, values.kit), 'utf8')) as IKitBundle
  const base: Omit<IRenderContext, 'scheme'> = {
    tokens: new Map(bundle.tokens.colors.map((token) => [token.id, token])),
    assets: bundle.assets.svg,
    components: new Map(bundle.components.map((component) => [component.id, component])),
    effects: new Map(bundle.tokens.effects.map((token) => [token.id, token])),
  }
  const jobs: IEmulationJob[] = []
  for (const component of bundle.components) {
    for (const variant of component.variants) {
      const name = variantKey(variant.variant, component.axes)
      jobs.push({ folder: component.id, name, tree: variant.tree, scheme: 'light' })
      if (values.dark) {
        const tree = variant.darkTree ?? variant.tree
        jobs.push({ folder: darkCopyId(component.id), name, tree, scheme: 'dark' })
      }
    }
  }
  for (const story of bundle.stories)
    jobs.push({ folder: 'stories', name: story.id, tree: story.tree, scheme: 'light' })
  const selected = values.only
    ? jobs.filter((job) => `${job.folder}/${job.name}`.toLowerCase().includes(values.only!.toLowerCase()))
    : jobs
  const out = path.resolve(root, values.out)
  if (!values.only) await rm(out, { recursive: true, force: true })
  const server = await serveStatic(paths.storybook)
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const profile = await mkdtemp(path.join(tmpdir(), 'storyframe-emulate-'))
  const chrome = launchChrome(profile)
  try {
    const tab = await openTab(chrome.cdp, { width: 1600, height: 1000 }, { newWindow: true })
    // Fonts come from the catalog: the emulation page loads its font CSS.
    await tab.send('Page.navigate', { url: `${origin}/iframe.html` })
    await new Promise((resolve) => setTimeout(resolve, 1500))
    for (const [index, job] of selected.entries()) {
      const html = render(job.tree, { ...base, scheme: job.scheme }, null)
      const matte = job.scheme === 'dark' ? `rgb(${DARK_MATTE.join(', ')})` : '#fff'
      const rect = await evaluate(
        tab,
        (win, markup, background) => {
          const doc = win.document
          doc.body.innerHTML = `<div id="storyframe-emulated" style="position:absolute;left:0;top:0;background:${background}">${markup}</div>`
          doc.body.style.margin = '0'
          // A box of a fractional height ends inside a pixel row: what shows through there is the matte as well.
          doc.body.style.background = background
          return doc.fonts.ready.then(() => {
            // The wrapper was just written, and `render` always returns an element.
            const node = doc.getElementById('storyframe-emulated')!.firstElementChild!
            const box = node.getBoundingClientRect()
            return { x: box.left, y: box.top, width: box.width, height: box.height }
          })
        },
        [html, matte],
        `${job.folder}/${job.name}`,
      )
      if (!rect || rect.width === 0 || rect.height === 0) continue
      const { data } = await tab.send('Page.captureScreenshot', {
        format: 'png',
        clip: { ...rect, scale: 2 },
        captureBeyondViewport: true,
      })
      const dir = path.join(out, job.folder)
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, `${job.name.replaceAll('/', '-')}.png`), Buffer.from(data, 'base64'))
      if ((index + 1) % 200 === 0) process.stderr.write(`  ${index + 1} of ${selected.length}\n`)
    }
    process.stderr.write(`Emulation: ${selected.length} shots in ${path.relative(root, out)}\n`)
  } finally {
    await chrome.close()
    await rm(profile, { recursive: true, force: true })
    server.close()
  }
  return 0
}
