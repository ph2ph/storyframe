/*
 * Builder of the export for Figma (`storyframe export`): tokens from the project theme, the Storybook catalog
 * laid out across the pages of the configuration (`storyframe.config.ts`), component sets from the args matrix
 * of the "Basic" story, the remaining stories as frames; merging of modes, binding to tokens, merging of
 * indistinguishable variants, invariants, writing `kit.json`, `kit.zip` and `index.json` to the export folder
 * (`<storybook>/figma-data` by default).
 *
 *   storyframe export [--only <title substring or id>] [--tabs 4] [--shots <directory>] [--dark]
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import type { IStoryframeLiteralColor } from '../config.ts'
import { createReport, printReport, type IReport } from '../lib/report.ts'
import { deriveAlphaTokens } from './alphaTokens.ts'
import { createCaptureSession } from './capture.ts'
import { parseColor } from './capture/css.ts'
import {
  CONTENT_ROOT,
  darkCopyId,
  SCHEMA_VERSION,
  type IComponentAxis,
  type IComponentExport,
  type IKitBundle,
  type IKitReport,
  type IKitTokens,
  type IRgba,
  type IStoryExport,
  type IUnboundColor,
  type TColorRef,
  type TLayerNode,
} from './capture/types.ts'
import { buildPairIndex, type TPairIndex } from './colorMatch.ts'
import { layoutCatalog } from './config.ts'
import { collapseIdentical, type IDedupeVariant } from './dedupe.ts'
import { AUTO_MAX_VARIANTS, defaultValue, failedVariant, resolveAutoEntry, withoutValue } from './discover.ts'
import { checkBundle, walkTree } from './invariants.ts'
import { axisValues, buildMatrix, checkMatrix, variantKey, type TSample } from './matrix.ts'
import { bindRadii, createMergeReport, mergeTrees, type IMergeReport } from './merge.ts'
import { loadProject } from './paths.ts'
import { buildPages, planJobs, type TIndexStory, type TPlannedComponent, type TPlannedItem } from './plan.ts'
import type { TArgTypes, TAxis, TRegistryEntry } from './registry.ts'
import { buildSignatureIndex, replaceInstances } from './signatures.ts'
import { loadTheme } from './theme.ts'
import { buildTokens, pruneOptionalColors } from './tokens.ts'
import { createZip } from './zip.ts'

/** A Storybook index entry (`index.json`): the fields the export reads. */
type TIndexEntry = TIndexStory & { name: string; type: string }

/** A planned set entry; for a discovered one, with axes from `argTypes` and the axes over the limit in `dropped`. */
type TResolvedEntry = TPlannedComponent & { dropped?: string[] }

/** A component set while the export is built: `stretched` and `aliases` of the variants are removed before writing. */
type TBuiltComponent = Omit<IComponentExport, 'variants'> & { variants: IDedupeVariant[] }

type TCaptureSession = Awaited<ReturnType<typeof createCaptureSession>>

interface IExportContext {
  report: IReport
  tokens: IKitTokens
  pairIndex: TPairIndex
  merge: IMergeReport
  assets: Record<string, string>
  log: (text: string) => void
  storiesById: Map<string, TIndexEntry>
  storyUrl: (storyId: string) => string
  storybook: string
  shots: string | null
  /** Take dark references of component sets too, for the dark copies of the sets (`--dark`). */
  darkShots: boolean
  /** Keep the layers of the dark mode where they differ from the light ones (`darkCopies` of the configuration). */
  darkCopies: boolean
}

interface IExportResults {
  components: Map<string, TBuiltComponent>
  stories: Map<string, IStoryExport>
  descriptions: Map<string, string>
  fallbacks: Map<string, string>
}

type TJob =
  | { kind: 'component'; entry: TPlannedComponent; planned: TPlannedItem<TIndexEntry> }
  | { kind: 'story'; story: TIndexEntry; planned: TPlannedItem<TIndexEntry> }

/** Folder of reference screenshots of frame stories (`stories/<story id>.png`), as the Figma plugin names it. */
const STORIES_FOLDER = 'stories'

