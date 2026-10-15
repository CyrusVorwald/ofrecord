/**
 * How a citation looks wherever it is drawn: in a page's editor, in a comment, and in a reason, so a
 * reference reads the same in each. One whose source the reader cannot read is muted; one a refused
 * Freeze names is marked.
 */
export const referenceClasses =
  "rounded-sm bg-muted px-1 py-0.5 font-medium text-foreground data-[unavailable=true]:text-muted-foreground data-[flagged=true]:bg-destructive/10 data-[flagged=true]:text-destructive";
