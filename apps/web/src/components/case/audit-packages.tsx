import type { CaseDetail } from "@ofrecord/schemas";
import { Badge } from "@ofrecord/ui/components/badge";
import { Button } from "@ofrecord/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ofrecord/ui/components/collapsible";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRightIcon } from "lucide-react";
import { useId } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { apiFetch, type Output, retryTransient } from "@/lib/api";
import { type LinkRead, useDownload } from "@/lib/files";
import { focusShown } from "@/lib/focus";
import { formatInstant } from "@/lib/format";
import { uuidv7 } from "@/lib/ids";
import { useOnline } from "@/lib/online";
import { mayRun, useSession } from "@/lib/session";
import { packageList } from "@/lib/tables";

type AuditPackageRow = Output<"list-audit-packages">["items"][number];

const HEADING = "audit-package";
const GENERATE = "generate-audit-package";

/** Puts focus on Generate when it is shown, else on the section's heading. */
export const focusAuditPackage = () =>
  focusShown(document.getElementById(GENERATE) ?? document.getElementById(HEADING));

/**
 * The case's audit packages as a list of runs (docs/client-architecture.md, The audit package):
 * each queued, ready with its download and hash, or failed with the server's reason, and changed in
 * place by the stream's events. The latest shows; the earlier ones fold away.
 */
export function AuditPackages({ detail }: { detail: CaseDetail }) {
  const { project_id: projectId, id: caseId } = detail.case;
  const may = mayRun(useSession(), projectId, "generate-audit-package");
  const online = useOnline();
  const offline = useId();
  const queryClient = useQueryClient();
  const list = packageList(projectId, caseId);
  const { data, error } = useQuery(list);
  const generate = useMutation({
    // A key per press, reused by the one retry after a failure the server stored no answer for.
    mutationFn: (key: string) =>
      apiFetch(
        "generate-audit-package",
        { project_id: projectId, case_id: caseId },
        { idempotencyKey: key },
      ),
    retry: retryTransient,
    onSettled: () => queryClient.invalidateQueries({ queryKey: list.queryKey }),
  });
  const [latest, ...earlier] = data?.items ?? [];
  // The package this reader last asked for here, whose changes the status region announces.
  const asked = data?.items.find((row) => row.id === generate.data?.id);
  if (!may && data && !latest) return null;

  return (
    <section aria-labelledby={HEADING} className="flex flex-col gap-3 border-b pb-6">
      <h3
        id={HEADING}
        tabIndex={-1}
        className="text-xs font-medium text-muted-foreground outline-none"
      >
        Audit package
      </h3>
      <p className="text-sm text-pretty">
        A PDF of the case for an auditor, with JSON and CSV files. Each package shows the case as of
        when it was generated.
      </p>
      {may && (
        <div className="flex flex-col gap-2">
          <CommandButton
            id={GENERATE}
            variant="outline"
            pending={generate.isPending}
            aria-describedby={online ? undefined : offline}
            onClick={() => generate.mutate(uuidv7())}
            className="w-fit max-md:h-11 max-md:px-4 max-md:text-base"
          >
            Generate audit package
          </CommandButton>
          {!online && (
            <p id={offline} className="text-sm text-muted-foreground">
              You are offline. Generating a package needs a connection.
            </p>
          )}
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
          <CollapsibleTrigger className="group flex w-fit items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 max-md:min-h-11">
            {earlier.length} earlier {earlier.length === 1 ? "package" : "packages"}
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 transition-transform group-data-panel-open:rotate-90"
            />
          </CollapsibleTrigger>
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

const announcement = (row: AuditPackageRow) =>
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

function PackageRow({ row }: { row: AuditPackageRow }) {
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
          <Button
            variant="outline"
            size="sm"
            disabled={download.isPending}
            focusableWhenDisabled
            aria-busy={download.isPending || undefined}
            aria-label={`Download the package as of ${asOf}`}
            onClick={() => download.mutate(packageLink(row))}
            className="max-md:h-11"
          >
            {download.isPending && <Spinner aria-hidden />}
            Download
          </Button>
        )}
      </div>
      {row.status === "queued" && (
        <p className="text-xs text-muted-foreground">
          You can leave this page. The package will be here when it is ready.
        </p>
      )}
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
