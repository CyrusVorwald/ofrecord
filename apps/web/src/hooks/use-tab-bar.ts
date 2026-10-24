import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { useMatchRoute } from "@tanstack/react-router";

/**
 * Whether the phone's tab bar shows (wave 7, D-9): below 768 px, on the places a person goes to and
 * from, the Inbox, My work, and a list of cases or records (not search, whose field has focus, and
 * the bar steps aside for a field), as Linear Mobile keeps its bar
 * on its top-level screens and drops it inside an issue, where the page's own bar takes the foot.
 */
export function useTabBar(): boolean {
  const matchRoute = useMatchRoute();
  const mobile = useIsMobile();
  return (
    mobile &&
    !!(
      matchRoute({ to: "/inbox" }) ||
      matchRoute({ to: "/work" }) ||
      matchRoute({ to: "/projects/$projectSlug/cases" }) ||
      matchRoute({ to: "/projects/$projectSlug/objects/$objectSlug" })
    )
  );
}
