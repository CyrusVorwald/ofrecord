import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { type ReactElement, useEffect, useId, useRef, useState } from "react";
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
 * invitation. Reassign stays beside Cancel in it, so the other way out is one press away; it closes
 * the dialog before it opens Reassign. An
 * address that bounces for good is not sent to unchanged (AWS's guidance on hard bounces), and after
 * a soft bounce the act waits out the hour the server names; either way it says why. The email
 * goes out only once the server has it (a command with an outside effect, never optimistic). Once
 * sent, the dialog closes and says so where the button was, with focus there, and the
 * acknowledgement stays for the person to tick once it is sorted out.
 */
export function SendAgain({
  failed,
  projectId,
  caseId,
  onReassign,
}: {
  failed: Failed;
  projectId: string;
  caseId: string;
  /** Opens Reassign on the requirement whose notice failed, beside Send again and in its dialog. */
  onReassign?: (() => void) | undefined;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState(failed.address ?? "");
  const send = useWrite("send-notice-again", { invalidates: [keys.case(caseId)] });
  // Reassign from inside the dialog waits for the dialog's own history entry to go before it
  // navigates (`useBackCloses`: a layer is never closed and navigated away from in one tick).
  const afterClose = useRef<(() => void) | null>(null);
  useEffect(() => {
    const run = afterClose.current;
    if (open || !run) return;
    afterClose.current = null;
    let ran = false;
    const go = () => {
      if (ran) return;
      ran = true;
      window.removeEventListener("popstate", go);
      run();
    };
    window.addEventListener("popstate", go);
    // A dialog that pushed no entry (a phone's sheet is the same dialog) leaves nothing to pop.
    const timer = window.setTimeout(go, 300);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("popstate", go);
    };
  }, [open]);
  const corrected =
    failed.address_correctable &&
    address.trim().toLowerCase() !== (failed.address ?? "").toLowerCase();
  const sent = send.data;
  const reassign = (inDialog: boolean) =>
    onReassign && (
      <Button
        type="button"
        variant="outline"
        size="sm"
        touch
        onClick={() => {
          if (!inDialog) return onReassign();
          afterClose.current = onReassign;
          setOpen(false);
        }}
      >
        Reassign
      </Button>
    );
  return (
    <div className={sent ? "flex flex-col items-start gap-3" : "flex flex-wrap items-start gap-2"}>
      {sent && (
        // Where the button was, and where focus lands once the dialog has closed (KB-4).
        <p
          id={`${id}-sent`}
          role="status"
          tabIndex={-1}
          className="text-pretty text-muted-foreground outline-none"
        >
          Sent again to {sent.address}, with a new link.
        </p>
      )}
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title="Send again"
        size="sm"
        trigger={
          !sent && (
            <Button variant="outline" size="sm" touch>
              Send again
            </Button>
          )
        }
        finalFocus={() => (sent ? document.getElementById(`${id}-sent`) : null)}
      >
        <SendAgainForm
          failed={failed}
          address={address}
          onAddress={setAddress}
          corrected={corrected}
          beside={reassign(true)}
          pending={send.isPending}
          error={send.error}
          form={{
            handleSubmit: () =>
              send
                .mutateAsync({
                  project_id: projectId,
                  case_id: caseId,
                  delivery_failure_id: failed.delivery_failure_id,
                  ...(corrected ? { email: address.trim() } : {}),
                })
                .then(() => setOpen(false)),
            reset: () => setAddress(failed.address ?? ""),
          }}
        />
      </FormDialog>
      {reassign(false)}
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
      secondary={beside || undefined}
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
