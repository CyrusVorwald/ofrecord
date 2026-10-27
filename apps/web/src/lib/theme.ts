import type { Theme } from "@ofrecord/schemas/lists";

// The reader's theme (owner, 24 October; interaction standard DK-1): their system's light or dark,
// or always one, as GitHub's "Sync with system" and Linear's Interface theme. The choice is the
// Member's on the server, and kept in this browser too, so the document's head script draws the
// first paint in it before any script of the app has run: no flash of the other theme. More
// contrast is a media query of its own over both token sets, so it joins any choice.

/** Where this browser keeps the reader's last theme, read by the head script before first paint. */
export const THEME_KEY = "ofrecord.theme";

/**
 * The head script, run before the first paint: the theme kept here, `system` when none, on the
 * document (`data-theme`), and `.dark` from it, following the system's setting and its changes
 * while the choice is `system`. In a block, so its names are not globals.
 */
export const themeScript = `{const d=document.documentElement,m=matchMedia("(prefers-color-scheme: dark)");let t;try{t=localStorage.getItem("${THEME_KEY}")}catch{}d.dataset.theme=t==="light"||t==="dark"?t:"system";const s=()=>d.classList.toggle("dark",d.dataset.theme==="dark"||(d.dataset.theme==="system"&&m.matches));s();m.addEventListener("change",s)}`;

/** Whether `theme` draws dark, given whether the system asks for dark. */
export const drawsDark = (theme: Theme, systemDark: boolean): boolean =>
  theme === "dark" || (theme === "system" && systemDark);

/**
 * Applies the reader's theme now and keeps it in this browser for the next first paint; the head
 * script's listener reads `data-theme` as the system's setting changes.
 */
export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.classList.toggle(
    "dark",
    drawsDark(theme, matchMedia("(prefers-color-scheme: dark)").matches),
  );
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {}
}

/**
 * Forgets the theme kept in this browser, as the person signs out: it is theirs, not the
 * browser's, so the next person to sign in here does not get it before their own (review N11).
 */
export function forgetTheme(): void {
  try {
    localStorage.removeItem(THEME_KEY);
  } catch {}
}