/** Storybook description Markdown → text: links `[text](url)` become "text: url". */
export function plainDescription(markdown: string | null | undefined): string {
  return (markdown ?? '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1: $2')
    .replace(/[*_`]{1,2}([^*_`]+)[*_`]{1,2}/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Path of the tree's first text layer, the component set's `Label` property. */
function firstTextPath(tree: TLayerNode | { type: 'frame'; children: TLayerNode[] }): string | null {
  if (tree.type === 'text') return tree.path
  if (tree.type !== 'frame') return null
  for (const child of tree.children) {
    const found = firstTextPath(child)
    if (found !== null) return found
  }
  return null
}

/** Axes of a discovered component set left with fewer than two values after exclusions do not form a matrix. */
function viableAxes(entry: TResolvedEntry, argTypes: TArgTypes): TResolvedEntry {
  return { ...entry, axes: entry.axes.filter((axis) => 'values' in axis || axisValues(axis, argTypes).length >= 2) }
}

/**
 * The value on which the capture of a discovered component set failed: the last pair in the key that differs
 * from the story default (the default is known to render), otherwise the last pair.
 */
function culprit(
  entry: Pick<TRegistryEntry, 'axes'>,
  message: string,
  initialArgs: Record<string, unknown>,
): [string, string] | null {
  const failed = failedVariant(message)
  if (!failed) return null
  const pairs = Object.entries(failed).reverse()
  return pairs.find(([axis, value]) => defaultValue(entry, axis, initialArgs) !== value) ?? pairs[0]
}

const MAX_EXCLUSIONS = 8

/** Axis arg name: `arg` for an axis with a list, the first key of a value for an axis with ready-made args. */
function axisArg(axis: TAxis): string | null {
  return 'arg' in axis ? axis.arg : (Object.keys(Object.values(axis.values)[0] ?? {})[0] ?? null)
}

/**
 * Reference screenshots after the merging of indistinguishable variants: the merged-away variants are deleted,
 * the remaining ones are renamed to the new key (without the merged axes) so that `storyframe compare` finds
 * the match for a screenshot from Figma.
 */
async function renameShots(
  context: IExportContext,
  folder: string,
  renames: [string, string][],
  removed: string[],
): Promise<void> {
  if (!context.shots) return
  for (const name of context.darkShots ? [folder, darkCopyId(folder)] : [folder]) {
    const dir = path.join(context.shots, name)
    const file = (key: string): string => path.join(dir, `${key.replaceAll('/', '-')}.png`)
    for (const key of removed) await rm(file(key), { force: true })
    for (const [from, to] of renames) if (from !== to) await rename(file(from), file(to)).catch(() => {})
  }
}

/**
 * Component set: the args matrix of the "Basic" story with state captures. `null` means the story has no
 * component root by class (a Guideline page, the icon catalog): then it is exported as a frame.
 */
async function exportComponent(
  entry: TPlannedComponent,
  session: TCaptureSession,
  slotIndex: number,
  context: IExportContext,
): Promise<{ component: TBuiltComponent; description: string } | null> {
  const { argTypes, initialArgs, description } = await session.argTypes(entry.storyId, slotIndex)
  let resolved: TResolvedEntry = entry.auto ? resolveAutoEntry(entry, argTypes) : entry
  if ((resolved.dropped?.length ?? 0) > 0) {
    context.log(`${entry.id}: axes ${resolved.dropped!.join(', ')} do not fit the ${AUTO_MAX_VARIANTS} variant limit`)
  }
  const root = resolved.root ?? (await session.resolveRoot(entry.storyId, entry.id, null, slotIndex))
  if (!root) return null
  let axes: IComponentAxis[]
  let samples: TSample[]
  let captured: Awaited<ReturnType<TCaptureSession['shoot']>>
  for (let exclusions = 0; ; exclusions += 1) {
    ;({ axes, samples } = buildMatrix({ ...(entry.auto ? viableAxes(resolved, argTypes) : resolved), root }, argTypes))
    for (const problem of checkMatrix(entry, samples)) context.report.violation(problem)
    try {
      captured = await session.shoot({
        storyId: entry.storyId,
        root,
        name: entry.id,
        samples,
        slotIndex,
        darkShots: context.darkShots,
      })
      break
    } catch (error) {
      // The story of a discovered component set may fail on a single value (`multiple` without an array, a
      // color outside the palette, an invisible root): the value is excluded and the set is captured again.
      const found =
        entry.auto && exclusions < MAX_EXCLUSIONS ? culprit(resolved, (error as Error).message, initialArgs) : null
      const next = found ? withoutValue(resolved, found[0], found[1]) : null
      if (!next) throw error
      resolved = next
      context.report.warning(
        `${entry.id}: value ${found![0]}=${found![1]} excluded from the set - ${(error as Error).message}`,
      )
      session.reset(slotIndex)
    }
  }
  const variants: IDedupeVariant[] = []
  const keys = new Map<IDedupeVariant, string>()
  for (const sample of samples) {
    const shot = captured[sample.key]
    if (!shot?.light || !shot?.dark) {
      context.report.violation(`${entry.id}: no shot for variant ${sample.key}`)
      continue
    }
    Object.assign(context.assets, shot.light.assets)
    const tree = mergeTrees(
      context.pairIndex,
      context.merge,
      `${entry.id} ${sample.key}`,
      shot.light.tree,
      shot.dark.tree,
      undefined,
      context.tokens.effects,
    )
    bindRadii(tree, context.tokens.numbers)
    const variant: IDedupeVariant = {
      variant: { ...sample.variant },
      tree,
      signature: shot.light.signature,
      stretched: shot.light.stretched,
    }
    if (context.darkCopies) {
      // The same merge with the dark tree first: its layers and sizes, the same color pairs. The report of the
      // first merge already has every color, so this one writes into a report nobody reads.
      const darkTree = mergeTrees(
        context.pairIndex,
        createMergeReport(),
        `${entry.id} ${sample.key}`,
        shot.dark.tree,
        shot.light.tree,
        { group: undefined, darkGeometry: true },
        context.tokens.effects,
      )
      bindRadii(darkTree, context.tokens.numbers)
      if (JSON.stringify(darkTree) !== JSON.stringify(tree)) {
        variant.darkTree = darkTree
        Object.assign(context.assets, shot.dark.assets)
      }
    }
    keys.set(variant, sample.key)
    variants.push(variant)
  }
  for (const axis of axes) {
    const source = resolved.axes.find((candidate) => candidate.name === axis.name)
    const text = source ? plainDescription(argTypes[axisArg(source) as string]?.description) : ''
    if (text) axis.description = text
  }
  const labelPath = resolved.label ? firstTextPath(variants[0]?.tree ?? { type: 'frame', children: [] }) : null
  const component: TBuiltComponent = {
    id: entry.id,
    name: entry.name,
    description: [
      plainDescription(description),
      context.storyUrl(entry.storyId) && `Story: ${context.storyUrl(entry.storyId)}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
    storyUrl: context.storyUrl(entry.storyId),
    axes,
    textProps: labelPath === null ? [] : [{ name: 'Label', path: labelPath }],
    variants,
    dependsOn: entry.dependsOn ?? [],
  }
  // Variants identical in the design (behavior without appearance, container width) are merged.
  const defaults = Object.fromEntries(axes.map((axis) => [axis.name, defaultValue(resolved, axis.name, initialArgs)]))
  const before = new Set(component.variants)
  const collapsed = collapseIdentical(component, defaults)
  if (collapsed.length > 0) {
    component.collapsed = collapsed
    const kept = new Set(component.variants)
    await renameShots(
      context,
      entry.id,
      component.variants.map((variant) => [keys.get(variant)!, variantKey(variant.variant, component.axes)]),
      [...before].filter((variant) => !kept.has(variant)).map((variant) => keys.get(variant)!),
    )
  }
  return { component, description: plainDescription(description) }
}

