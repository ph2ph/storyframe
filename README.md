# storyframe

Design system in Figma from a Storybook catalog. The package has two parts:

- **Export** (`storyframe export`): headless Chrome opens a Storybook static build, captures stories into a layer
  tree (auto layout, fills, strokes, shadows, text, SVG) and assembles `kit.json` and `kit.zip` together with the
  project theme tokens.
- **The Variants block** for Storybook docs pages: the same component sets, axes and states as in Figma, so that
  the examples in the catalog and in the file match.

The export is read by the storyframe Figma plugin. It lives in a separate repository, `storyframe-plugin`, and
builds from the export native Light/Dark variables, text and effect styles, component sets with variants and
stories as frames; a repeated run updates the file in place. The plugin takes the export format from this package,
so the exporter and the plugin always speak the same language.

The package knows nothing about a specific catalog: pages, component sets with custom axes and the theme are
defined in the project.

## Requirements

- Node 24 (not lower than 22.22.1): the project configuration and theme module are TypeScript files that Node
  executes itself. The package ships compiled JavaScript with declarations in `dist/`.
- A Storybook 10 static build (`storybook build`) with React and Vite.
- Chrome or Chromium for capture: `google-chrome` by default, another path via the `CHROME` variable.
- Vite in the project if a theme module is set (it is loaded through Vite SSR).

## Installation

The package is published on npmjs as `@ph2ph/storyframe`, the CLI command is called `storyframe`:

```bash
yarn add -D @ph2ph/storyframe
```

## Configuration

`storyframe.config.ts` (or `.mjs`) in the project root. Without the file the export builds a page for every
top-level section of the catalog and finds component sets on its own by the root class `<Prefix><Name>-root`.

```ts
import { defineConfig } from '@ph2ph/storyframe/config'

export default defineConfig({
  // Paths are relative to the project root; the values below are the defaults.
  storybook: 'storybook-static',
  out: 'storybook-static/figma-data',
  workDir: '.storyframe',
  // Theme module: without it the export runs without variables and styles.
  theme: './storyframe.theme.ts',
  storyUrl: 'https://storybook.example.com',
  pages: [
    { id: 'components', name: 'Components', include: ['Components', 'Components MUI'] },
    { id: 'icons', name: 'Icons', include: ['Components/Icons'] },
  ],
  exclude: ['Internal'],
  skip: { Box: 'a wrapper without a look of its own' },
  components: [
    {
      id: 'Button',
      name: 'Inputs/Button',
      storyId: 'components-mui-inputs-button--basic',
      storyFile: 'src/Button.stories.tsx',
      root: '.MuiButton-root',
      axes: [
        { name: 'Variant', arg: 'variant' },
        { name: 'Color', arg: 'color', exclude: ['inherit'] },
      ],
      states: ['default', 'hover', 'disabled'],
      label: true,
    },
  ],
  // A set or a story (by its Storybook id) that may keep colors without a token, with the reason.
  unboundExceptions: {
    Checkbox: 'the backdrop of a filled control is blend(surface, color), one value per color',
    'guideline-palette--brand': 'swatches show the colors of one mode',
  },
  // A color pair that may stay a literal wherever it occurs, with the reason.
  literalColors: [{ light: '#393736', dark: '#e5908a', reason: 'hover border: darken(main, 0.1)' }],
  // A renamed set keeps its Figma component: the id of today and the ids it had before.
  renamedFrom: { ActionButton: 'Button' },
  // The Figma plan has no variable modes: the plugin builds dark copies of the sets, see below.
  darkCopies: true,
  layout: { maxWidth: 1980 },
})
```

`.storyframe/` should be added to `.gitignore`.

### Layers outside the story root

Component libraries render dialogs, menus and tooltips through a portal into `body`, outside the story root.

- A story that shows such a layer open is exported with it: the frame of the story covers the content and the
  layers around it, each layer lies on top at the place the browser put it.
- A component set is captured from wherever its root is. A set whose story opens by an arg names the root and
  the arg in the configuration:

  ```ts
  {
    id: 'Menu',
    name: 'Navigation/Menu',
    storyId: 'components-mui-navigation-menu--basic',
    storyFile: 'src/Menu.stories.tsx',
    root: '.MuiMenu-paper',
    axes: [],
    states: ['default'],
    fixedArgs: { open: true },
  }
  ```

- A set found by the root class is looked up in the story first and then in the rest of the page.

