# @ofrecord/ui

shadcn's components on Base UI (`base-nova`), the design tokens (`src/styles/theme.css`), and the class recipes the server-rendered pages share.

## Adding or updating a component

1. From this package, and only here, since `components.json` is this package's alone, run the catalog's CLI: `pnpm exec shadcn add <name>`, or `--overwrite` to take an update. The CLI also rewrites the components it depends on; keep the recipes below as they are here.
2. Read the diff. A component other than those of the nine recipes lands exactly as shadcn ships it, but for the divergences listed below.
3. Run `pnpm check`, then this package's tests: `classes.test.ts` fails on a palette colour, or on an arbitrary value shadcn does not ship (the list of shipped ones is in the test).
4. Delete a component nothing imports.

## The nine recipes

alert, badge, button, card, comment, input, label, native select, and textarea keep their class strings in `src/classes`, because the server pages import them through `apps/api/src/styles/classes.gen.ts`. Their components import the recipe, but for card, which has no component and is the server pages' own surface, and comment, the comment body's and the mention's classes, which the web app's comment field and body import. After changing one, run `pnpm --filter @ofrecord/api render`. The recipes differ from upstream on purpose:

- token values raised for contrast, and the destructive button's hover at `/15` and `/25` where upstream has `/20` and `/30`; the dark destructive badge keeps its 10% tint (DECISIONS.md, the palette);
- `success` on the alert, and `success` and `warning` on the badge;
- the outlined button's border (`--input`);
- `data-disabled:opacity-50` on the button, since a button focusable while disabled carries `data-disabled`, not the `disabled` attribute;
- 44 px for a phone: the button's and native select's `touch` size and the input's `data-size="touch"`, always; and below `md`, beside a control's desktop size, the button's `touch` variant (`<Button size="sm" touch>`, which `button.tsx` passes to the recipe) and `data-touch` on an input or a native select;
- the native select's `text-base` below `md`.

## Our own components

`components/tip.tsx`, a control's name and key in shadcn's tooltip; `components/loading-bar.tsx`, the indeterminate bar along the top of the screen a slow page shows, on Base UI's Progress, with its light's keyframes (`animate-loading-bar`) in `styles/globals.css`; `components/command.tsx`, shadcn's command menu rebuilt on Base UI's Autocomplete in place of cmdk, with cmdk's scoring ported to `lib/command-score.ts` (MIT, its licence in a legal comment the build keeps), and `components/scroll-strip.tsx`, a row of tabs or views that scrolls sideways within itself on a phone, its chosen item kept in view and the edge with more past it faded (the fade is in `styles/globals.css`; its pure helpers and their test in `lib/scroll-strip.ts`), are this product's; no registry updates them.

## Divergences from upstream

- `sheet.tsx`, `dialog.tsx`, and `alert-dialog.tsx`: the overlay is `bg-overlay`, a token equal to upstream's `bg-black/10`, so every colour a component names is a token.
- `dialog.tsx` and `alert-dialog.tsx`: below 768 px the popup is a bottom sheet, full width and no taller than the dynamic viewport, and from 768 px its top sits an eighth of the way down, as Linear's dialogs do (`docs/interaction-standard.md`, CT-3 and CT-7); the dialog's popup scrolls its body, and its footer is sticky at the popup's foot, past its padding (`-bottom-4`), opaque (`bg-muted`, where upstream has `bg-muted/50`) so the body does not show through it.
- `dialog.tsx`: `DialogContent` takes `keepMounted`, passed to its portal so a closed dialog keeps what it holds (a form's typing), and `fullOnPhone`, which below 768 px makes it the whole visible screen, sized from the visual viewport through `hooks/use-visual-viewport.ts` (`useVisualViewport` sets `--vvh` and `--vv-top` on the document) and the `top-vv` and `h-vv` utilities in `styles/globals.css`, so the on-screen keyboard never hides its footer, on iOS too. `alert-dialog.tsx`: its phone sheet is full width whatever its `size`.
- Every component imports `cn` from the `cn` package, where shadcn writes the utils alias (`@ofrecord/ui/lib/utils`); after `shadcn add --overwrite`, put that import back. `lib/utils.ts` stays as the re-export the web app and the API's page-styles test import.
- `hooks/use-mobile.ts`: reads `(width < 48rem)`, Tailwind's own `max-md`, through `useSyncExternalStore`, so it agrees with the stylesheet at a fractional width and is right on the first render.
- `combobox.tsx`: `ComboboxChip` takes `removeLabel`, the name of its remove button, which upstream leaves unnamed, and its type requires it whenever the button shows. Under a coarse pointer (`pointer-coarse:`) a chip is 32 px with a 32 px remove button whose area reaches 44 px (`after:-inset-1.75`, 7 px past the padding box its 1 px border sits in), and the chips stand 12 px apart (`gap-3`), so no area reaches the next chip's, the next row's, or the field (`combobox.touch.test.tsx`).
- `dropdown-menu.tsx` and `context-menu.tsx`: every item, checkbox item, radio item, and submenu trigger is 44 px below `md` (`max-md:min-h-11`), a target a phone can tap, so no menu in the web app sets it item by item.
- `calendar.tsx`: a day is 44 px below `md` (`max-md:[--cell-size:--spacing(11)]`), a target a phone can tap, where upstream keeps 28 px; `CalendarDayButton` passes `ref={ref}` to its button, which upstream leaves out, so the arrow keys move focus day by day (react-day-picker moves focus only through that ref); its slots (Root, Chevron, DayButton, WeekNumber) are defined once at module scope, where upstream defines them inside `Calendar`, so a selection does not remount every day and drop focus, and `CalendarDayButton` reads the locale from `useDayPicker()` rather than a prop. `calendar.browser.test.tsx` holds both.
- `popover.tsx`: `PopoverContent` takes `anchor`, the positioner's own prop, which upstream leaves out, so the mention menu sits at the caret.
- `sidebar.tsx`: no `sidebar_state` cookie, which nothing reads (the web app keeps the fold for each reader itself), and no Ctrl or Cmd with B shortcut, which fired while a person typed; folded off the canvas, it is `inert`, so its links leave the tab order and the accessibility tree. On a phone its dialog is named by `label` ("Sidebar" unless the caller names it) with no description, where upstream adds "Displays the mobile sidebar.", and its controls say "Toggle sidebar" in sentence case (`sidebar.touch.test.tsx`).
- Biome rules the shipped code breaks are off per file in `biome.json`: `breadcrumb.tsx`, `button-group.tsx`, `field.tsx`, `input-group.tsx`, `item.tsx`, and `label.tsx`; the cognitive complexity limit is off for `lib/command-score.ts`, cmdk's scoring as ported.