/** A story as a frame: the story content without wrappers, components inside become instances later. */
async function exportStory(
  story: TIndexEntry,
  session: TCaptureSession,
  slotIndex: number,
  context: IExportContext,
): Promise<IStoryExport> {
  const sample = { key: story.id, args: {}, state: {} }
  const captured = await session.shoot({
    storyId: story.id,
    root: CONTENT_ROOT,
    name: story.name,
    samples: [sample],
    slotIndex,
    shotsFolder: STORIES_FOLDER,
    replay: (story.tags ?? []).includes('play-fn'),
  })
  const shot = captured[sample.key]
  if (!shot?.light || !shot?.dark) throw new Error('no shot')
  Object.assign(context.assets, shot.light.assets)
  const tree = mergeTrees(
    context.pairIndex,
    context.merge,
    story.id,
    shot.light.tree,
    shot.dark.tree,
    undefined,
    context.tokens.effects,
  )
  bindRadii(tree, context.tokens.numbers)
  return { id: story.id, name: story.name, storyUrl: context.storyUrl(story.id), tree }
}

async function exportAll(
  plan: TPlannedItem<TIndexEntry>[],
  context: IExportContext,
  tabs: number,
): Promise<IExportResults> {
  const session = await createCaptureSession({
    staticDir: context.storybook,
    tabs,
    log: context.log,
    shots: context.shots,
  })
  const components = new Map<string, TBuiltComponent>()
  const stories = new Map<string, IStoryExport>()
  const descriptions = new Map<string, string>()
  const fallbacks = new Map<string, string>()
  try {
    const queue: TJob[] = [
      ...plan.flatMap((planned) => planned.components.map((entry): TJob => ({ kind: 'component', entry, planned }))),
      ...plan.flatMap((planned) => planned.frames.map((story): TJob => ({ kind: 'story', story, planned }))),
    ]
    const workers = Array.from({ length: Math.min(tabs, queue.length) }, async (_, slot) => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const started = Date.now()
        const seconds = () => Math.round((Date.now() - started) / 1000)
        if (job.kind === 'component') {
          let result: Awaited<ReturnType<typeof exportComponent>>
          try {
            result = await exportComponent(job.entry, session, slot, context)
          } catch (error) {
            // A component set discovered in the catalog must not bring down the export: the story may have no
            // root in the DOM.
            if (!job.entry.auto) throw error
            session.reset(slot)
            context.report.warning(`${job.entry.id}: catalog set skipped - ${(error as Error).message}`)
            result = null
          }
          if (!result) {
            // Without a component root the "Basic" story also goes as a frame (unless it is already a frame of
            // the item).
            if (job.entry.auto) {
              const story = context.storiesById.get(job.entry.storyId)
              if (story && !job.planned.frames.some((frame) => frame.id === story.id)) {
                fallbacks.set(job.planned.item.title, story.id)
                queue.push({ kind: 'story', story, planned: job.planned })
              }
            }
            continue
          }
          components.set(job.entry.id, result.component)
          if (result.description) descriptions.set(job.planned.item.title, result.description)
          context.log(`${job.entry.id}: ${result.component.variants.length} variants in ${seconds()} s`)
        } else {
          try {
            stories.set(job.story.id, await exportStory(job.story, session, slot, context))
          } catch (error) {
            session.reset(slot)
            context.report.warning(`${job.story.id}: story not exported - ${(error as Error).message}`)
            continue
          }
          context.log(`story ${job.story.id}: ${seconds()} s`)
        }
      }
    })
    await Promise.all(workers)
  } finally {
    await session.close()
  }
  return { components, stories, descriptions, fallbacks }
}