A story that opens the layer only on a click has nothing to export: it needs an `open` arg or a story of the
open state.

### Colors without a token

A layer color is bound to a token when a token has the same values in both modes. The export report
(`report.unboundColors` in `kit.json`, the summary in the command output) lists the pairs that stayed literals,
with every set and story they occur in. A set from `components` fails the export on an undecided pair. Each pair
is decided in one of three ways:

- the theme gets a token (see `createTheme` and the extra colors of the theme module below);
- `literalColors` names the pair, with the reason: it is allowed everywhere, and comes back as undecided when
  the theme changes its values;
- `unboundExceptions` names the set or the story, with the reason: every literal in it is allowed.

Not literals, though no palette token has such values:

- a semi-transparent use of an opaque token: `alpha(main, 0.08)` is the variable `primary/main-08`; when the
  modes take different alphas, both are in the name, `primary/main-08-16`;
- the shadows of a theme shadow token: the layer is linked to the effect style.

## Theme

The default export of the theme module is a theme in the storyframe format (the `IStoryframeTheme` type from
`@ph2ph/storyframe/config`): an object or a function, possibly async. Values are in CSS, as the component theme
writes them: light and dark mode colors, corner radius and spacing numbers, text styles, shadows, the canvas glow,
fonts and the plugin decoration roles.

For MUI the format is built by an adapter:

```ts
import { muiTheme } from '@ph2ph/storyframe/mui'
import { darkTheme, lightTheme } from './src/theme'

export default () =>
  muiTheme({
    light: lightTheme,
    dark: darkTheme,
    fonts: [{ family: 'Inter', weights: [400, 500, 700] }],
    radii: { borderRadius: 'md' },
    shadowNames: { 1: 'soft', 2: 'raised' },
    extraTypography: [{ prefix: 'mono', fontFamily: '"JetBrains Mono", monospace', variants: ['body2'] }],
    canvas: 'palette.background.gradient',
    describe: (address) => (address === 'palette.primary.main' ? 'Action color' : undefined),
    // MUI's own createTheme: the colors MUI derives for its components become tokens too.
    createTheme,
    // A renamed token keeps its Figma variable: the path of today and the paths it had before.
    renamedFrom: { 'palette.text.accent': 'palette.text.link' },
  })
```

With `createTheme` (imported from `@mui/material/styles`) the adapter also exports the colors MUI derives from
the palette for its components: `palette.TableCell.border`, `palette.FilledInput.bg`, `palette.Skeleton.bg`,
`palette.common.onBackground` under the outlined border. MUI names them only in a theme with CSS variables, so
the adapter builds one from the palettes of both modes and reads the values from it; the project theme stays as
it is. Only those a layer of the catalog takes enter the export.

Colors the project theme computes outside `palette` are added to the result of the adapter:

```ts
const theme = muiTheme({ light: lightTheme, dark: darkTheme })
export default {
  ...theme,
  colors: [
    ...theme.colors,
    { id: 'modeColors.ink', name: 'modeColors/ink', light: '#36322f', dark: '#ffffff', code: 'modeColors(isDark).ink' },
  ],
}
```

Decoration roles (`canvas`, `text`, `textSecondary`, `textDisabled`, `divider`, `title`, `heading`,
`subheading`, `body`, `caption`) are token paths the plugin uses to draw the canvas, labels and documentation
frames. In the MUI adapter they point by default to `palette.background.default`, `palette.text.*`,
`palette.divider` and `typography` variants; the `roles` option overrides them.

Project token conventions also come from the theme, the core does not parse token paths:

- `code`: how the token is written in code (`theme.palette.primary.main`, `var(--color-primary)`): a hint in the
  description and the variable code syntax in Dev Mode;
- `group` and `priority` (colors): the choice among tokens with equal values: the lower priority for the paint
  role (`fill`, `text`, `stroke`) wins, on a tie the group of the neighboring layer, then the shorter token path;
- `text` (colors): a text color: the variable is offered to text and shapes, but not to frame fills;
- `circle` (corner radii): the full-circle corner radius: it binds to corners not smaller than half of the
  shorter side;
- `optional` (colors): the token enters the export only if a layer is bound to it;
- `renamedFrom` (any token): the earlier ids of a renamed token. The plugin moves the variable or the style in
  the file to the new id instead of deprecating it next to a new one.

