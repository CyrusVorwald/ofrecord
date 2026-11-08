import { say } from "./toasts";

// Copying a link for the reader to paste (review N3, R2-N3): the one way every "Copy link" writes
// to the clipboard and says so, in one form: "Copied the link to Case 12.", "Copied the links to 3
// cases.". A browser that refuses the clipboard (a permission, an unfocused window) is told
// plainly: at the control that asked, through `onRefused`, else in a toast, since a menu's item
// has closed and left no place to say it.

/** What a copy says: "Copied the link to Case 12.", or "Copied the link." for no name. */
export const copiedWords = (what?: string, extra?: string) =>
  `Copied the link${what ? ` to ${what}` : ""}.${extra ? ` ${extra}` : ""}`;

/**
 * Writes `text` to the clipboard. A promised text is written at once, inside the press that asked,
 * which Safari requires of the clipboard, as a `ClipboardItem` the browser resolves later, as
 * Claude writes one; a browser without it waits for the text, then writes it, as Slack falls back.
 */
function write(text: string | Promise<string>): Promise<void> {
  if (typeof text === "string") return navigator.clipboard.writeText(text);
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard.write)
    return text.then((t) => navigator.clipboard.writeText(t));
  const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
  // A failed text is the caller's to say (`copyText`); the browser may never read the item's.
  blob.catch(() => {});
  return navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
}

/**
 * Copies `text`, says `said`, and answers whether it was copied; `refused` says a refusal. A
 * promised text that fails is the caller's failure, not the clipboard's: it rejects with that
 * error and says nothing, so the caller says it once.
 */
export async function copyText(
  text: string | Promise<string>,
  said: string,
  {
    refused = "The link could not be copied.",
    onRefused = say,
  }: { refused?: string | undefined; onRefused?: ((problem: string) => void) | undefined } = {},
): Promise<boolean> {
  try {
    await write(text);
  } catch {
    // Throws the text's own failure, if it was that.
    await text;
    onRefused(refused);
    return false;
  }
  say(said);
  return true;
}

/**
 * Copies the address of `href`, on this origin, and says so, naming `what` it links to. A promised
 * `href` is written within the press, as `copyText` writes one.
 */
export const copyLink = (
  href: string | Promise<string>,
  what?: string,
  options: { extra?: string; onRefused?: (problem: string) => void } = {},
) => {
  const absolute = (h: string) => new URL(h, window.location.origin).href;
  return copyText(
    typeof href === "string" ? absolute(href) : href.then(absolute),
    copiedWords(what, options.extra),
    { onRefused: options.onRefused },
  );
};
