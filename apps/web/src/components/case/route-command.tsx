import type { CaseRow } from "@ofrecord/schemas";
import { operations } from "@ofrecord/schemas/operations";
import { Alert, AlertDescription, AlertTitle } from "@ofrecord/ui/components/alert";
import { Button } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, TextareaField } from "@/components/fields";
import { ApiError, type Input } from "@/lib/api";
import { awaitsConfirmation, casePreviewOptions, closeAct } from "@/lib/case";
import { type Body, type Result, useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { useOnline } from "@/lib/online";

/** The commands that change a case's route, each sent from this form. */
export type RouteCommand =
  | "waive-requirement"
  | "override-veto"
  | "reopen-requirement"
  | "remove-requirement"
  | "reassign"
  | "add-requirement"
  | "close-case"
  | "reopen-case"
  | "migrate-case";

/**
 * A route command with its preview. A command that takes a reason asks for its confirmation when
 * `intent` is called, with the body as it is then, and only once the reason is written; one that
 * takes none asks at once and again whenever its body changes. The confirmation shows while it
 * is for the body the button would send. Once applied, `onDone` hears the answer: the case as it
 * now stands and what changed.
 */
export function useRouteCommand<N extends RouteCommand>(
  name: N,
  row: CaseRow,
  body: Body<N>,
  onDone: (result: Result) => void,
) {
  const online = useOnline();
  const sending = useCommand(name, { projectId: row.project_id, caseId: row.id });
  const reason = "reason" in body ? String(body.reason) : null;
  const [asked, setAsked] = useState<Body<N> | null>(null);
  const previewed = reason === null ? body : asked;
  const current = previewed !== null && JSON.stringify(previewed) === JSON.stringify(body);
  const preview = useQuery({
    ...casePreviewOptions(name, {
      ...(previewed ?? body),
      project_id: row.project_id,
      case_id: row.id,
    } as unknown as Input<N> & { case_id: string }),
    // Not while it sends or once applied, when the case's previews are dropped.
    enabled: previewed !== null && online && !sending.isPending && !sending.isSuccess,
  });
  const refused =
    preview.error instanceof ApiError && preview.error.refusal ? preview.error.message : undefined;
  const confirmation = !current ? "" : (refused ?? preview.data?.confirmation ?? "");
  const unattended = current && !refused ? (preview.data?.difference.unattended ?? []) : [];
  // Asks for the dry run of the body as it is, once; true until it answers.
  const ask = () => awaitsConfirmation(current ? preview : undefined, () => setAsked(body));
  const error = sending.error;
  return {
    name,
    confirmation,
    unattended,
    intent: () => void (reason?.trim() && ask()),
    send: async () => {
      // A judgement (tier 4) is sent only once its dry run answered, a reason missing included.
      if (operations[name].tier === 4 && ask()) return;
      const versioned = ["waive-requirement", "override-veto", "reopen-requirement"].includes(name);
      const result = await sending.send(
        body,
        versioned ? { expectedVersion: row.version } : undefined,
      );
      if (result) onDone(result);
    },
    pending: sending.isPending,
    error,
    reset: sending.reset,
    // From the dry run or the command, it stands until the reason is edited.
    missingReason: reasonProblem(error ?? (current ? preview.error : null)),
  };
}

/** The problem at the reason a dry run or a command met: the refusal of none, or the field's. */
function reasonProblem(failed: unknown) {
  const refusal = failed instanceof ApiError ? failed.refusal : undefined;
  return refusal?.code === "reason-required" ? refusal.message : problemAt(failed, "reason");
}
type RouteCommandState = ReturnType<typeof useRouteCommand<RouteCommand>>;
const destructive: RouteCommand[] = ["remove-requirement", "close-case"];

/**
 * One route command, in place: its fields, the reason, the act with the server's confirmation
 * under it, and Cancel, as Escape does. A conflict says what changed and keeps what was typed;
 * any other failure shows under the act.
 */
export function RouteCommandForm({
  label,
  fields,
  reason,
  command,
  disabled,
  returnTo,
  onCancel: cancel,
}: {
  label: string;
  fields?: ReactNode;
  reason?: { value: string; onChange: (value: string) => void; problem: string | undefined };
  command: RouteCommandState;
  disabled?: boolean;
  /** The id of the control that opens the form. */
  returnTo: string;
  /** Closes the form; by default it leaves the address's form. */
  onCancel?: (() => void) | undefined;
}) {
  const id = useId();
  const navigate = useNavigate();
  const onCancel = cancel ?? (() => void closeAct(navigate));
  // However the form closes, by Cancel, Escape, Back, or an answer, focus it leaves on the page's
  // body returns to the control that opens it; an answer then moves it on.
  useEffect(
    () => () => {
      if (document.activeElement === document.body) focusShown(document.getElementById(returnTo));
    },
    [returnTo],
  );
  const online = useOnline();
  const { confirmation, unattended, error } = command;
  const conflict = error instanceof ApiError && error.code === "conflict" ? error : undefined;
  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (event.key !== "Escape" || target.getAttribute("aria-expanded") === "true") return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  };
  return (
    <div data-act-form className="rounded-lg border p-4">
      <fieldset onKeyDown={onKeyDown} className="flex min-w-0 flex-col gap-4">
        <legend className="mb-4 text-sm font-medium">{label}</legend>
        {fields}
        {reason && (
          <TextareaField
            id={`${id}-reason`}
            label="Reason"
            problem={reason.problem}
            value={reason.value}
            onChange={(event) => {
              reason.onChange(event.target.value);
              if (reason.problem) command.reset();
            }}
            rows={3}
            aria-required
            alert
          />
        )}
        <div className="flex flex-wrap gap-2 max-md:flex-col">
          <CommandButton
            variant={destructive.includes(command.name) ? "destructive" : "default"}
            pending={command.pending}
            disabled={disabled}
            aria-describedby={`${id}-confirm${online ? "" : ` ${id}-offline`}`}
            onClick={() => void command.send()}
            onFocus={command.intent}
            onPointerEnter={command.intent}
            touch
          >
            {label}
          </CommandButton>
          <div
            id={`${id}-confirm`}
            className="flex min-h-5 w-full flex-col gap-2 text-sm text-pretty text-muted-foreground md:order-last"
          >
            {confirmation}
            <Unattended sentences={unattended} />
          </div>
          {!online && (
            <p id={`${id}-offline`} className="w-full text-sm text-muted-foreground md:order-last">
              {OFFLINE_REASON}
            </p>
          )}
          <Button variant="ghost" onClick={onCancel} touch>
            Cancel
          </Button>
        </div>
        <p role="status" className="sr-only">
          {command.pending ? "Sending" : ""}
        </p>
        {conflict ? (
          <Alert role="status">
            <AlertTitle>{conflict.message}</AlertTitle>
            <AlertDescription>
              {conflict.changes?.map((sentence) => (
                <p key={sentence}>{sentence}</p>
              ))}
            </AlertDescription>
          </Alert>
        ) : (
          error &&
          !reason?.problem &&
          error.message !== confirmation && <ErrorMessage error={error} />
        )}
      </fieldset>
    </div>
  );
}

/** What a command introduces that no one is able to act on, in the server's words, set apart. */
export function Unattended({ sentences = [] }: { sentences?: string[] | undefined }) {
  return sentences.length ? (
    <Alert role="note">
      <AlertTitle>
        {sentences.map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
      </AlertTitle>
    </Alert>
  ) : null;
}