/** Instances inside variants (except the component itself) and stories; `dependsOn` is the plugin's build order. */
function linkInstances(components: TBuiltComponent[], stories: IStoryExport[], report: IReport): string[] {
  const index = buildSignatureIndex(components)
  const outOfMatrix: string[] = []
  const kept: string[] = []
  for (const component of components) {
    const dependsOn = new Set(component.dependsOn)
    for (const variant of component.variants) {
      const where = `${component.id} ${variantLabel(variant.variant)}`
      const result = replaceInstances(variant.tree, index, { selfId: component.id, where })
      variant.tree = result.tree
      for (const id of result.dependsOn) dependsOn.add(id)
      outOfMatrix.push(...result.outOfMatrix)
      kept.push(...result.kept)
    }
    component.dependsOn = [...dependsOn]
  }
  // A dark tree is compared with the dark trees of the sets: a nested component with the sizes of the dark
  // mode is an instance of the dark copy. What stays as layers there was already reported for the light trees.
  if (components.some((component) => component.variants.some((variant) => variant.darkTree))) {
    const darkIndex = buildSignatureIndex(
      components.map((component) => ({
        ...component,
        variants: component.variants.map((variant) => ({ ...variant, tree: variant.darkTree ?? variant.tree })),
      })),
    )
    for (const component of components) {
      for (const variant of component.variants) {
        if (!variant.darkTree) continue
        variant.darkTree = replaceInstances(variant.darkTree, darkIndex, { selfId: component.id }).tree
      }
    }
  }
  for (const story of stories) {
    const result = replaceInstances(story.tree, index, { where: story.id })
    story.tree = result.tree
    outOfMatrix.push(...result.outOfMatrix)
    kept.push(...result.kept)
  }
  // Nodes resembling a variant missing from the matrix: one warning per "where → which component set" pair.
  const grouped = new Map<string, { count: number; example: string }>()
  for (const entry of outOfMatrix) {
    const [where, rest] = entry.split(': ')
    const key = `${where.split(' ')[0]} → ${rest?.split(' ')[0] ?? '?'}`
    const group = grouped.get(key) ?? { count: 0, example: entry }
    group.count += 1
    grouped.set(key, group)
  }
  for (const [key, { count, example }] of grouped) {
    report.warning(`outside the matrix: ${key}: ${count} nodes, for example ${example}`)
  }
  if (kept.length)
    process.stderr.write(
      `Kept as layers (differs from the variant): ${kept.length}\n  ${kept.slice(0, 12).join('\n  ')}\n`,
    )
  return outOfMatrix
}

