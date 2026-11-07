import type { CaseDetail } from "@ofrecord/schemas";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { ApiError } from "@/lib/api";
import { awaitsConfirmation, casePreviewOptions } from "@/lib/case";
import { useCommand } from "@/lib/command";
import { useOnline } from "@/lib/online";

/**
 * Affirming one decision against what changed: one press, its confirmation shown before it; for a
 * delegator under a delegation in force (2), "Reconfirm for Sam Lee".
 */
export function ReconfirmButton({
  detail,
  decisionId,
  onBehalfOf,
  onDone,
}: {
  detail: CaseDetail;
  decisionId: string;
  onBehalfOf?: string | undefined;
  onDone: (result: CaseDetail) => void;
}) {
  const id = useId();
  const online = useOnline();
  const { case: row } = detail;
  const command = useCommand("reconfirm", {
    projectId: row.project_id,
    caseId: row.id,
    version: row.version,
  });
  const body = { decision_id: decisionId, ...(onBehalfOf ? { on_behalf_of: onBehalfOf } : {}) };
  const preview = useQuery({
    ...casePreviewOptions("reconfirm", {
      project_id: row.project_id,
      case_id: row.id,
      ...body,
    }),
    enabled: online,
  });
  return (
    <div className="flex flex-col gap-1.5">
      <CommandButton
        variant="outline"
        write={command}
        showError={false}
        aria-describedby={`${id}-confirm${online ? "" : ` ${id}-offline`}`}
        onClick={async () => {
          // Sent only while its confirmation shows; a press before asks for it.
          if (awaitsConfirmation(preview)) return;
          const result = await command.send(body);
          if (result) onDone(result);
        }}
        touch
        className="w-fit"
      >
        {onBehalfOf ? (
          <>
            Reconfirm for <ActorName id={onBehalfOf} />
          </>
        ) : (
          "Reconfirm"
        )}
      </CommandButton>
      <p id={`${id}-confirm`} className="text-sm text-muted-foreground empty:hidden">
        {preview.data?.confirmation ??
          (preview.error instanceof ApiError ? preview.error.message : "")}
      </p>
      <OfflineNote id={`${id}-offline`} />
      {command.error && <ErrorMessage error={command.error} />}
    </div>
  );
}
