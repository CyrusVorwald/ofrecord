import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
import { Pending } from "@/components/error-message";
import { ExportDownload } from "@/components/export-download";
import { PageHeader } from "@/components/shell/page-header";
import { ApiError } from "@/lib/api";
import { exportReadAt, exportSaid } from "@/lib/exports";
import { formatDate, formatDateTime } from "@/lib/format";
import { stillBuilding } from "@/lib/package-toast";
import { useHeld } from "@/lib/pending";
import { useSession } from "@/lib/session";
import { exportRow } from "@/lib/tables";

/**
 * One export its reader asked for (wave 7, RL-1), where a ready list export's email leads through
 * sign-in: its name, whether it is ready, and Download, never saved by itself, since its link is
 * asked for at the press. Anyone but its requester, or one who no longer reads its list, finds
 * nothing here, as the server answers them.
 */
export const Route = createFileRoute("/_app/exports/$exportId")({
  component: ExportPage,
});

function ExportPage() {
  const { exportId } = Route.useParams();
  const session = useSession();
  // Read again while it builds, so one opened early turns ready in place (second review N2).
  const { data: read, error } = useQuery({
    ...exportRow(exportId),
    refetchInterval: (query) =>
      stillBuilding(query.state.data?.status) && !query.state.error ? 5_000 : false,
  });
  // Gone, or someone else's: each said for what it is, never "No such export" of one that is
  // there but not the reader's (clarity critique, lists).
  const gone =
    error instanceof ApiError && (error.status === 404 || error.status === 403) ? error : null;
  const row = useHeld(read);
  // An auditor reads anyone's export here; only its requester downloads it (second review N8).
  const mine = row?.requested_by_actor_id === session.actor.id;
  return (
    <>
      <PageHeader crumbs={[{ label: "Export" }]} />
      <div className="flex max-w-2xl flex-col gap-4 px-6 py-6 text-sm">
        {gone ? (
          <NotHere
            title={gone.status === 403 ? "You cannot open this export" : "No such export"}
            description={gone.message}
          />
        ) : !row ? (
          <Pending error={error} what="export" lines={3} />
        ) : (
          <>
            <h1 className="text-lg font-medium">{exportSaid(row)}</h1>
            {row.filename && <p className="text-muted-foreground">{row.filename}</p>}
            {exportReadAt(row) && (
              <p>The list as it stood at {formatDateTime(exportReadAt(row) ?? "")}.</p>
            )}
            <p role="status">{standing(row, mine)}</p>
            {mine && (row.status === "ready" || row.status === "expired") && (
              <ExportDownload exportId={exportId} />
            )}
          </>
        )}
      </div>
    </>
  );
}

/** Where the export stands, in a sentence; an expired one's Download says it itself. */
function standing(
  row: {
    status: string;
    expires_at: string | null;
    failure_reason: string | null;
  },
  mine: boolean,
) {
  if (row.status === "ready" && row.expires_at)
    return mine
      ? `Ready to download until ${formatDate(row.expires_at)}.`
      : `Ready until ${formatDate(row.expires_at)}. Only the person who asked for it downloads it.`;
  if (row.status === "failed") return row.failure_reason;
  if (row.status === "expired") return null;
  return "Still being built. You are told in your Inbox when it is ready.";
}