Among tokens with equal values and equal priority the layer takes the token of its own component: the track of a
slider is `Slider.primaryTrack`, not `LinearProgress.primaryBg`. The component is read from the classes of the
layer, `Block-element` with a library prefix (`MuiSlider-track`).

The MUI adapter fills them by MUI conventions (`MUI_COLOR_PRIORITY`, `MUI_TEXT_COLOR`). A palette with extensions
passes its own lists via the `colorPriority` and `textColor` options, and the full-circle corner radius key via
the `circleRadius` option.

## Commands

The command runs in the project folder:

```bash
storyframe export [--only <substring>] [--tabs 4]  # export into <out>: kit.json, kit.zip, index.json
storyframe export --shots <folder> [--dark]        # the same plus reference PNGs for comparison
storyframe serve                                   # Storybook static build with CORS on localhost:6009
storyframe shots-server                            # receiver of screenshots from the plugin on localhost:6010
storyframe emulate [--only <substring>] [--dark]   # plugin emulation in the browser: screenshots of kit.json layers
storyframe compare                                 # comparison of Figma (or emulation) screenshots with references
```

### Dark copies of the sets

A collection of Figma variables has one mode on a plan without modes, so the dark colors live in a second
collection, and a set bound to the light one cannot turn dark. There the plugin builds a dark copy of every set
(its option "Dark copies of the sets"): the same variants bound to the dark collection.

- `darkCopies: true` in the configuration keeps the layers of the dark mode in the export (`darkTree` of a
  variant) wherever they differ from the light ones in more than color: a thicker border, another size. The
  copy of such a variant is built from them. Without the option, and for the variants that do not differ, the
  copy has the layers of the light mode with the dark values of the colors and the dark shadows of the theme.
- `--dark` checks the copies: the export also takes the dark mode reference of every variant, the emulation also
  draws every copy. Both go into folders named after the set with the `@dark` suffix (`Button@dark`), the plugin
  sends the snapshots of the copies into folders of the same names, and `compare` lays such pairs over a dark
  matte instead of white.

Stories exported as frames get no dark copies.

`--only` exports a part of the catalog for checking. Do not apply such an export to the working Figma file: the
plugin removes the folders and items missing from it (their component sets move to Deprecated, "Deprecated").

Capture keeps `--tabs` Chrome tabs open; on a machine without spare memory use `--tabs 2`.

## The Variants block in Storybook

Requires `@storybook/addon-docs` and the `storybook-addon-pseudo-states` addon (hover and focus in cells).

```tsx
// .storybook/preview.tsx
import { createDocsPage, isVariantsCell } from '@ph2ph/storyframe/storybook'
import config from '../storyframe.config'

export default {
  parameters: { docs: { page: createDocsPage(config) } },
  decorators: [
    (Story, context) => {
      // A matrix cell does not need the padding and background of a standalone story.
      const cell = isVariantsCell(context.parameters)
      return (
        <div style={{ padding: cell ? 0 : 24 }}>
          <Story />
        </div>
      )
    },
  ],
}
```

A custom docs page can be assembled from the `Variants` block with the `config` prop.

## The Figma plugin

The plugin is developed in the [storyframe-plugin](https://github.com/ph2ph/storyframe-plugin) repository: its
build, tests and the designer guide live there. This package gives the plugin shared code through three entry points:

- `@ph2ph/storyframe/format`: the export format types and `SCHEMA_VERSION`;
- `@ph2ph/storyframe/variants`: axis and state labels of the variant matrix, shared by Figma and the Variants
  block;
- `@ph2ph/storyframe/zip`: the ZIP writer the plugin uses to assemble its archive.

The export format changes in lockstep across `app/export/capture/types.ts`, `schema.ts` and the plugin code. An
incompatible change bumps `SCHEMA_VERSION`, and the plugin refuses to apply an export of another schema.

## Development

```bash
yarn build         # tsc into dist/: compiled JavaScript and declarations, the only thing that ships
yarn test          # vitest over the TypeScript sources: exporter, DOM converter, MUI adapter
yarn typecheck     # tsc over the package without emit
yarn lint
yarn format
```

The sources are TypeScript (`app/`, `bin/`) and run in Node directly during development. A project that links
the package from a sibling folder (`portal:`) uses `dist/`, so run `yarn build` after changes.

Checking the plugin against a real project export lives in the `storyframe-plugin` repository.

## License

MIT, the text is in the [LICENSE](LICENSE) file. The package can be used, modified and distributed in any
projects, including commercial ones, as long as the copyright notice is kept.
