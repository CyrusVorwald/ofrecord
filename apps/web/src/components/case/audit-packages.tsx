import type { CaseDetail } from "@ofrecord/schemas";
import { Badge } from "@ofrecord/ui/components/badge";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton, OfflineNote } from "@/components/command-button";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { apiFetch, type Output } from "@/lib/api";
import { type LinkRead, useDownload } from "@/lib/files";
import { focusShown } from "@/lib/focus";
import { formatInstant } from "@/lib/format";
import { useOnline } from "@/lib/online";
import { mayRun, useSession } from "@/lib/session";
import { packageList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { DownloadButton } from "./download-button";

type AuditPackageRow = Output<"list-audit-packages">["items"][number];

const HEADING = "audit-package";
const GENERATE = "generate-audit-package";

/** Focus was asked for before the section showed, as it shows only once the history has read. */
let focusPending = false;

/** Puts focus on Generate when it is shown, else on the section's heading, else once it shows. */
export const focusAuditPackage = () => {
  const target = document.getElementById(GENERATE) ?? document.getElementById(HEADING);
  focusPending = !target;
  focusShown(target);
};

/**
 * The case's audit packages as a list of runs (docs/client-architecture.md, The audit package):
 * each queued, ready with its download and hash, or failed with the server's reason, and changed in
 * place by the stream's events. The latest shows; the earlier ones fold away.
 */
export function AuditPackages({ detail }: { detail: CaseDetail }) {
  const { project_id: projectId, id: caseId } = detail.case;
  const may = mayRun(useSession(), "generate-audit-package", projectId);
  const online = useOnline();
  const offline = useId();
  const list = packageList(projectId, caseId);
  const { data, error } = useQuery(list);
  const generate = useWrite("generate-audit-package", { invalidates: [list.queryKey] });
  const [latest, ...earlier] = data?.items ?? [];
  useEffect(() => {
    if (!focusPending) return;
    focusPending = false;
    focusAuditPackage();
  }, []);
  // The package this reader last asked for here, whose changes the status region announces.
  const asked = data?.items.find((row) => row.id === generate.data?.id);
  if (!may && data && !latest) return null;

  return (
    <section aria-labelledby={HEADING} className="flex flex-col gap-3 border-t pt-6">
      <h3
        id={HEADING}
        tabIndex={-1}
        className="text-xs font-medium text-muted-foreground outline-none"
      >
        Audit package
      </h3>
      <p className="text-sm text-pretty">
        A sealed PDF of the case for an auditor, with JSON and CSV files and the files cited as
        evidence. Each package shows the case as of when it was generated.
      </p>
      {may && (
        <div className="flex flex-col gap-2">
          <CommandButton
            id={GENERATE}
            variant="outline"
            pending={generate.isPending}
            aria-describedby={online ? undefined : offline}
            onClick={() => generate.mutate({ project_id: projectId, case_id: caseId })}
            touch
            className="w-fit"
          >
            Generate audit package
          </CommandButton>
          <OfflineNote id={offline}>
            You are offline. Generating a package needs a connection.
          </OfflineNote>
          {generate.error && <ErrorMessage error={generate.error} />}
        </div>
      )}
      {!data ? (
        error ? (
          <ErrorMessage error={error} />
        ) : (
          <p className="text-sm text-muted-foreground">Loading</p>
        )
      ) : latest ? (
        <ol>
          <PackageRow row={latest} />
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">
          No audit package has been generated for this case.
        </p>
      )}
      {earlier.length > 0 && (
        <Collapsible className="flex flex-col gap-1">
          <DisclosureTrigger>
            {earlier.length} earlier {earlier.length === 1 ? "package" : "packages"}
          </DisclosureTrigger>
          <CollapsibleContent>
            <ol className="flex flex-col divide-y">
              {earlier.map((row) => (
                <PackageRow key={row.id} row={row} />
              ))}
            </ol>
          </CollapsibleContent>
        </Collapsible>
      )}
      {data?.next_cursor && (
        <p className="text-sm text-muted-foreground">Showing the latest 200 packages.</p>
      )}
      <p role="status" className="sr-only">
        {asked && announcement(asked)}
      </p>
    </section>
  );
}

export const announcement = (row: AuditPackageRow) =>
  row.status === "queued"
    ? "Generating the audit package."
    : row.status === "ready"
      ? "The audit package is ready to download."
      : row.failure_reason;

/** A ready package's signed link, read at each press. */
const packageLink =
  (row: AuditPackageRow): LinkRead =>
  (signal) =>
    apiFetch(
      "get-audit-package",
      { project_id: row.project_id, audit_package_id: row.id },
      signal ? { signal } : {},
    );

/** One package: generating, ready with its download and hash, or failed with the server's reason. */
export function PackageRow({
  row,
  queuedNote = "You can leave this page. The package will be here when it is ready.",
}: {
  row: AuditPackageRow;
  queuedNote?: string;
}) {
  const download = useDownload();
  const asOf = formatInstant(row.as_of);
  return (
    <li className="flex flex-col gap-1.5 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1">
          As of <time dateTime={row.as_of}>{asOf}</time>
          <span className="block text-xs text-muted-foreground">
            Started by <ActorName id={row.generated_by_actor_id} />
          </span>
        </p>
        {row.status === "queued" && (
          <span className="flex items-center gap-2 text-muted-foreground">
            <Spinner aria-hidden />
            Generating
          </span>
        )}
        {row.status === "failed" && <Badge variant="destructive">Failed</Badge>}
        {row.status === "ready" && (
          <DownloadButton
            download={download}
            read={packageLink(row)}
            label={`Download the package as of ${asOf}`}
            text
          />
        )}
      </div>
      {row.status === "queued" && <p className="text-xs text-muted-foreground">{queuedNote}</p>}
      {row.status === "failed" && <p className="text-pretty">{row.failure_reason}</p>}
      {row.package_hash && (
        <dl className="flex flex-col text-xs text-muted-foreground sm:flex-row sm:gap-3">
          <dt className="shrink-0">Package hash</dt>
          <dd className="min-w-0 truncate font-mono select-all">{row.package_hash}</dd>
        </dl>
      )}
      {download.error && <ErrorMessage error={download.error} />}
    </li>
  );
}
