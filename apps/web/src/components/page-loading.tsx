import { LoadingBar } from "@ofrecord/ui/components/loading-bar";

/**
 * A page still being read, shown only once it has taken a second and then for at least 500 ms, as
 * Linear shows one (the router's `defaultPendingMs` and `defaultPendingMinMs`): a thin bar along
 * the top of the screen over a page left blank, never an outline of what is coming, named for
 * `what` it reads.
 */
export function PageLoading({ what = "page" }: { what?: string }) {
  return <LoadingBar aria-label={`Loading the ${what}`} />;
}
