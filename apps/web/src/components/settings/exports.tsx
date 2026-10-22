import { Button } from "@ofrecord/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Check } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { ListGroup, ListRow } from "@/components/list-rows";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { exportCounts, exportStanding, exportTitle } from "@/lib/exports";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import { type ExportRow, exportList, useActorNames } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";
import {
  SECTION_ACTION_KEY,
  SettingsLayout,
  useAskedToOpen,
  useOfflineReason,
  useSectionAction,
} from "./settings-layout";

const rowId = (id: string) => `export-${id}`;
const invalidates = [keys.lists("exports")];

/**
 * The organization's exports (wave 7, SET-X6; DECISIONS.md, the organization export), as GitHub
 * lists an organization's exports: newest first, each what it holds, who asked and when, where it
 * stands, and its SHA-256, with Download for whoever asked while it is ready. Export the
 * organization, in the header, asks first in place: everything leaves OfRecord, and an export is
 * never undone. There is no delete beside it; retention and legal holds govern disposal.
 */
export function ExportsPage() {
  const session = useSession();
  const exports = useSuspenseQuery(exportList).data.items;
  const mayExport = mayRun(session, "export-organization");
  const [asking, setAsking] = useAskedToOpen(mayExport);
  useSectionAction("Exports", mayExport, () => setAsking(true));
  const button = useRef<HTMLButtonElement>(null);
  const { itemProps } = useListNavigation(
    exports.map((e) => e.id),
    (id) => document.getElementById(`${rowId(id)}-download`)?.click(),
    false,
    { primary: true },
  );
  return (
    <SettingsLayout
      section="Exports"
      actions={
        mayExport && (
          <Button
            ref={button}
            variant="outline"
            touch
            aria-expanded={asking}
            aria-keyshortcuts={SECTION_ACTION_KEY.aria}
            onClick={() => setAsking(true)}
          >
            Export organization
          </Button>
        )
      }
    >
      <p className="text-sm text-muted-foreground">
        Everything your organization holds, or its audit log, as a ZIP you download for 7 days. Each
        export and each download is recorded.
      </p>
      {asking && (
        <ExportOrganization
          onDone={() => {
            setAsking(false);
            button.current?.focus();
          }}
        />
      )}
      {exports.length === 0 ? (
        <p className="text-sm text-muted-foreground">No exports yet.</p>
      ) : (
        <ListGroup name="Exports" layout="plain">
          {exports.map((e) => (
            <ExportItem
              key={e.id}
              row={e}
              mine={e.requested_by_actor_id === session.actor.id}
              item={itemProps(e.id)}
            />
          ))}
        </ListGroup>
      )}
    </SettingsLayout>
  );
}

/** One export: what, who and when, where it stands, what it left out, and Download for its requester. */
function ExportItem({
  row,
  mine,
  item,
}: {
  row: ExportRow;
  mine: boolean;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const nameOf = useActorNames();
  const offline = useOfflineReason();
  const download = useWrite("download-export", { invalidates: [] });
  const done = row.status === "ready" || row.status === "expired";
  const counts = exportCounts(row);
  return (
    <li className="flex flex-col">
      <ListRow layout="plain" id={rowId(row.id)} {...item} className="flex-col items-start gap-1">
        <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
          <span
            className={`min-w-0 flex-1 font-medium ${done && row.status === "expired" ? "text-muted-foreground" : ""}`}
          >
            {exportTitle(row, nameOf)}
          </span>
          {mine && row.status === "ready" && (
            <CommandButton
              id={`${rowId(row.id)}-download`}
              variant="ghost"
              size="xs"
              touch
              pending={download.isPending}
              aria-describedby={offline}
              onClick={() =>
                download
                  .mutateAsync({ export_id: row.id })
                  .then(({ download_url }) => {
                    window.location.assign(download_url);
                    say("Downloading the export");
                  })
                  .catch(() => {})
              }
            >
              <DownloadIcon aria-hidden />
              Download
            </CommandButton>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {`Asked for by ${nameOf(row.requested_by_actor_id) ?? "someone"} on ${formatDate(row.created_at)}. `}
          <span className={row.status === "failed" ? "text-destructive" : ""}>
            {exportStanding(row)}
          </span>
        </p>
        {done && (
          <p className="text-xs text-muted-foreground">
            {counts && `${counts}. `}
            <span className="font-mono break-all" title={row.sha256 ?? undefined}>
              SHA-256 {row.sha256?.slice(0, 12)}
            </span>
          </p>
        )}
        {row.left_out.length > 0 && (
          <ul className="list-disc pl-4 text-xs text-muted-foreground">
            {row.left_out.map((l) => (
              <li key={l.what}>
                {l.what} left out. {l.why}
              </li>
            ))}
          </ul>
        )}
        {download.error && <ErrorMessage error={download.error} />}
      </ListRow>
    </li>
  );
}

/**
 * Export the organization, asked once in place, with whether the files cited as evidence go in;
 * the server records it before reading anything and refuses a second while one is built.
 */
function ExportOrganization({ onDone }: { onDone: () => void }) {
  const id = useId();
  const offline = useOfflineReason();
  const [files, setFiles] = useState(true);
  const write = useWrite("export-organization", { invalidates });
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-4">
      <Check
        id={`${id}-files`}
        label="Include the files cited as evidence"
        checked={files}
        onChange={setFiles}
        description="Up to 256 MB in each audit package; the rest are listed."
      />
      <InlineConfirm
        text="Export everything the organization holds? Every project you read whole goes in as audit packages, with the members, roles, definitions, records, and audit log. It is built in the background, you are emailed a link, and the export is recorded."
        action="Export"
        destructive={false}
        pending={write.isPending}
        error={write.error}
        describedBy={offline}
        disabled={offline !== undefined}
        onCancel={onDone}
        onConfirm={() =>
          write
            .mutateAsync({ include_file_content: files })
            .then(() => {
              say("Exporting the organization. You are emailed when it is ready.");
              onDone();
            })
            .catch(() => {})
        }
      />
    </div>
  );
}
