import { belowMd, useMediaQuery } from "@ofrecord/ui/hooks/use-media-query";

/** Below Tailwind's `md`, as `max-md` reads it, and false on the server. */
export function useIsMobile() {
  return useMediaQuery(belowMd, false);
}
