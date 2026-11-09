import type { CaseRow } from "@ofrecord/schemas";
import { operations } from "@ofrecord/schemas/operations";
import { Alert, AlertDescription, AlertTitle } from "@ofrecord/ui/components/alert";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { problemAt, TextareaField } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { onScreen } from "@/lib/actions";
import { ApiError, type Input } from "@/lib/api";
import { type Act, awaitsConfirmation, casePreviewOptions, closeAct, openAct } from "@/lib/case";
import { type Body, type Result, useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import type { FinalFocus } from "@/lib/layer-focus";
import { useOnline } from "@/lib/online";
import { sameValue } from "@/lib/same-value";
import { useUnsentText } from "@/lib/unsent";
import { useHeldAct } from "./case-actions";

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
  // Every route command is given the case's version as this row shows it; only a versioned one
  // sends it.
  const sending = useCommand<RouteCommand>(name, {
    projectId: row.project_id,
    caseId: row.id,
    version: row.version,
  });
  const reason = "reason" in body ? String(body.reason) : null;
  const [asked, setAsked] = useState<Body<N> | null>(null);
  const previewed = reason === null ? body : asked;
  const current = previewed !== null && sameValue(asRead(previewed), asRead(body));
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
  const noOneAble = current && !refused ? (preview.data?.difference.noOneAble ?? []) : [];
  // Asks for the dry run of the body as it is, once; true until it answers.
  const ask = () => awaitsConfirmation(current ? preview : undefined, () => setAsked(body));
  const error = sending.error;
  // The dry run's refusal the reason was edited past, which shows no more; the next press asks again.
  const [editedPast, setEditedPast] = useState<unknown>(null);
  const { answer, answered } = answerTo(error, current ? preview : undefined, editedPast);
  return {
    name,
    confirmation,
    noOneAble,
    intent: () => void (reason?.trim() && ask()),
    send: async () => {
      // A judgement (tier 4) is sent only once its dry run answered, a reason missing included.
      if (operations[name].tier === 4 && ask()) return;
      const result = await sending.send(body);
      if (result) onDone(result);
    },
    pending: sending.isPending,
    error,
    /** Clears what was refused, as the reason is edited. */
    reset: () => {
      setEditedPast(preview.error);
      sending.reset();
    },
    answered,
    // From the dry run or the command, it stands until the reason is edited.
    missingReason: reasonProblem(answer),
  };
}

/**
 * What answers the body shown: `answer`, the refusal its reason's problem is read from, the
 * command's, else the dry run's (`preview`, while it is for this body) unless the reason was edited
 * past it; `answered`, the latest answer, a confirmation or a refusal.
 */
function answerTo(
  error: Error | null,
  preview: { data?: unknown; error: unknown } | undefined,
  editedPast: unknown,
) {
  const refused = preview?.error === editedPast ? null : preview?.error;
  const answer = error ?? refused ?? null;
  return { answer, answered: answer ?? preview?.data };
}

/**
 * A body as the server reads it, its reason trimmed: a blank reason is an empty one, so the dry run
 * asked for the one stays the answer for the other, as the reason's kept words come back cleared.
 */
const asRead = <B extends object>(body: B) =>
  "reason" in body ? { ...body, reason: String(body.reason).trim() } : body;

/** The problem at the reason a dry run or a command met: the refusal of none, or the field's. */
function reasonProblem(failed: unknown) {
  const refusal = failed instanceof ApiError ? failed.refusal : undefined;
  return refusal?.code === "reason-required" ? refusal.message : problemAt(failed, "reason");
}
type RouteCommandState = ReturnType<typeof useRouteCommand<RouteCommand>>;
const destructive: RouteCommand[] = ["remove-requirement", "close-case"];

/** The id of a route command's act, which takes focus in a layer with no field (Migrate). */
const ROUTE_ACT = "route-command-act";

/** How a route command's layer opens and closes: its open state, Cancel's discard, and its focus. */
export interface LayerState {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReset: () => void;
  finalFocus: FinalFocus;
  /** Whose history entry Back pops: the address's (the case's `act`) unless the layer's own. */
  history?: "own" | "address";
  /** Brings the act back to the address when Back took it while the command is out (M4). */
  reopen?: () => void;
}

/** Where a route command's layer opens: a dialog over the page, or a popover on its control. */
export type RouteLayer =
  | { kind: "dialog" }
  | { kind: "anchored"; anchor: RefObject<HTMLElement | null> };

