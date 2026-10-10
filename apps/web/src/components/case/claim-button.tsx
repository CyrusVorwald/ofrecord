import type { CaseDetail } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { type ComponentProps, useId } from "react";
import { CommandButton, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { useOnline } from "@/lib/online";

/** The case page's Take or Release, which the palette puts focus on. */
const CLAIM = "claim";

export const focusClaim = () => focusShown(document.getElementById(CLAIM));

/** Take, or with `release` Release: one unconfirmed press, since it changes only who is asked. */
export function ClaimButton({
  projectId,
  caseId,
  requirementId,
  release = false,
  onDone,
  className,
  ...button
}: {
  projectId: string;
  caseId: string;
  requirementId: string;
  release?: boolean | undefined;
  onDone: (result: CaseDetail) => void;
} & Pick<ComponentProps<typeof CommandButton>, "id" | "tabIndex" | "size" | "className">) {
  const offline = `${useId()}-offline`;
  const online = useOnline();
  const command = useCommand("claim-assignment", { projectId, caseId });
  return (
    <div className="flex flex-col gap-1.5">
      <CommandButton
        {...button}
        variant="outline"
        pending={command.isPending}
        aria-describedby={online ? undefined : offline}
        onClick={async () => {
          const result = await command.send({
            requirement_id: requirementId,
            ...(release ? { release: true } : {}),
          });
          if (result) onDone(result);
        }}
        touch
        className={cn("w-fit", className)}
      >
        {release ? "Release" : "Take"}
      </CommandButton>
      <OfflineNote id={offline} />
      {command.error && <ErrorMessage error={command.error} />}
    </div>
  );
}

/** A requirement's Take, or Release of the reader's own claim, when the actions carry it (2). */
export function RequirementClaim({
  detail,
  requirementId,
  onDone,
}: { detail: CaseDetail } & Pick<ComponentProps<typeof ClaimButton>, "requirementId" | "onDone">) {
  const claim = detail.evaluation.actions.find(
    (a) => a.command === "claim-assignment" && a.requirementId === requirementId,
  );
  return claim ? (
    <ClaimButton
      id={CLAIM}
      projectId={detail.case.project_id}
      caseId={detail.case.id}
      requirementId={requirementId}
      release={claim.release}
      onDone={onDone}
    />
  ) : null;
}
