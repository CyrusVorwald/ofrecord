import { lg, useMediaQuery, xl } from "@ofrecord/ui/hooks/use-media-query";

/** Tailwind's breakpoints the app reads in script past `md`. */
const widths = {
  /** 1024 px: the process editor's panel sits over the editor beside its stack. */
  lg,
  /** 1280 px: Inbox and My work show a row's decision beside the list; Insights its pane. */
  xl,
} as const;

/**
 * Whether the window is at least `at` wide, 1280 px unless told 1024 (`lg`): the one hook for it
 * (final review I10), as `!useIsMobile()` is for 768 px; false on the server.
 */
export function useWide(at: keyof typeof widths = "xl") {
  return useMediaQuery(widths[at], false);
}
