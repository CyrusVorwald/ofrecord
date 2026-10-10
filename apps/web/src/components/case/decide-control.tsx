import type { CaseDetail, Evaluation, RequirementEvaluation } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { type UseNavigateResult, useNavigate, useSearch } from "@tanstack/react-router";
import type { Action, ActionKey } from "@/lib/actions";
import type { CaseSearch } from "@/lib/case";
import { focusAddFile } from "./add-file";
import { claimKeys, focusClaim } from "./claim-button";
import { focusDecision } from "./decision-panel";
import { openRequirement } from "./requirement-detail";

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
 * The reader's Take or Release of requirement `r` (2), which the palette offers before its other
 * turns. Deciding never needs it: a pool's member decides without taking it first.
 */
export function claimTurns(
  { actions }: Evaluation,
  r: RequirementEvaluation,
  navigate: UseNavigateResult<string>,
): Action[] {
  const claim = actions.find((a) => a.command === "claim-assignment" && a.requirementId === r.id);
  if (!claim) return [];
  const action = claim.release ? "release" : "take";
  const label = `${claim.release ? "Release" : "Take"} ${r.name}`;
  return [turn(navigate, r, "claim", label, ["claim", "mine"], claimKeys[action])];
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

/** The turn a requirement's row opens to, when the reader decides on it. */
export const rowTurn = (
  evaluation: Evaluation,
  r: RequirementEvaluation,
  navigate: UseNavigateResult<string>,
) => (decideAction(evaluation, r.id) ? turnsTo(evaluation, r, navigate)[0] : undefined);

/**
 * The case's lead turn as one control, while the case waits on the reader to decide and no
 * requirement is open: in the page's header from 768 px, and on a phone as a bar held at the
 * bottom of the screen, in the page's flow so it covers nothing at the end.
 */
export function DecideControl({ detail, bar = false }: { detail: CaseDetail; bar?: boolean }) {
  const navigate = useNavigate();
  const search: CaseSearch = useSearch({ strict: false });
  const { evaluation } = detail;
  const lead = decideTarget(evaluation, navigate);
  const open = !search.tab && evaluation.requirements.some((r) => r.id === search.requirement);
  if (!lead || open || (bar && search.file)) return null;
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
    <div className="sticky bottom-0 z-10 border-t bg-background px-4 pt-2 pb-safe md:hidden">
      {button}
    </div>
  ) : (
    button
  );
}
