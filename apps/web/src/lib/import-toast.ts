import { type Query, type QueryClient, QueryObserver } from "@tanstack/react-query";
import { countOf, type ImportJob, importOptions } from "./imports";
import { keys } from "./keys";
import { sayWhile } from "./toasts";

/** How often an import being applied is read again, should the event stream miss its end. */
const POLL_MS = 3_000;
/** How long the toast follows an apply before it says where its result will be, and stops. */
const GIVE_UP_MS = 30 * 60_000;

/**
 * An import applied in the background, followed in a toast that stays until dismissed (records-
 * lists R2-S4), as an audit package's build is: "Importing 300 rows…", then what it did with Open,
 * whose page has its Undo, or why it could not be applied. It watches the import's own read, so it
 * keeps going when the page is left; its importer is also told in their Inbox.
 */
export function followImport(
  queryClient: QueryClient,
  job: ImportJob,
  names: { one: string; many: string },
  open: () => void,
) {
  const rows = job.counts.create + job.counts.update;
  let stop = () => {};
  const toast = sayWhile(`Importing ${countOf(rows, names)}…`, () => stop());
  const observer = new QueryObserver<ImportJob>(queryClient, {
    ...importOptions(job.id),
    refetchInterval: (query: Query<ImportJob>) =>
      query.state.error || !query.state.data?.applying_at ? false : POLL_MS,
  } as never);
  const unsubscribe = observer.subscribe(({ data }) => {
    if (!data || data.applying_at) return;
    stop();
    void queryClient.invalidateQueries({ queryKey: keys.lists("records") });
    void queryClient.invalidateQueries({ queryKey: keys.lists("imports") });
    if (data.status === "applied")
      toast.update(`Imported ${countOf(data.counts.create + data.counts.update, names)}`, {
        label: "Open",
        run: open,
      });
    else toast.update(`Not imported: ${data.apply_error ?? "it could not be applied."}`);
  });
  const giveUp = setTimeout(() => {
    stop();
    toast.update("The import is taking a while. Your Inbox says when it is done.");
  }, GIVE_UP_MS);
  stop = () => {
    unsubscribe();
    clearTimeout(giveUp);
    observer.destroy();
  };
}
