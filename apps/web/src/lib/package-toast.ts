import { type Query, type QueryClient, QueryObserver } from "@tanstack/react-query";
import { ApiError } from "./api";
import { exportReadAt, exportSaid } from "./exports";
import { exportLink, packageLink } from "./files";
import { formatTime } from "./format";
import { saveFrom } from "./save-file";
import { auditPackage, type ExportRow, exportRow } from "./tables";
import { sayWhile } from "./toasts";

/** How often a building thing is read again, should the event stream miss its settling (review N4). */
const POLL_MS = 5_000;
/** How long a toast follows a build before it says it is taking long and stops watching. */
const GIVE_UP_MS = 30 * 60_000;

/** Whether a thing is still being built, so its read is polled. */
export const stillBuilding = (status: string | undefined) =>
  status === "queued" || status === "building";

/**
 * Something built for the reader in the background, followed in a toast rather than a block in the
 * page (wave 7, RL-1 and RL-12): `building` while it builds, then `ready` with Download, or its
 * failure's reason. It watches the thing's own read, which the event stream reads again as it
 * settles and a slow poll reads meanwhile, so it keeps going when the page is left; dismissing the
 * toast stops it, and past half an hour it stops and says where the thing will be.
 */
function follow<
  T extends { status: string; failure_reason: string | null; filename?: string | null },
>(
  queryClient: QueryClient,
  /** The thing's read, `queryOptions` of `tables.ts`. */
  options: object,
  said: {
    building: string;
    ready: (row: T) => string;
    later: string;
    download: () => Promise<void>;
  },
) {
  let stop = () => {};
  const toast = sayWhile(said.building, () => stop());
  const observer = new QueryObserver<T>(queryClient, {
    ...options,
    // A read the server refuses is not polled again; its sentence ends the toast (second review N2).
    refetchInterval: (query: Query<T>) =>
      query.state.error
        ? false
        : !query.state.data || stillBuilding(query.state.data.status)
          ? POLL_MS
          : false,
  } as never);
  const unsubscribe = observer.subscribe(({ data, error }) => {
    if (error instanceof ApiError && error.status < 500) {
      stop();
      toast.update(error.message);
      return;
    }
    if (!data || stillBuilding(data.status)) return;
    stop();
    // Its Download says so in place when the link cannot be read, and offers it again.
    const download = {
      label: "Download",
      run: () =>
        void said
          .download()
          .catch(() =>
            toast.update(`${said.ready(data)}. It could not be downloaded; try again.`, download),
          ),
    };
    if (data.status === "ready") toast.update(said.ready(data), download);
    else toast.update(data.failure_reason ?? "It could not be built.");
  });
  const giveUp = setTimeout(() => {
    stop();
    toast.update(said.later);
  }, GIVE_UP_MS);
  stop = () => {
    unsubscribe();
    clearTimeout(giveUp);
    observer.destroy();
  };
}

/** An audit package asked for from a list, followed in a toast (RL-12). */
export function watchPackage(queryClient: QueryClient, row: { project_id: string; id: string }) {
  follow(queryClient, auditPackage(row.project_id, row.id), {
    building: "Building the audit package…",
    ready: () => "Audit package ready",
    later: "The audit package is taking a while. It will be on the case's audit packages.",
    download: () => saveFrom(packageLink(row)),
  });
}

/**
 * A list's export built in the background (RL-1): "Exporting 12,340 cases…", then "Export ready ·
 * Overdue, 12,340 cases" with Download, never saved by itself, since a browser refuses a download
 * long after the press.
 */
export function watchExport(queryClient: QueryClient, exportId: string, building: string) {
  follow<ExportRow>(queryClient, exportRow(exportId), {
    building,
    ready: (row) => {
      const at = exportReadAt(row);
      return `Export ready · ${exportSaid(row)}${at ? ` · as it stood at ${formatTime(at)}` : ""}`;
    },
    later: "Your export is taking a while. You will be told in your Inbox when it is ready.",
    download: () => saveFrom(exportLink(exportId)),
  });
}
