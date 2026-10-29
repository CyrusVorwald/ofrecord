import type { CaseDetail, Evaluation, RequirementEvaluation } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { type UseNavigateResult, useNavigate, useSearch } from "@tanstack/react-router";
import { KeyTip } from "@/components/key-tip";
import { useStickyBar } from "@/hooks/use-sticky-bar";
import type { Action, ActionKey } from "@/lib/actions";
import type { CaseSearch } from "@/lib/case";
import { focusShown } from "@/lib/focus";
import { focusAddFile } from "./case-files";
import { claimKeys, focusClaim } from "./claim-button";
import { DECIDE_KEY, focusDecision } from "./decision-panel";
import { openRequirement, REQUIREMENT_HEADING } from "./requirement-detail";

/**
 * The decision the reader may make on requirement `id`, while it waits on them or on a delegator
 * whose delegation to them is in force (2), as My work lists it; their own first, as the engine
 * lists it.
 */
const decideAction = ({ waitingOnYou, actions }: Evaluation, id: string) =>
  actions.find(
    (a) =>
      a.command === "decide" &&
      a.requirementId === id &&
      (waitingOnYou.includes(id) || a.onBehalfOf !== undefined),
  );

const focusFor = { claim: focusClaim, decide: focusDecision, "add-file": focusAddFile };

/**
 * A way the reader turns to requirement `r`: to take or release it, decide on it, or add a file to
 * it. It opens the requirement with focus on the control and never takes, decides, or adds; a key
 * it shows is the one that does it once the requirement is open.
 */
const turn = (
  navigate: UseNavigateResult<string>,
  r: RequirementEvaluation,
  kind: keyof typeof focusFor,
  label: string,
  keywords: string[],
  key?: ActionKey,
): Action => ({
  id: `${kind}:${r.id}`,
  label,
  keywords,
  hint: key,
  scope: "page",
  kind: "focus",
  run: async () => {
    await openRequirement(navigate, r.id);
    focusFor[kind]();
  },
});

/**
 * The reader's Assign to me or Unassign me of requirement `r` (2), which the palette offers before
 * its other turns. Deciding never needs it: a pool's member decides without being assigned first.
 */
export function claimTurns(
  { actions }: Evaluation,
  r: RequirementEvaluation,
  navigate: UseNavigateResult<string>,
): Action[] {
  const claim = actions.find((a) => a.command === "claim-assignment" && a.requirementId === r.id);
  if (!claim) return [];
  const action = claim.release ? "release" : "take";
  const label = claim.release ? `Unassign me from ${r.name}` : `Assign ${r.name} to me`;
  return [turn(navigate, r, "claim", label, ["assign", "claim", "mine"], claimKeys[action])];
}

/**
 * The reader's turns to requirement `r`, as the palette and the page offer them: adding a file
 * comes before deciding while its documents are missing.
 */
export function turnsTo(
  evaluation: Evaluation,
  r: RequirementEvaluation,
  navigate: UseNavigateResult<string>,
): Action[] {
  const decide = decideAction(evaluation, r.id);
  const turns: Action[] = [];
  if (decide) turns.push(turn(navigate, r, "decide", `Decide on ${r.name}`, decide.outcomes ?? []));
  if (evaluation.actions.some((a) => a.command === "add-evidence" && a.requirementId === r.id)) {
    turns.push(
      turn(navigate, r, "add-file", `Add a file to ${r.name}`, [
        "attach",
        "upload",
        "document",
        "file",
        "evidence",
      ]),
    );
  }
  return r.evidence.missing.length ? turns.reverse() : turns;
}

/** The turn the case leads with: the first requirement the reader decides on, by its first turn. */
function decideTarget(evaluation: Evaluation, navigate: UseNavigateResult<string>) {
  const r = evaluation.requirements.find((req) => decideAction(evaluation, req.id));
  return r && turnsTo(evaluation, r, navigate)[0];
}

/**
 * Where a case the reader just started opens: the first requirement it waits on them for, with
 * focus on Choose file while its documents are missing (wave 7, CP-5), else on its name.
 */
export function landingTurn(
  evaluation: Evaluation,
): { requirementId: string; focus: () => void } | undefined {
  const r = evaluation.requirements.find((req) => decideAction(evaluation, req.id));
  if (!r) return undefined;
  const adds = evaluation.actions.some(
    (a) => a.command === "add-evidence" && a.requirementId === r.id,
  );
  return {
    requirementId: r.id,
    // Choose file while documents are missing; else the requirement's name, never Submit, so the
    // Enter that started the case submits nothing.
    focus:
      adds && r.evidence.missing.length
        ? focusAddFile
        : () => focusShown(document.getElementById(REQUIREMENT_HEADING)),
  };
}

/** The turn a requirement's row opens to, when the reader decides on it. */
export const rowTurn = (
  evaluation: Evaluation,
  r: RequirementEvaluation,
  navigate: UseNavigateResult<string>,
) => (decideAction(evaluation, r.id) ? turnsTo(evaluation, r, navigate)[0] : undefined);

/**
 * The requirement the reader decides on next once they decided on `decided`, by the case's order,
 * and their turn to it, as My work's next row is; none when nothing else waits on them.
 */
export function nextTurn(
  evaluation: Evaluation,
  decided: string,
  navigate: UseNavigateResult<string>,
): { name: string; turn: Action } | undefined {
  for (const r of evaluation.requirements) {
    const turn = r.id === decided ? undefined : rowTurn(evaluation, r, navigate);
    if (turn) return { name: r.name, turn };
  }
  return undefined;
}

/** Whether the case page shows a requirement open, over which its lead turn is not offered. */
const requirementOpen = ({ requirements }: Evaluation, search: CaseSearch) =>
  !search.tab && requirements.some((r) => r.id === search.requirement);

/**
 * D on the case page with no requirement open: the case's lead turn, as its header's button does,
 * which opens the requirement with focus on the decision; with one open, its decision hears D.
 */
export function leadKey(
  evaluation: Evaluation,
  search: CaseSearch,
  navigate: UseNavigateResult<string>,
): Action[] {
  const lead = decideTarget(evaluation, navigate);
  if (!lead || requirementOpen(evaluation, search)) return [];
  return [{ ...lead, id: "lead-turn", key: DECIDE_KEY, hint: undefined }];
}

/**
 * The case's lead turn as one control, while the case waits on the reader to decide and no
 * requirement is open: in the page's header from 768 px, and on a phone as a bar held at the
 * bottom of the screen, in the page's flow so it covers nothing at the end.
 */
export function DecideControl({ detail, bar = false }: { detail: CaseDetail; bar?: boolean }) {
  const navigate = useNavigate();
  const search: CaseSearch = useSearch({ strict: false });
  const { evaluation } = detail;
  const held = useStickyBar<HTMLDivElement>();
  const lead = decideTarget(evaluation, navigate);
  if (!lead || requirementOpen(evaluation, search) || (bar && search.file)) return null;
  const button = (
    <Button
      variant="brand"
      touch
      className={bar ? "w-full" : "max-md:hidden"}
      onClick={() => void lead.run()}
    >
      {lead.label}
    </Button>
  );
  return bar ? (
    <div
      ref={held}
      data-sticky-bar
      className="sticky bottom-0 z-10 border-t bg-background px-4 pt-2 pb-safe md:hidden"
    >
      {button}
    </div>
  ) : (
    <KeyTip label={lead.label} bound={DECIDE_KEY}>
      {button}
    </KeyTip>
  );
}