/**
 * One route command in a layer over the page (docs/client-architecture.md, Layers, not reveals):
 * a `FormDialog`, or an `AnchoredForm` on its control for Reassign. Its fields, the reason, the
 * server's confirmation in a line held open above the act, which it describes, and the preview's
 * no-one-able sentences; then Cancel and the act. A conflict says what changed and keeps what was
 * typed; any other failure shows above the act. Escape and Back close it and keep what was typed
 * (`onOpenChange`); Cancel discards it (`onReset`).
 */
export function RouteCommandLayer({
  label,
  fields,
  reason,
  command,
  disabled = false,
  open,
  onOpenChange,
  onReset,
  layer = { kind: "dialog" },
  finalFocus,
  history = "address",
  reopen,
}: {
  /** Brings the act back when Back took it from the address while the command is out (M4). */
  reopen?: (() => void) | undefined;
  label: string;
  fields?: ReactNode;
  reason?: { value: string; onChange: (value: string) => void; problem: string | undefined };
  command: RouteCommandState;
  disabled?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Cancel's discard: the next open starts empty. */
  onReset: () => void;
  layer?: RouteLayer;
  /** Where focus goes as it closes: the control that opens it, else the case's next place. */
  finalFocus?: FinalFocus | undefined;
  history?: "own" | "address";
}) {
  const id = useId();
  const { confirmation, noOneAble, error } = command;
  // The address's Back closed it mid-send: it opens again, its act's answer still to show there.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && command.pending) reopen?.();
    wasOpen.current = open;
  }, [open, command.pending, reopen]);
  const conflict = error instanceof ApiError && error.code === "conflict" ? error : undefined;
  // A press the answer refuses at the reason puts focus there, once per answer (IN-5), as
  // `useProblems` does; a dry run asked on hover or focus moves nothing.
  const pressed = useRef(false);
  const focusRefused = useEffectEvent(() => {
    if (pressed.current && reason?.problem) focusShown(document.getElementById(`${id}-reason`));
    pressed.current = false;
  });
  // Any answer ends the press, a confirmation too, so a later dry run asked on hover or focus and
  // refused at the reason leaves focus where it is.
  useEffect(() => {
    if (command.answered) focusRefused();
  }, [command.answered]);
  const form = {
    handleSubmit: () => {
      pressed.current = true;
      return command.send();
    },
    reset: onReset,
  };
  const shown = !conflict && error && !reason?.problem && error.message !== confirmation;
  const actProps = {
    id: ROUTE_ACT,
    disabled,
    onFocus: command.intent,
    onPointerEnter: command.intent,
    "aria-describedby": `${id}-confirm`,
  };
  const body = (
    <>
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
      {/* Held open, so the line arriving moves nothing (ST-1). */}
      <div
        id={`${id}-confirm`}
        className="flex min-h-5 flex-col gap-2 text-sm text-pretty text-muted-foreground"
      >
        {confirmation}
        <NoOneAbleSentences sentences={noOneAble} />
      </div>
      <p role="status" className="sr-only">
        {command.pending ? "Sending" : ""}
      </p>
      {conflict && (
        <Alert role="status">
          <AlertTitle>{conflict.message}</AlertTitle>
          <AlertDescription>
            {conflict.changes?.map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
  // A layer with no field puts focus on its act (Layers, not reveals, invariant 2).
  const initial = fields || reason ? undefined : ROUTE_ACT;
  if (layer.kind === "anchored")
    return (
      <AnchoredForm
        open={open}
        onOpenChange={onOpenChange}
        // Its open state is the case's `act`, whose navigation pushed the entry Back pops.
        history="address"
        anchor={layer.anchor}
        finalFocus={finalFocus}
        title={label}
        form={form}
        act={label}
        pending={command.pending}
        error={shown ? error : null}
        variant={destructive.includes(command.name) ? "destructive" : "default"}
        actProps={actProps}
        wide
      >
        {body}
      </AnchoredForm>
    );
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={label}
      history={history}
      finalFocus={finalFocus}
      initialFocus={initial}
    >
      <DialogForm
        form={form}
        label={label}
        act={label}
        pending={command.pending}
        error={shown ? error : null}
        destructive={destructive.includes(command.name)}
        actProps={actProps}
      >
        {body}
      </DialogForm>
    </FormDialog>
  );
}

/** What a command introduces that no one is able to act on, in the server's words, set apart. */
export function NoOneAbleSentences({ sentences = [] }: { sentences?: string[] | undefined }) {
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

/**
 * A route command's layer as the address holds it: the form `act` names among `acts`, held mounted
 * while closed so Escape and Back keep what was typed, a new round after Cancel or an applied
 * command (`useHeldAct`). Escape, Back, and Cancel close it by taking back the entry its opening
 * pushed, with focus on `menuId`, the control that opens it; `done` closes it for an applied
 * command in place of that entry, focus on `focusId` (the first shown, where it names several), or
 * left where the caller moves it (null).
 */
export function useRouteLayer<A extends Act>(
  act: Act | undefined,
  acts: readonly A[],
  menuId: string,
  subject: string,
) {
  const navigate = useNavigate();
  const { held, key, open, next } = useHeldAct(act, acts, subject);
  const returnTo = useRef<string | null>(menuId);
  // The requirement the form is on while it is open, to name again if its act must come back.
  const on = useSearch({ strict: false, select: (s: { requirement?: string }) => s.requirement });
  const requirement = useRef(on);
  useLayoutEffect(() => {
    if (open) requirement.current = on;
  });
  // A close this layer asked for (Escape, Cancel, its applied command), not the address's own Back.
  const closing = useRef(false);
  useLayoutEffect(() => {
    if (open) closing.current = false;
  });
  const layer: LayerState = {
    open,
    onOpenChange: (shown) => {
      if (shown) return;
      closing.current = true;
      returnTo.current = menuId;
      void closeAct(navigate);
    },
    // Back took the act from the address while its command is out: the form comes back, with its
    // entry, so the answer shows in it and the next Back finds it (review M4).
    reopen: () => {
      if (held && !closing.current) void openAct(navigate, held, requirement.current);
    },
    onReset: next,
    finalFocus: () => (returnTo.current ? document.getElementById(returnTo.current) : false),
  };
  // Focus for the applied command, put once the next round's form has replaced the one sent from:
  // that form unmounts open, so its own close gives focus nowhere, and the page under it was inert.
  // `focusId` may name places of which one is shown at a width; the first shown takes it.
  const focusNext = useRef<string[]>([]);
  useEffect(() => {
    const ids = focusNext.current;
    focusNext.current = [];
    if (ids.length === 0 || !key) return;
    const at = ids.map((id) => document.getElementById(id));
    focusShown(at.find(onScreen) ?? at[0]);
  }, [key]);
  const done = async (focusId: string | string[] | null, closeIt = true) => {
    const ids = focusId === null ? [] : [focusId].flat();
    closing.current = true;
    returnTo.current = ids[0] ?? null;
    if (closeIt) await closeAct(navigate);
    focusNext.current = ids;
    next();
  };
  return { held, key, layer, done };
}

/** A requirement id a place may name: the place pattern's characters, short enough to fit it. */
const PLACE_ID = /^[A-Za-z0-9-]{1,60}$/;

/** The route commands that take a reason and nothing else. */
type ReasonCommand =
  | "close-case"
  | "reopen-case"
  | "waive-requirement"
  | "override-veto"
  | "reopen-requirement"
  | "remove-requirement";

/**
 * Close case, Reopen case, or a requirement's Waive, Override veto, Reopen, or Remove: a reason,
 * then the act. The reason is the reader's unsent words at the case's place for the command and
 * requirement (`useUnsentText`, review R2-S4), kept on the server as a comment's are, so a reload,
 * another tab, or another device opens the form with it; it goes once the command is applied or
 * Cancel discards it. Apart from the decision's own reason (`reason:{requirement}`).
 */
export function ReasonForm({
  name,
  row,
  requirementId,
  label,
  layer,
  onDone,
}: {
  name: ReasonCommand;
  row: CaseRow;
  requirementId?: string;
  label: string;
  layer: LayerState;
  onDone: (result: Result) => void;
}) {
  // Kept on the server only for a requirement whose id the place's pattern takes, joined by "_",
  // which no editor's id holds, so it never meets the decision's `reason:{requirement}`; any other
  // id keeps the reason in the tab alone (spot check R3-2).
  const unsent = useUnsentText(
    !requirementId || PLACE_ID.test(requirementId) ? { case_id: row.id } : undefined,
    `reason:${name}_${requirementId ?? "case"}`,
  );
  const reason = unsent.text;
  const body = (requirementId ? { requirement_id: requirementId, reason } : { reason }) as Body<
    typeof name
  >;
  const command = useRouteCommand(name, row, body, (result) => {
    unsent.clear();
    onDone(result);
  });
  return (
    <RouteCommandLayer
      label={label}
      reason={{
        value: reason,
        onChange: (value) => unsent.keep(value),
        problem: command.missingReason,
      }}
      command={command}
      {...layer}
      onReset={() => {
        unsent.clear();
        layer.onReset();
      }}
    />
  );
}
