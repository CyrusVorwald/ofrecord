import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { announcement, PackageRow } from "@/components/case/audit-packages";
import { CommandButton, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import type { Input } from "@/lib/api";
import { useOnline } from "@/lib/online";
import { mayRun, useSession } from "@/lib/session";
import { auditPackage } from "@/lib/tables";
import { useWrite } from "@/lib/writes";

type Filter = NonNullable<Input<"generate-cases-audit-package">["filter"]>;

/**
 * "Audit package for these cases" (docs/client-architecture.md): asks for one package of the cases
 * a filter names, then shows it where it was asked for, generating, ready to download, or failed,
 * as the stream's events change it. Shown to a reader who may generate one.
 */
export function CasesAuditPackage({ projectId, filter }: { projectId: string; filter: Filter }) {
  const may = mayRun(useSession(), "generate-cases-audit-package", projectId);
  const online = useOnline();
  const offline = useId();
  const generate = useWrite("generate-cases-audit-package", { invalidates: [] });
  const askedId = generate.data?.id;
  const { data: row } = useQuery({
    ...auditPackage(projectId, askedId ?? ""),
    enabled: askedId !== undefined,
  });
  if (!may) return null;
  return (
    <div className="flex flex-col gap-2">
      <CommandButton
        variant="outline"
        touch
        pending={generate.isPending}
        aria-describedby={online ? undefined : offline}
        onClick={() => generate.mutate({ project_id: projectId, filter })}
        className="w-fit"
      >
        Audit package for these cases
      </CommandButton>
      <OfflineNote id={offline}>
        You are offline. Generating a package needs a connection.
      </OfflineNote>
      {generate.error && <ErrorMessage error={generate.error} />}
      {row && (
        <ol>
          <PackageRow row={row} queuedNote="Stay on this page to download it when it is ready." />
        </ol>
      )}
      <p role="status" className="sr-only">
        {row && announcement(row)}
      </p>
    </div>
  );
}