/** Every tree of the export: the variants with their dark trees, and the stories. */
function allTrees(components: TBuiltComponent[], stories: IStoryExport[]): { where: string; tree: TLayerNode }[] {
  return [
    ...components.flatMap((component) =>
      component.variants.flatMap((variant) => {
        const where = `${component.id} ${variantLabel(variant.variant)}`
        return variant.darkTree
          ? [
              { where, tree: variant.tree },
              { where: `${where} (dark)`, tree: variant.darkTree },
            ]
          : [{ where, tree: variant.tree }]
      }),
    ),
    ...stories.map((story) => ({ where: story.id, tree: story.tree })),
  ]
}

/** Assets nobody references after the replacement with instances are removed from the export. */
function pruneAssets(assets: Record<string, string>, components: TBuiltComponent[], stories: IStoryExport[]): void {
  const used = new Set<string>()
  for (const { tree } of allTrees(components, stories))
    for (const node of walkTree(tree)) if (node.type === 'svg') used.add(node.asset)
  for (const key of Object.keys(assets)) if (!used.has(key)) delete assets[key]
}

/** Ids of the color tokens the layers of the export are bound to. */
function usedColorTokens(components: TBuiltComponent[], stories: IStoryExport[]): Set<string> {
  const used = new Set<string>()
  const note = (ref: TColorRef | undefined): void => {
    if (ref && 'token' in ref) used.add(ref.token)
  }
  for (const { tree } of allTrees(components, stories)) {
    for (const node of walkTree(tree)) {
      if (node.type === 'text' || node.type === 'svg') note(node.color)
      if (node.type === 'text') note(node.decorationColor)
      if (node.type !== 'frame') continue
      for (const paint of node.fills) {
        if (paint.kind === 'solid') note(paint.color)
        else for (const stop of paint.stops) note(stop.color)
      }
      if (node.stroke) {
        note(node.stroke.color)
        for (const stop of node.stroke.paint?.stops ?? []) note(stop.color)
      }
      for (const effect of node.effects) if (effect.type !== 'backgroundBlur') note(effect.color)
    }
  }
  return used
}

/** What the configuration says about literal colors: sets and stories with a reason, and pairs with a reason. */
export interface ILiteralRules {
  exceptions: Record<string, string>
  literalColors: IStoryframeLiteralColor[]
}

