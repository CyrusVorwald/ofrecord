import { type Query, type QueryClient, QueryObserver } from "@tanstack/react-query";
import { ApiError } from "./api";
import { countedNames } from "./format";
import { type ImportJob, importOptions } from "./imports";
import { keys } from "./keys";
import { sayWhile } from "./toasts";

/** How often an import being applied or undone is read again, should the event stream miss its end. */
const POLL_MS = 3_000;
/** How long the toast follows it before it says where its result will be, and stops. */
const GIVE_UP_MS = 30 * 60_000;

/** A read the server refused, never one that failed on the way: a 4xx answer. */
const refused = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status < 500;

/** What runs in the background: an import's apply, or its Undo (eow-c C10). */
type Run = "apply" | "undo";

const running = (job: ImportJob, run: Run) => (run === "apply" ? job.applying_at : job.undoing_at);

/** What the toast says once a run ended: done, with Open, or why not. */
function endOf(data: ImportJob, run: Run, names: { one: string; many: string }) {
  if (run === "apply")
    return data.status === "applied"
      ? {
          title: `Imported ${countedNames(data.counts.create + data.counts.update, names)}`,
          done: true,
        }
      : { title: `Not imported: ${data.apply_error ?? "it could not be applied."}`, done: false };
  return data.status === "undone"
    ? { title: "Undone the import", done: true }
    : { title: `Not undone: ${data.undo_error ?? "it could not be undone."}`, done: false };
}

/**
 * An import applied or undone in the background, followed in a toast that stays until dismissed
 * (records-lists R2-S4), as an audit package's build is: "Importing 300 rows…" or "Undoing the
 * import…", then what it did with Open, whose page has its Undo, or why it could not be done. It
 * watches the import's own read, so it keeps going when the page is left; a read refused, as when
 * the person lost access meanwhile, ends it and says so (final review I6). The person is also told
 * in their Inbox.
 */
export function followImport(
  queryClient: QueryClient,
  job: ImportJob,
  names: { one: string; many: string },
  open: () => void,
  run: Run = "apply",
) {
  const rows = job.counts.create + job.counts.update;
  let stop = () => {};
  const toast = sayWhile(
    run === "apply" ? `Importing ${countedNames(rows, names)}…` : "Undoing the import…",
    () => stop(),
  );
  const observer = new QueryObserver<ImportJob>(queryClient, {
    ...importOptions(job.id),
    // A blip is read again; a read the server refuses is not (eow-c review 8).
    refetchInterval: (query: Query<ImportJob>) =>
      refused(query.state.error) || (query.state.data && !running(query.state.data, run))
        ? false
        : POLL_MS,
  } as never);
  const unsubscribe = observer.subscribe(({ data, error }) => {
    // Refused, as when the reader lost access meanwhile: said in the server's words, with no way
    // to a page they cannot read; a transient failure waits for the next read.
    if (refused(error)) {
      stop();
      toast.update(error.message);
      return;
    }
    if (!data || running(data, run)) return;
    stop();
    void queryClient.invalidateQueries({ queryKey: keys.lists("records") });
    void queryClient.invalidateQueries({ queryKey: keys.lists("imports") });
    const said = endOf(data, run, names);
    toast.update(said.title, ...(said.done ? [{ label: "Open", run: open }] : []));
  });
  const giveUp = setTimeout(() => {
    stop();
    toast.update(
      `The ${run === "apply" ? "import" : "Undo"} is taking a while. Your Inbox says when it is done.`,
    );
  }, GIVE_UP_MS);
  stop = () => {
    unsubscribe();
    clearTimeout(giveUp);
    observer.destroy();
  };
}
