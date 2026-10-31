import { LoadingBar } from "@ofrecord/ui/components/loading-bar";
import { useMatch } from "@tanstack/react-router";
import { useLoaderShown } from "@/lib/pending";
import { loadingTitle } from "@/lib/route-titles";
import { useDocumentTitle } from "@/lib/title";

/**
 * A page still being read, shown only once it has taken a second and then for at least 500 ms, as
 * Linear shows one (the router's `defaultPendingMs` and `defaultPendingMinMs`): a thin bar along
 * the top of the screen over a page left blank, never an outline of what is coming, named for
 * `what` it reads.
 */
export function PageLoading({ what = "page" }: { what?: string }) {
  return <LoadingBar aria-label={`Loading the ${what}`} />;
}

/**
 * A route still being read where its own pending state draws no header (the router's default):
 * the loading bar, and the document titled by the route it loads, "My work", "Case", so a tab,
 * the history, and a screen reader never read the last page's name or the product's alone
 * (final review SC-1; Linear titles each route as it resolves).
 */
export function RoutePending() {
  const routeId = useMatch({ strict: false, select: (match) => match.routeId });
  useDocumentTitle(loadingTitle(routeId ?? ""));
  return <PageLoading />;
}

/**
 * A list read again while its rows stay shown (a filter, a sort, a search): the same thin bar
 * along the top of the list, after 350 ms and for at least 500 ms (`useLoaderShown`). The rows
 * keep their colours, so their text keeps its contrast; it takes no height, so nothing moves.
 * Placed first inside the list's box, which says `aria-busy` meanwhile.
 */
export function ListLoading({
  active,
  what,
  over = false,
}: {
  active: boolean;
  what: string;
  /** Over a box that does not scroll, placed `relative`, out of its flow, so a gap gains nothing. */
  over?: boolean;
}) {
  const shown = useLoaderShown(active);
  return (
    <div className={over ? "absolute inset-x-0 top-0 z-10" : "sticky top-0 z-10 h-0"}>
      {shown && <LoadingBar aria-label={`Loading the ${what}`} className="absolute" />}
    </div>
  );
}
