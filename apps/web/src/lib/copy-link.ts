import { say } from "./toasts";

// Copying a link for the reader to paste (review N3, R2-N3): the one way every "Copy link" writes
// to the clipboard and says so, in one form: "Copied the link to Case 12.", "Copied the links to 3
// cases.". A browser that refuses the clipboard (a permission, an unfocused window) is told
// plainly: at the control that asked, through `onRefused`, else in a toast, since a menu's item
// has closed and left no place to say it.

/** What a copy says: "Copied the link to Case 12.", or "Copied the link." for no name. */
export const copiedWords = (what?: string, extra?: string) =>
  `Copied the link${what ? ` to ${what}` : ""}.${extra ? ` ${extra}` : ""}`;

/** Copies `text`, says `said`, and answers whether it was copied; `refused` says a refusal. */
export async function copyText(
  text: string,
  said: string,
  {
    refused = "The link could not be copied.",
    onRefused = say,
  }: { refused?: string | undefined; onRefused?: ((problem: string) => void) | undefined } = {},
): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    onRefused(refused);
    return false;
  }
  say(said);
  return true;
}

/** Copies the address of `href`, on this origin, and says so, naming `what` it links to. */
export const copyLink = (
  href: string,
  what?: string,
  options: { extra?: string; onRefused?: (problem: string) => void } = {},
) =>
  copyText(new URL(href, window.location.origin).href, copiedWords(what, options.extra), {
    onRefused: options.onRefused,
  });
