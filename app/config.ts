/*
 * Entry point of `@ph2ph/storyframe/config`: the configuration types and a typing helper. No Node modules, since
 * the configuration is also imported by the project's Storybook (the Variants block).
 */

/** Set axis by a story argument: the values come from `argTypes`, minus the excluded ones. */
export interface IStoryframeArgAxis {
  name: string
  arg: string
  exclude?: string[]
}

/** Set axis with explicit values: story arguments or the root (`{ root: selector }`) for each value. */
export interface IStoryframeValuesAxis {
  name: string
  values: Record<string, Record<string, unknown>>
}

export type TStoryframeState = 'default' | 'hover' | 'focus' | 'disabled' | 'error'

/** A set with axes that the export cannot derive from `argTypes` on its own. */
export interface IStoryframeComponent {
  /** Set name in the Figma file and the key for skips and exceptions. */
  id: string
  /** Group and name of the set (`Inputs/Button`). */
  name: string
  storyId: string
  storyFile: string
  /** Selector of the component root in the story. */
  root: string
  axes: (IStoryframeArgAxis | IStoryframeValuesAxis)[]
  states: TStoryframeState[]
  /** The first text layer is the set's `Label` property. */
  label?: boolean
  fixedArgs?: Record<string, unknown>
  dependsOn?: string[]
  /** Arguments that show the state without interaction (a field with `focused`): for the Variants block. */
  stateArgs?: Partial<Record<TStoryframeState, Record<string, unknown>>>
}

/** A color pair that stays a literal in the export, and why. */
export interface IStoryframeLiteralColor {
  light: string
  dark?: string
  reason: string
}

/** Figma page: catalog sections by story title prefixes. */
export interface IStoryframePage {
  /** Page id in the file: the plugin finds the page by it on the next run. Defaults to `name`. */
  id?: string
  name: string
  include: string[]
}

export interface IStoryframeConfig {
  /** Storybook static build relative to the project root. Defaults to `storybook-static`. */
  storybook?: string
  /** Export folder. Defaults to `<storybook>/figma-data`. */
  out?: string
  /** Working folder: plugin builds, comparison screenshots. Defaults to `.storyframe`. */
  workDir?: string
  /** Project theme module: its default export is a storyframe-format theme (the `@ph2ph/storyframe/mui` adapter). */
  theme?: string
  /** URL of the published Storybook for the "Story" links. */
  storyUrl?: string
  /** Figma pages. By default, a page for each top-level section of the catalog. */
  pages?: IStoryframePage[]
  /** Title prefixes left out of the file. */
  exclude?: string[]
  /** Components that do not become sets: name → reason. */
  skip?: Record<string, string>
  components?: IStoryframeComponent[]
  /**
   * Sets and stories allowed to have colors not bound to tokens: set id or story id → reason. A story whose
   * whole point is fixed colors (palette swatches of one mode) is named here by its Storybook id.
   */
  unboundExceptions?: Record<string, string>
  /**
   * Color pairs allowed to stay literals wherever they occur, with the reason: values the theme computes
   * without a token (`darken(main, 0.1)` of a hover border). The values are CSS colors of the light and the
   * dark mode; without `dark`, the same in both. When the theme changes, the pair no longer matches, and the
   * color comes back to the report as undecided.
   */
  literalColors?: IStoryframeLiteralColor[]
  /**
   * Renamed sets: the set id of today → the ids it had before. The plugin moves the set in the file to the new
   * id instead of building a new one and deprecating the old, so the instances in the mockups keep their
   * component. An entry can be removed once every file was updated with an export that carried it.
   */
  renamedFrom?: Record<string, string | string[]>
  /**
   * The Figma file has no variable modes (a plan with one mode per collection), and the plugin builds a dark
   * copy of every component set there. The export then keeps the layers of the dark mode for the variants where
   * they differ from the light ones in more than color, so the copy has the sizes of the dark theme.
   */
  darkCopies?: boolean
  /** File layout: the largest folder width on a page (by default the plugin takes 1980). */
  layout?: { maxWidth: number }
}

/** Typing helper for `storyframe.config.ts`: returns the configuration as is. */
export function defineConfig(config: IStoryframeConfig): IStoryframeConfig {
  return config
}

export type {
  IStoryframeColor,
  IStoryframeFont,
  IStoryframeNumber,
  IStoryframeRoles,
  IStoryframeShadow,
  IStoryframeTheme,
  IStoryframeTypography,
} from './theme.ts'
