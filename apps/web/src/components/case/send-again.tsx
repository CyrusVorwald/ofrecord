import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { type ReactNode, useId, useState } from "react";
import { TextField } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";

type Failed = CaseDetail["delivery_failures"][string];

/**
 * Send again, after a notice did not reach its person, as DocuSign corrects a recipient and resends
 * (docs/client-architecture.md, Case page): confirmed in place with the address it goes to, which
 * a reader may correct first for someone invited for a party; a Member's comes from their
 * invitation. Reassign stays beside it while the confirmation is open, so the other way out is one
 * press away. An address that still bounces is not sent to unchanged (AWS's guidance on hard
 * bounces): the act waits for a corrected one and says so. Once sent, it says so where the button
 * was, and the acknowledgement stays for the person to tick once it is sorted out.
 */
export function SendAgain({
  failed,
  projectId,
  caseId,
  beside,
}: {
  failed: Failed;
  projectId: string;
  caseId: string;
  /** What sits beside Send again, Reassign, kept beside Cancel while the confirmation is open. */
  beside?: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState(failed.address ?? "");
  const send = useWrite("send-notice-again", { invalidates: [keys.case(caseId)] });
  if (send.data) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p role="status" className="text-pretty text-muted-foreground">
          Sent again to {send.data.address}, with a new link.
        </p>
        {beside}
      </div>
    );
  }
  if (!open) {
    return (
      <div className="flex flex-wrap items-start gap-2">
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          Send again
        </Button>
        {beside}
      </div>
    );
  }
  const corrected =
    failed.address_correctable &&
    address.trim().toLowerCase() !== (failed.address ?? "").toLowerCase();
  const to = address.trim() || failed.address;
  // An address that still bounces goes again only once corrected.
  const waiting = failed.address_failing && !corrected;
  return (
    <div className="flex w-full max-w-md flex-col gap-3">
      {failed.address_correctable && (
        <TextField
          id={`${id}-email`}
          label="Email"
          type="email"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          description={
            failed.address_failing
              ? "This address still bounces. Correct it to send again. It replaces their address."
              : "Correct it here if it was wrong. It replaces their address."
          }
          problem={undefined}
        />
      )}
      <InlineConfirm
        text={`Send the notice again, with a new link${to ? `, to ${to}` : ""}.`}
        action="Send again"
        destructive={false}
        disabled={waiting}
        describedBy={waiting ? `${id}-email-description` : undefined}
        alternative={beside}
        pending={send.isPending}
        error={send.error}
        onConfirm={() =>
          send.mutate({
            project_id: projectId,
            case_id: caseId,
            delivery_failure_id: failed.delivery_failure_id,
            ...(corrected ? { email: address.trim() } : {}),
          })
        }
        onCancel={() => {
          setOpen(false);
          setAddress(failed.address ?? "");
        }}
      />
    </div>
  );
}
