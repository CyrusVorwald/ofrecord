/** A route link drawn as a line tab, as `TabsList variant="line"` draws one: the views and the settings' sections. */
export const tabLink =
  "flex h-11 items-center gap-1.5 border-b-2 border-transparent text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:border-foreground aria-[current=page]:text-foreground md:h-10";

/**
 * A link in a line of text, 44 px tall under a coarse pointer: a version, a record, a case, an
 * instant.
 */
export const textLink =
  "rounded-xs underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center";
