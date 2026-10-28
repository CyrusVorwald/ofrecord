import { say } from "./toasts";

// Copying a link for the reader to paste (review N3): the one way every "Copy link" writes to the
// clipboard and says so. A browser that refuses the clipboard (a permission, an unfocused window)
// is told plainly: at the control that asked, through `onRefused`, else in a toast, since a menu's
// item has closed and left no place to say it.

/** Copies `text`, says `said`, and answers whether it was copied. */
export async function copyText(
  text: string,
  said: string,
  onRefused: (problem: string) => void = say,
): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    onRefused("The link could not be copied.");
    return false;
  }
  say(said);
  return true;
}

/** Copies the address of `href`, on this origin, and says `said`. */
export const copyLink = (
  href: string,
  said = "Link copied",
  onRefused?: (problem: string) => void,
) => copyText(new URL(href, window.location.origin).href, said, onRefused);
