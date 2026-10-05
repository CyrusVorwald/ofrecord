/**
 * How a comment's elements look, in the web app's rows and field and on the emailed page, so what
 * is typed looks like what posts and what is mailed. `body` holds the blocks.
 */
export const commentClasses = {
  body: "flex flex-col gap-2 text-sm wrap-anywhere",
  ul: "list-disc space-y-0.5 pl-5",
  ol: "list-decimal space-y-0.5 pl-5",
  blockquote: "border-l-2 pl-3 text-muted-foreground",
  pre: "overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap",
  code: "rounded-sm bg-muted px-1 py-0.5 font-mono text-xs",
  a: "rounded-xs underline underline-offset-4 outline-none hover:text-foreground/80 focus-visible:ring-3 focus-visible:ring-ring/50",
  strong: "font-semibold",
  mention: "font-medium text-primary",
  /** A mention of the reader, marked as Linear marks one. */
  mentionOfReader: "rounded-sm bg-muted px-0.5",
};