/** A configuration pair as colors; `reason` is kept, a value that is not a color drops the pair. */
function parseLiteralColors(rules: ILiteralRules): { light: IRgba; dark: IRgba; reason: string; used: boolean }[] {
  return rules.literalColors.flatMap((entry) => {
    const light = parseColor(entry.light)
    const dark = parseColor(entry.dark ?? entry.light)
    return light && dark ? [{ light, dark, reason: entry.reason, used: false }] : []
  })
}

/** The same color within the rounding of an 8-bit channel and of the alpha in the hundredths. */
function nearColor(a: IRgba, b: IRgba): boolean {
  return (
    Math.abs(a.r - b.r) <= 0.002 &&
    Math.abs(a.g - b.g) <= 0.002 &&
    Math.abs(a.b - b.b) <= 0.002 &&
    Math.abs(a.a - b.a) <= 0.005
  )
}

/**
 * Color literals in the final trees (after the replacement with instances), grouped by value. A pair the
 * configuration lets stay a literal carries the reason in `allowed`: it is named in `literalColors`, or every
 * set and story it occurs in is in `unboundExceptions`. `stale` lists the configuration pairs that matched
 * nothing.
 */
export function collectUnbound(
  components: Pick<TBuiltComponent, 'id' | 'variants'>[],
  stories: Pick<IStoryExport, 'id' | 'tree'>[],
  rules: ILiteralRules = { exceptions: {}, literalColors: [] },
): { colors: IUnboundColor[]; stale: string[] } {
  const found = new Map<string, IUnboundColor & { owners: string[] }>()
  const note = (ref: TColorRef | undefined, where: string, owner: string): void => {
    if (!ref || 'token' in ref || ref.approx) return
    const key = `${JSON.stringify(ref.light)}|${JSON.stringify(ref.dark)}`
    const entry = found.get(key) ?? { light: ref.light, dark: ref.dark, count: 0, where: [], owners: [] }
    entry.count += 1
    if (entry.where.length < 5 && !entry.where.includes(where)) entry.where.push(where)
    if (!entry.owners.includes(owner)) entry.owners.push(owner)
    found.set(key, entry)
  }
  const trees = [
    ...components.flatMap((component) =>
      component.variants.flatMap((variant) => {
        const where = `${component.id} ${variantLabel(variant.variant)}`
        return [
          { owner: component.id, where, tree: variant.tree },
          ...(variant.darkTree ? [{ owner: component.id, where: `${where} (dark)`, tree: variant.darkTree }] : []),
        ]
      }),
    ),
    ...stories.map((story) => ({ owner: story.id, where: story.id, tree: story.tree })),
  ]
  for (const { owner, where, tree } of trees) {
    for (const node of walkTree(tree)) {
      const at = `${where}${node.path ? ` ${node.path}` : ''}`
      if (node.type === 'text' || node.type === 'svg') note(node.color, at, owner)
      if (node.type === 'text') note(node.decorationColor, at, owner)
      if (node.type !== 'frame') continue
      for (const paint of node.fills) {
        if (paint.kind === 'solid') note(paint.color, at, owner)
        else for (const stop of paint.stops) note(stop.color, at, owner)
      }
      if (node.stroke) note(node.stroke.color, at, owner)
      // The shadows of a theme shadow token live in its effect style: their colors are not unbound literals.
      if (node.effectStyle) continue
      for (const effect of node.effects) if (effect.type !== 'backgroundBlur') note(effect.color, at, owner)
    }
  }
  const pairs = parseLiteralColors(rules)
  const colors = [...found.values()].map((entry): IUnboundColor => {
    const pair = pairs.find(
      (candidate) => nearColor(candidate.light, entry.light) && nearColor(candidate.dark, entry.dark),
    )
    if (pair) pair.used = true
    const reasons = entry.owners.map((owner) => rules.exceptions[owner])
    const allowed = pair?.reason ?? (reasons.every(Boolean) ? [...new Set(reasons)].join('; ') : undefined)
    return allowed === undefined ? entry : { ...entry, allowed }
  })
  const hex = (color: IRgba): string =>
    `#${[color.r, color.g, color.b]
      .map((value) =>
        Math.round(value * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')}${color.a < 1 ? ` at ${Math.round(color.a * 100)} %` : ''}`
  const stale = pairs.filter((pair) => !pair.used).map((pair) => `${hex(pair.light)} / ${hex(pair.dark)}`)
  return { colors, stale }
}

