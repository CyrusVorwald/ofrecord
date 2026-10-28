import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { DialogClose } from "@ofrecord/ui/components/dialog";
import { type ReactElement, useId, useState } from "react";
import { TextField } from "@/components/fields";
import { DialogForm, FormDialog, type Submittable } from "@/components/form-dialog";
import { formatInstant } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";

type Failed = CaseDetail["delivery_failures"][string];

/** After a soft bounce, the instant the notice still waits for: the provider's retries just failed. */
const waitingUntil = (after: string | null): string | null =>
  after !== null && Date.parse(after) > Date.now() ? after : null;

/**
 * Send again, after a notice did not reach its person, as DocuSign corrects a recipient and resends
 * (docs/client-architecture.md, Case page): a dialog over the page with the address it goes to,
 * which a reader may correct first for someone invited for a party; a Member's comes from their
 * invitation. Reassign stays beside Cancel in it, so the other way out is one press away. An
 * address that bounces for good is not sent to unchanged (AWS's guidance on hard bounces), and after
 * a soft bounce the act waits out the hour the server names; either way it says why. The email
 * goes out only once the server has it (a command with an outside effect, never optimistic). Once
 * sent, it says so where the button was, and the acknowledgement stays for the person to tick once
 * it is sorted out.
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
  /** What sits beside Send again, Reassign, kept beside Cancel in its dialog. */
  beside?: ReactElement | false | null | "";
}) {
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
  const corrected =
    failed.address_correctable &&
    address.trim().toLowerCase() !== (failed.address ?? "").toLowerCase();
  return (
    <div className="flex flex-wrap items-start gap-2">
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title="Send again"
        size="sm"
        trigger={
          <Button variant="outline" size="sm" touch>
            Send again
          </Button>
        }
      >
        <SendAgainForm
          failed={failed}
          address={address}
          onAddress={setAddress}
          corrected={corrected}
          beside={beside}
          pending={send.isPending}
          error={send.error}
          form={{
            handleSubmit: () =>
              send.mutateAsync({
                project_id: projectId,
                case_id: caseId,
                delivery_failure_id: failed.delivery_failure_id,
                ...(corrected ? { email: address.trim() } : {}),
              }),
            reset: () => setAddress(failed.address ?? ""),
          }}
        />
      </FormDialog>
      {beside}
    </div>
  );
}

/** The dialog's form: the address, corrected where it may be, the sentence, and why the act waits. */
function SendAgainForm({
  failed,
  address,
  onAddress,
  corrected,
  beside,
  pending,
  error,
  form,
}: {
  failed: Failed;
  address: string;
  onAddress: (address: string) => void;
  corrected: boolean;
  beside?: ReactElement | false | null | "" | undefined;
  pending: boolean;
  error: Error | null;
  form: Submittable;
}) {
  const id = useId();
  const to = address.trim() || failed.address;
  // An address that bounces for good goes again only once corrected; a soft bounce after its wait.
  const waiting = failed.address_failing && !corrected;
  const later = corrected ? null : waitingUntil(failed.send_again_after);
  const reason = waiting ? `${id}-email-description` : later ? `${id}-later` : undefined;
  return (
    <DialogForm
      form={form}
      label="Send again"
      act="Send again"
      pending={pending}
      error={error}
      // Reassign closes this dialog as it opens its own.
      secondary={beside ? <DialogClose render={beside} /> : undefined}
      actProps={{ disabled: waiting || later !== null, "aria-describedby": reason }}
    >
      {failed.address_correctable && (
        <TextField
          id={`${id}-email`}
          label="Email"
          type="email"
          value={address}
          onChange={(event) => onAddress(event.target.value)}
          description={
            failed.address_failing
              ? "This address still bounces. Correct it to send again. It replaces their address."
              : "Correct it here if it was wrong. It replaces their address."
          }
          problem={undefined}
        />
      )}
      <p className="text-sm text-pretty">
        {`Send the notice again, with a new link${to ? `, to ${to}` : ""}.`}
      </p>
      {later && (
        <p id={`${id}-later`} className="text-sm text-pretty text-muted-foreground">
          It could not be delivered for now. You can send it again after {formatInstant(later)}.
        </p>
      )}
    </DialogForm>
  );
}
