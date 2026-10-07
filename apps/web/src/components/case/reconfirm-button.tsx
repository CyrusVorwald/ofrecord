import type { CaseDetail } from "@ofrecord/schemas";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { ApiError } from "@/lib/api";
import { awaitsConfirmation, casePreviewOptions } from "@/lib/case";
import { useCommand } from "@/lib/command";
import { useOnline } from "@/lib/online";

/** Affirming one decision against what changed: one press, its confirmation shown before it. */
export function ReconfirmButton({
  detail,
  decisionId,
  onDone,
}: {
  detail: CaseDetail;
  decisionId: string;
  onDone: (result: CaseDetail) => void;
}) {
  const id = useId();
  const online = useOnline();
  const { case: row } = detail;
  const command = useCommand("reconfirm", { projectId: row.project_id, caseId: row.id });
  const preview = useQuery({
    ...casePreviewOptions("reconfirm", {
      project_id: row.project_id,
      case_id: row.id,
      decision_id: decisionId,
    }),
    enabled: online,
  });
  return (
    <div className="flex flex-col gap-1.5">
      <CommandButton
        variant="outline"
        pending={command.isPending}
        aria-describedby={`${id}-confirm${online ? "" : ` ${id}-offline`}`}
        onClick={async () => {
          // Sent only while its confirmation shows; a press before asks for it.
          if (awaitsConfirmation(preview)) return;
          const result = await command.send(
            { decision_id: decisionId },
            { expectedVersion: row.version },
          );
          if (result) onDone(result);
        }}
        touch
        className="w-fit"
      >
        Reconfirm
      </CommandButton>
      <p id={`${id}-confirm`} className="text-sm text-muted-foreground empty:hidden">
        {preview.data?.confirmation ??
          (preview.error instanceof ApiError ? preview.error.message : "")}
      </p>
      {!online && (
        <p id={`${id}-offline`} className="text-sm text-muted-foreground">
          {OFFLINE_REASON}
        </p>
      )}
      {command.error && <ErrorMessage error={command.error} />}
    </div>
  );
}
