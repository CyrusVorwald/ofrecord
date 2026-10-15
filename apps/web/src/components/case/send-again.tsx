import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { type ReactNode, useId, useState } from "react";
import { TextField } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { formatInstant } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";

type Failed = CaseDetail["delivery_failures"][string];

/** After a soft bounce, the instant the notice still waits for: the provider's retries just failed. */
const waitingUntil = (after: string | null): string | null =>
  after !== null && Date.parse(after) > Date.now() ? after : null;

/**
 * Send again, after a notice did not reach its person, as DocuSign corrects a recipient and resends
 * (docs/client-architecture.md, Case page): confirmed in place with the address it goes to, which
 * a reader may correct first for someone invited for a party; a Member's comes from their
 * invitation. Reassign stays beside it while the confirmation is open, so the other way out is one
 * press away. An address that bounces for good is not sent to unchanged (AWS's guidance on hard
 * bounces), and after a soft bounce the act waits out the hour the server names; either way it
 * says why. Once sent, it says so where the button was, and the acknowledgement stays for the
 * person to tick once it is sorted out.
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
  const [open, setOpen] = useState(false);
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
        <Button variant="outline" size="sm" touch onClick={() => setOpen(true)}>
          Send again
        </Button>
        {beside}
      </div>
    );
  }
  return (
    <SendAgainOpen
      failed={failed}
      beside={beside}
      pending={send.isPending}
      error={send.error}
      onSend={(email) =>
        send.mutate({
          project_id: projectId,
          case_id: caseId,
          delivery_failure_id: failed.delivery_failure_id,
          ...(email ? { email } : {}),
        })
      }
      onCancel={() => setOpen(false)}
    />
  );
}

/** The open confirmation: the address, corrected where it may be, and why the act waits, if it does. */
function SendAgainOpen({
  failed,
  beside,
  pending,
  error,
  onSend,
  onCancel,
}: {
  failed: Failed;
  beside?: ReactNode;
  pending: boolean;
  error: Error | null;
  onSend: (correctedEmail: string | null) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [address, setAddress] = useState(failed.address ?? "");
  const corrected =
    failed.address_correctable &&
    address.trim().toLowerCase() !== (failed.address ?? "").toLowerCase();
  const to = address.trim() || failed.address;
  // An address that bounces for good goes again only once corrected; a soft bounce after its wait.
  const waiting = failed.address_failing && !corrected;
  const later = corrected ? null : waitingUntil(failed.send_again_after);
  const reason = waiting ? `${id}-email-description` : later ? `${id}-later` : undefined;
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
      {later && (
        <p id={`${id}-later`} className="text-sm text-pretty text-muted-foreground">
          It could not be delivered for now. You can send it again after {formatInstant(later)}.
        </p>
      )}
      <InlineConfirm
        text={`Send the notice again, with a new link${to ? `, to ${to}` : ""}.`}
        action="Send again"
        destructive={false}
        disabled={waiting || later !== null}
        describedBy={reason}
        alternative={beside}
        pending={pending}
        error={error}
        onConfirm={() => onSend(corrected ? address.trim() : null)}
        onCancel={() => {
          onCancel();
          setAddress(failed.address ?? "");
        }}
      />
    </div>
  );
}
