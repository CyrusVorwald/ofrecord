/** A route link drawn as a line tab, as `TabsList variant="line"` draws one: the views and the settings' sections. */
export const tabLink =
  "flex h-11 items-center gap-1.5 border-b-2 border-transparent text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-[current=page]:border-foreground aria-[current=page]:text-foreground md:h-10";

/** A link in a line of text, 44 px tall on a phone: a version, a record, a case, an instant. */
export const textLink =
  "rounded-xs underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-md:inline-flex max-md:min-h-11 max-md:items-center";

/** A list row drawn as a link: the cases, the assignments, the records. */
export const rowLink =
  "px-4 py-2 outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset data-[active]:bg-muted";