function toReport(merge: IMergeReport): IKitReport {
  return {
    unboundColors: [...merge.unbound.values()].map((entry) => ({
      light: entry.light,
      dark: entry.dark,
      count: entry.count,
      where: [...entry.where],
    })),
    ambiguousColors: [...merge.ambiguous.values()],
    outOfMatrix: [],
  }
}

function variantLabel(variant: Record<string, string>): string {
  return Object.entries(variant)
    .map(([axis, value]) => `${axis}=${value}`)
    .join(', ')
}

function sortedRecord(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))
}

export async function main(argv = process.argv.slice(2), root = process.cwd()): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      only: { type: 'string' },
      tabs: { type: 'string', default: '4' },
      shots: { type: 'string' },
      dark: { type: 'boolean', default: false },
    },
  })
  const report = createReport()
  const { config, paths } = await loadProject(root)
  const indexFile = path.join(paths.storybook, 'index.json')
  const hasIndex = await readFile(indexFile).then(
    () => true,
    () => false,
  )
  if (!hasIndex) {
    process.stderr.write(`No ${path.relative(root, indexFile)}: build the static Storybook first (storybook build)\n`)
    return 1
  }
  const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
    name: string
    version: string
  }
  const { tokens, fonts, warnings, optional } = buildTokens(await loadTheme(root, config.theme))
  for (const warning of warnings) report.warning(warning)

  const index = JSON.parse(await readFile(indexFile, 'utf8')) as { entries: Record<string, TIndexEntry> }
  const storyEntries = Object.values(index.entries).filter((entry) => entry.type === 'story')
  const layout = layoutCatalog(storyEntries, config)
  const plan = planJobs(layout, storyEntries, config, values.only ?? null)
  const storyUrl = (storyId: string): string => (config.storyUrl ? `${config.storyUrl}/?path=/story/${storyId}` : '')
  process.stderr.write(
    `Catalog: ${layout.length} pages, ${plan.length} items, ${plan.reduce((sum, item) => sum + item.components.length, 0)} candidate sets, ${plan.reduce((sum, item) => sum + item.frames.length, 0)} stories as frames\n`,
  )
  const shots = values.shots === undefined ? null : path.resolve(root, values.shots || paths.shots.storybook)
  // Old references (past variant keys, vanished stories) only get in the way of the comparison.
  if (shots && !values.only) await rm(shots, { recursive: true, force: true })
  if (shots && values.only) {
    for (const planned of plan) {
      for (const entry of planned.components) {
        await rm(path.join(shots, entry.id), { recursive: true, force: true })
        await rm(path.join(shots, darkCopyId(entry.id)), { recursive: true, force: true })
      }
    }
  }
  const context: IExportContext = {
    report,
    tokens,
    pairIndex: buildPairIndex(tokens.colors),
    merge: createMergeReport(),
    assets: {},
    log: (text: string) => process.stderr.write(`  ${text}\n`),
    storiesById: new Map(storyEntries.map((entry) => [entry.id, entry])),
    storyUrl,
    storybook: paths.storybook,
    // Reference PNGs of stories for the comparison with Figma (`storyframe compare`); without the flag the
    // capture does not make them.
    shots,
    darkShots: shots !== null && values.dark,
    darkCopies: config.darkCopies,
  }
  const started = Date.now()
  const tabs = Math.max(1, parseInt(values.tabs, 10) || 4)
  const results = await exportAll(plan, context, tabs)
  for (const mismatch of context.merge.mismatches) report.warning(mismatch)
  process.stderr.write(`Capture: ${Math.round((Date.now() - started) / 1000)} s\n`)
  const pages = buildPages(plan, results, storyUrl)
  const components = pages
    .flatMap((page) => page.sections.flatMap((section) => section.items))
    .filter((item) => item.component)
    .map((item) => results.components.get(item.component!)!)
  const stories = pages
    .flatMap((page) => page.sections.flatMap((section) => section.items.flatMap((item) => item.stories)))
    .map((id) => results.stories.get(id)!)
  for (const component of components) {
    const earlier = config.renamedFrom[component.id]
    if (earlier) component.renamedFrom = earlier
  }
  const outOfMatrix = linkInstances(components, stories, report)
  // The merged twins and the stretched root flag were needed only by the merging and the instance search.
  for (const component of components) {
    for (const variant of component.variants) {
      delete variant.aliases
      delete variant.stretched
    }
  }
  pruneAssets(context.assets, components, stories)
  const alphaTokens = deriveAlphaTokens({ tokens, components, stories })
  process.stderr.write(`Tokens with alpha: ${alphaTokens.length}\n`)
  const unused = pruneOptionalColors(tokens, optional, usedColorTokens(components, stories))
  if (unused > 0) process.stderr.write(`Optional color tokens without a layer, left out: ${unused}\n`)

  const literals = collectUnbound(components, stories, {
    exceptions: config.unboundExceptions,
    literalColors: config.literalColors,
  })
  // A partial export does not see the whole catalog: a pair missing from it is not stale.
  if (!values.only) {
    for (const pair of literals.stale)
      report.warning(`literalColors: ${pair} is not in the export any more, the entry can be removed`)
  }
  const bundle: IKitBundle = {
    schema: SCHEMA_VERSION,
    kit: { name: packageJson.name, version: packageJson.version },
    builtAt: new Date().toISOString(),
    fonts,
    tokens,
    assets: { svg: sortedRecord(context.assets) },
    components,
    stories,
    pages,
    ...(config.layout ? { layout: config.layout } : {}),
    report: { ...toReport(context.merge), unboundColors: literals.colors, outOfMatrix },
  }
  // No indentation: the bundle is three times smaller, and it is read by the Figma plugin and the tests.
  const json = `${JSON.stringify(bundle)}\n`
  checkBundle(bundle, report, {
    unboundExceptions: config.unboundExceptions,
    bytes: Buffer.byteLength(json),
    strictIds: config.components.map((entry) => entry.id),
  })

  await mkdir(paths.out, { recursive: true })
  const zip = createZip([{ name: 'kit.json', data: json, date: new Date(bundle.builtAt) }])
  const sha256 = (buffer: string | Uint8Array): string => createHash('sha256').update(buffer).digest('hex')
  await writeFile(path.join(paths.out, 'kit.json'), json)
  await writeFile(path.join(paths.out, 'kit.zip'), zip)
  await writeFile(
    path.join(paths.out, 'index.json'),
    `${JSON.stringify(
      {
        version: bundle.kit.version,
        schema: SCHEMA_VERSION,
        files: {
          'kit.json': { bytes: Buffer.byteLength(json), sha256: sha256(json) },
          'kit.zip': { bytes: zip.length, sha256: sha256(zip) },
        },
      },
      null,
      2,
    )}\n`,
  )
  const variants = components.reduce((sum, component) => sum + component.variants.length, 0)
  const collapsed = components.reduce(
    (sum, component) => sum + (component.collapsed ?? []).reduce((inner, entry) => inner + entry.values.length, 0),
    0,
  )
  process.stderr.write(
    `Export: ${tokens.colors.length} colors, ${tokens.typography.length} text styles, ${pages.length} pages, ${components.length} sets, ${variants} variants (values merged: ${collapsed}), ${stories.length} stories as frames, ${Object.keys(context.assets).length} SVG; kit.json ${Buffer.byteLength(json)} bytes, kit.zip ${zip.length} bytes\n`,
  )
  const undecided = bundle.report.unboundColors.filter((entry) => !entry.allowed).sort((a, b) => b.count - a.count)
  process.stderr.write(
    `Literal colors: ${bundle.report.unboundColors.length} pairs, ${bundle.report.unboundColors.length - undecided.length} allowed by the configuration, ${undecided.length} undecided\n`,
  )
  for (const entry of undecided.slice(0, 10)) {
    process.stderr.write(
      `  unbound ×${entry.count}: ${JSON.stringify(entry.light)} / ${JSON.stringify(entry.dark)} - ${entry.where.join('; ')}\n`,
    )
  }
  return printReport(report)
}
