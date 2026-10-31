# @ofrecord/ui

shadcn's components on Base UI (`base-nova`), the design tokens (`src/styles/theme.css`), and a comment's classes (`src/classes/comment.ts`), which the web app and the server-rendered pages share.

## Adding or updating a component

From this package, and only here, since `components.json` is this package's alone:

1. `pnpm exec shadcn add <name> --dry-run`, and note every file it lists: an item rewrites the components it depends on too (sidebar's update rewrites button, input, sheet, tooltip and four more), and each may carry a divergence listed below.
2. `pnpm exec shadcn add <name> --overwrite` (or without it, for a new component).
3. `pnpm exec biome format --write <the files listed>`, since the CLI writes its own style and every line would otherwise differ. (`--dry-run --diff` compares that unformatted text with the formatted file, so it is not the diff to read.)
4. Read `git diff`, and restore each divergence listed below with `git restore -p` on those files. Everything else lands as shadcn ships it.
5. Run `pnpm check` and this package's tests (`classes.test.ts` fails on a palette colour anywhere, and on an arbitrary value in this package's own files), and `pnpm --filter @ofrecord/api render` if a component the server pages draw changed.

Delete a component nothing imports.

## The server pages' classes

The server pages run no React. `apps/api/src/testing/page-styles.ts`, a test-only generator, renders the button, label, input, textarea, native select, and alert with `react-dom/server` and writes the classes they draw into `apps/api/src/styles/classes.gen.ts`, beside the comment's classes from `src/classes/comment.ts`. After changing one of those components, run `pnpm --filter @ofrecord/api render`. `src/classes/textarea.ts` re-exports the textarea's classes only until the web app's comment field imports them from `components/textarea.tsx`.

`lib/utils.ts` is shadcn's own one-line re-export of `cn`, which the utils alias in `components.json` names; the components import `cn` from the `cn` package, as upstream writes them.

## Our own components

`components/tip.tsx`, a control's name and key in shadcn's tooltip; `components/loading-bar.tsx`, the indeterminate bar along the top of the screen a slow page shows, on Base UI's Progress, with its light's keyframes (`animate-loading-bar`) in `styles/globals.css`; `components/command.tsx`, shadcn's command menu rebuilt on Base UI's Autocomplete in place of cmdk, with cmdk's scoring ported to `lib/command-score.ts` (MIT, its licence in a legal comment the build keeps), and `components/scroll-strip.tsx`, a row of tabs or views that scrolls sideways within itself on a phone, its chosen item kept in view and the edge with more past it faded (the fade is in `styles/globals.css`; its pure helpers and their test in `lib/scroll-strip.ts`), are this product's; no registry updates them.

## Divergences from upstream

