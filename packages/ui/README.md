# @ofrecord/ui

shadcn's components on Base UI (`base-nova`), the design tokens (`src/styles/theme.css`), and the class recipes the server-rendered pages share.

## Adding or updating a component

1. From this package, run the catalog's CLI: `pnpm exec shadcn add <name>`, or `--overwrite` to take an update. The CLI also rewrites the components it depends on; keep the eight below as they are here.
2. Read the diff. A component other than the eight lands exactly as shadcn ships it, but for the divergences listed below.
3. Run `pnpm check`, then this package's tests: `classes.test.ts` fails on a palette colour, or on an arbitrary value shadcn does not ship (the list of shipped ones is in the test).
4. Delete a component nothing imports.

## The eight recipes

alert, badge, button, card, input, label, native select, and textarea keep their class strings in `src/classes`, because the server pages import them through `apps/api/src/styles/classes.gen.ts`. Their components import the recipe. After changing one, run `pnpm --filter @ofrecord/api render`. The recipes differ from upstream on purpose: token values raised for contrast, the outlined button's border (`--input`), the `touch` size of 44 px, and the native select's `text-base` below `md`.

## Our own components

`components/tip.tsx`, a control's name and key in shadcn's tooltip; and `components/command.tsx`, shadcn's command menu rebuilt on Base UI's Autocomplete in place of cmdk, with cmdk's scoring ported to `lib/command-score.ts` (MIT, its licence in a legal comment the build keeps), are this product's; no registry updates them.

## Divergences from upstream

- `sheet.tsx` and `dialog.tsx`: the overlay is `bg-overlay`, a token equal to upstream's `bg-black/10`, so every colour a component names is a token.
- `hooks/use-mobile.ts`: reads `(width < 48rem)`, Tailwind's own `max-md`, through `useSyncExternalStore`, so it agrees with the stylesheet at a fractional width and is right on the first render.
- `sidebar.tsx`: no `sidebar_state` cookie, which nothing reads, and no Ctrl or Cmd with B shortcut, which fired while a person typed; folded off the canvas, it is `inert`, so its links leave the tab order and the accessibility tree.
- Biome rules the shipped code breaks are off per file in `biome.json`: `breadcrumb.tsx`, `field.tsx`, `input-group.tsx`, and `label.tsx`.
