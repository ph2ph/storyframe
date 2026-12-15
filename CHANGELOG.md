# Changelog

## 0.2.1, 2026-12-15

Text layers are placed by the line, not by the glyphs. The export measured a text by its range, which covers only
the glyphs, while a Figma text layer is as tall as its line; with a line height well above the font's own (MUI
buttons at 1.75, Roboto body1 at 24/16) the Figma line drifted down, and in a stack every next text drifted further.
The line top is the glyph top minus the leading half rounded down to whole CSS pixels, as Blink lays it out.

- Every single-line text layer has the box of its line: in an element with only text, in a frame around a text, in a
  piece of mixed content and in a centered or right-aligned line. The workaround that set the line height of an
  inline element to its glyph height is gone, so such a text binds to its text style again.
- Spaces are kept as written when `white-space` keeps them (`pre`, `pre-wrap`, `break-spaces`): a label `"ID: "`
  before the value keeps its space.
- A line wider than its box with `text-overflow: ellipsis` is start-aligned and cut with an ellipsis whatever its
  `text-align`, as in CSS; centered, it overflowed both edges in Figma and lost its first letters. Any overflow
  counts, not only one above half a pixel.

- A story with a `play` scenario goes as a frame too, in the state the scenario ends with (an open filter window, a
  shown password). The export opens such a story anew in each mode, so the scenario runs again and the dark frame
  holds the same state as the light one. Before, these stories were left out of the file.

## 0.2.0, 2026-12-15

The export format gains optional fields and stays at schema 2: an export of this version is read by the plugin
of 0.1, without the new behavior.

- Layers outside the story root. A story that shows a tooltip, a menu or a dialog open (rendered through a
  portal into `body`) is exported with it: the story frame covers the content and the layers, each layer lies on
  top at its place. A set found by the root class is looked up in the rest of the page as well. The reference
  screenshot of such a story covers the layers too.
- Classes of an Emotion cache with its own `key` (`sb-1irh09w` instead of `css-1irh09w`) are generated classes:
  the key is read from the page (`style[data-emotion]`). Before, the hash got into the signature of every
  variant, and a component in a story became an instance only with byte-identical styles.
- A box turned by a CSS rotation with a plain fill is a vector: the arrow of a tooltip (a square turned by 45°
  under the clipping of its parent) no longer comes out as a rectangle.
- `repeating-linear-gradient` is unrolled into an ordinary linear gradient over the box: a hatch is transferred.
- Shadows of a theme shadow token: the frame carries `effectStyle`, the plugin links the layer to the effect
  style, and the shadow colors are no longer reported as unbound.
- A semi-transparent use of an opaque token with a different alpha per mode (`alpha(main, 0.08)` in the light
  mode, `alpha(main, 0.16)` in the dark one) is a token: `primary/main-08-16`.
- Among tokens with equal values and priority the layer takes the token of its own component, read from the
  layer classes.
- MUI adapter: the `createTheme` option exports the colors MUI derives for its components
  (`palette.TableCell.border`, `palette.FilledInput.bg`, `palette.common.onBackground`); `renamedFrom` carries the
  earlier paths of renamed tokens.
- Theme format: `optional` colors enter the export only when a layer is bound to them; `renamedFrom` on colors,
  numbers, text styles and shadows.
- Configuration: `literalColors` (color pairs allowed to stay literals, with the reason), story ids in
  `unboundExceptions`, `renamedFrom` for renamed sets.
- Dark copies of component sets, for a Figma plan without variable modes. `darkCopies: true` in the
  configuration keeps the layers of the dark mode (`darkTree` of a variant) where they differ from the light
  ones in more than color; the plugin builds the copy from them. The format names the id suffix of a copy
  (`DARK_COPY`, `darkCopyId`) and the matte of dark screenshots (`DARK_MATTE`). `export --shots <folder> --dark`
  takes dark references of the variants into `<set>@dark`, `emulate --dark` draws the copies, `compare` lays the
  pairs of such folders over the dark matte.
- A minimum width or height the browser leaves unresolved (`min(170px, 100%)`, `min-content`) is no longer
  exported as `0`: a frame keeps only a minimum in pixels above zero.
- Export report: every literal color pair lists all its sets and stories (`owners`) and the reason when the
  configuration allows it (`allowed`); the command prints how many pairs are undecided. A configuration pair
  that no longer occurs is a warning.

## 0.1.1, 2026-11-19

- Releases are published from GitHub Actions through npm trusted publishing, with provenance.
- English throughout: CLI output, export warnings and the report, the Variants block, the state labels of the
  Figma sets (`default state`, `on hover`, ...) and token descriptions. Projects that matched the Russian texts of
  0.1.0 should update.

## 0.1.0, 2026-11-19

First version as a separate package. The export and the Variants block are extracted from the @a1s/react-ui UI kit
(there they lived in `scripts/figma` and `.storybook/variants.tsx`) and decoupled from it. The Figma plugin lives
in a separate repository, `storyframe-plugin`, and takes the export format from this package.

- The package is published on npmjs as `@ph2ph/storyframe`, the CLI command is called `storyframe`. MIT license.
- TypeScript sources; the package ships compiled JavaScript with declarations in `dist/`.
- CLI `storyframe`: `export`, `serve`, `shots-server`, `compare`, `emulate`.
  The command runs in the project folder; the paths (`storybook`, `out`, `workDir`) come from the configuration.
- Configuration `storyframe.config.ts` or `.mjs`, the `defineConfig` helper from `@ph2ph/storyframe/config`.
- The project theme in a neutral format (`IStoryframeTheme`) from the `theme` module of the configuration, loaded
  through Vite SSR; the `@ph2ph/storyframe/mui` adapter builds it from `createTheme` themes.
- Plugin decoration roles in the theme: the plugin paints folder backgrounds, labels and documentation frames with
  theme tokens, not with the kit colors and fonts.
- Entry points for the plugin: `./format` (export format), `./variants` (matrix labels), `./zip` (ZIP writer).
- The Variants block: `createDocsPage(config)`, `Variants`, the cell parameter `storyframe.cell`
  (`isVariantsCell`).
- Project token conventions live in the theme, not in the core: the fields `code`, `group`, `priority`, `text`
  (colors) and `circle` (corner radii); the MUI adapter fills them itself and accepts `colorPriority`, `textColor`,
  `circleRadius` for palettes with extensions. The plugin preflight check warns about an export without these
  hints.
- Capture loads all font faces of the page before measuring text: the metrics no longer depend on the order of
  stories in a tab.