- `alert.tsx`, `badge.tsx`, `button.tsx`: token values raised for contrast, and the destructive button's hover at `/15` and `/25` where upstream has `/20` and `/30`; the dark destructive badge keeps its 10% tint (DECISIONS.md, the palette); `success` on the alert, `success`, `warning` and `brand` on the badge, and `brand` on the button.
- `button.tsx`: the outlined button's border is `--input`; `data-disabled:opacity-50`, since a button focusable while disabled carries `data-disabled`, not the `disabled` attribute; and 44 px for a phone: the `touch` size always, and below `md`, beside a control's desktop size, the `touch` variant (`<Button size="sm" touch>`).
- `input.tsx` and `native-select.tsx`: 44 px for a phone: `data-size="touch"` on an input and the native select's `touch` size, always, and `data-touch` below `md`; and the native select's `text-base` below `md`.
- `textarea.tsx`: its classes are an exported constant, `textareaClasses`, which the web app's comment field draws a rich text field with.
- `sheet.tsx`, `dialog.tsx`, and `alert-dialog.tsx`: the overlay is `bg-overlay`, a token equal to upstream's `bg-black/10`, so every colour a component names is a token.
- `dialog.tsx` and `alert-dialog.tsx`: below 768 px the popup is a bottom sheet, full width and no taller than the dynamic viewport, and from 768 px its top sits an eighth of the way down, as Linear's dialogs do (`docs/interaction-standard.md`, CT-3 and CT-7); the dialog's popup scrolls its body, and its footer is sticky at the popup's foot, past its padding (`-bottom-4`), opaque (`bg-muted`, where upstream has `bg-muted/50`) so the body does not show through it.
- `dialog.tsx`: `DialogContent` takes `keepMounted`, passed to its portal so a closed dialog keeps what it holds (a form's typing), and `fullOnPhone`, which below 768 px makes it the whole visible screen, sized from the visual viewport through `hooks/use-visual-viewport.ts` (`useVisualViewport` sets `--vvh` and `--vv-top` on the document) and the `top-vv` and `h-vv` utilities in `styles/globals.css`, so the on-screen keyboard never hides its footer, on iOS too. `alert-dialog.tsx`: its phone sheet is full width whatever its `size`.
- `hooks/use-mobile.ts`: reads `(width < 48rem)`, Tailwind's own `max-md`, through `useSyncExternalStore`, so it agrees with the stylesheet at a fractional width and is right on the first render.
- `combobox.tsx`: `ComboboxChip` takes `removeLabel`, the name of its remove button, which upstream leaves unnamed, and its type requires it whenever the button shows. Under a coarse pointer (`pointer-coarse:`) a chip is 32 px with a 32 px remove button whose area reaches 44 px (`after:-inset-1.75`, 7 px past the padding box its 1 px border sits in), and the chips stand 12 px apart (`gap-3`), so no area reaches the next chip's, the next row's, or the field (`combobox.touch.test.tsx`).
- `dropdown-menu.tsx`: below 768 px the menu is a bottom sheet, full width at the screen's foot over a backdrop, as a dialog is (`docs/interaction-standard.md`, CT-7): the positioner's place is overridden (`max-md:fixed!` and the rest), the popup takes the whole width, slides up from the foot and stops at 85% of the screen's height; it has a history entry of its own (`hooks/use-sheet-entry.ts`), so Back closes it and an item acts once the entry is popped, but for one marked `data-in-gesture` (Copy link), which acts inside the press; and a submenu takes the sheet's place with a Back row (`DropdownMenuSub` holds its open state for it). `context-menu.tsx` stays anchored on a long press, as iOS's context menus are (`dropdown-menu.touch.test.tsx`).
- `dropdown-menu.tsx` and `context-menu.tsx`: every item, checkbox item, radio item, and submenu trigger is 44 px below `md` (`max-md:min-h-11`), a target a phone can tap, so no menu in the web app sets it item by item.
- `calendar.tsx`: a day is 44 px below `md` (`max-md:[--cell-size:--spacing(11)]`), a target a phone can tap, where upstream keeps 28 px; `CalendarDayButton` passes `ref={ref}` to its button, which upstream leaves out, so the arrow keys move focus day by day (react-day-picker moves focus only through that ref); its slots (Root, Chevron, DayButton, WeekNumber) are defined once at module scope, where upstream defines them inside `Calendar`, so a selection does not remount every day and drop focus, and `CalendarDayButton` reads the locale from `useDayPicker()` rather than a prop. `calendar.browser.test.tsx` holds both.
- `popover.tsx`: `PopoverContent` takes `anchor`, the positioner's own prop, which upstream leaves out, so the mention menu sits at the caret.
- `sidebar.tsx`: no `sidebar_state` cookie, which nothing reads (the web app keeps the fold for each reader itself), and no Ctrl or Cmd with B shortcut, which fired while a person typed; folded off the canvas, it is `inert`, so its links leave the tab order and the accessibility tree. On a phone its dialog is named by `label` ("Sidebar" unless the caller names it) with no description, where upstream adds "Displays the mobile sidebar.", and its controls say "Toggle sidebar" in sentence case (`sidebar.touch.test.tsx`).
- Biome rules the shipped code breaks are off per file in `biome.json`: `breadcrumb.tsx`, `button-group.tsx`, `field.tsx`, `input-group.tsx`, `item.tsx`, and `label.tsx`; the cognitive complexity limit is off for `lib/command-score.ts`, cmdk's scoring as ported.
