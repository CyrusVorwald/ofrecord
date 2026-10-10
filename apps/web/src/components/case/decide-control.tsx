import type { CaseDetail, Evaluation, RequirementEvaluation } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { type UseNavigateResult, useNavigate, useSearch } from "@tanstack/react-router";
import type { CaseSearch } from "@/lib/case";
import { focusAddFile } from "./add-file";
import { focusDecision } from "./decision-panel";
import { openRequirement } from "./requirement-detail";

/** A way the reader turns to a requirement: to decide on it, or to add a file to it. */
interface Turn {
  kind: "decide" | "add-file";
  requirement: RequirementEvaluation;
  label: string;
  keywords: string[];
}

/** The decision the reader may make on requirement `id`, while it waits on them. */
const decideAction = ({ waitingOnYou, actions }: Evaluation, id: string) =>
  waitingOnYou.includes(id)
    ? actions.find((a) => a.command === "decide" && a.requirementId === id)
    : undefined;

/**
 * The reader's turns to requirement `r`, as the palette and the page offer them: adding a file
 * comes before deciding while its documents are missing.
 */
export function turnsTo(evaluation: Evaluation, r: RequirementEvaluation): Turn[] {
  const decide = decideAction(evaluation, r.id);
  const turns: Turn[] = [];
  if (decide) {
    turns.push({
      kind: "decide",
      requirement: r,
      label: `Decide on ${r.name}`,
      keywords: decide.outcomes ?? [],
    });
  }
  if (evaluation.actions.some((a) => a.command === "add-evidence" && a.requirementId === r.id)) {
    turns.push({
      kind: "add-file",
      requirement: r,
      label: `Add a file to ${r.name}`,
      keywords: ["attach", "upload", "document", "file", "evidence"],
    });
  }
  return r.evidence.missing.length ? turns.reverse() : turns;
}

/** The turn the case leads with: the first requirement the reader decides on, by its first turn. */
function decideTarget(evaluation: Evaluation): Turn | undefined {
  const r = evaluation.requirements.find((req) => decideAction(evaluation, req.id));
  return r && turnsTo(evaluation, r)[0];
}

/** The turn a requirement's row opens to, when the reader decides on it. */
export const rowTurn = (evaluation: Evaluation, r: RequirementEvaluation) =>
  decideAction(evaluation, r.id) ? turnsTo(evaluation, r)[0] : undefined;

/** Opens the turn's requirement with focus on its decision or on adding a file; it never decides. */
export async function takeTurn(navigate: UseNavigateResult<string>, turn: Turn) {
  await openRequirement(navigate, turn.requirement.id);
  (turn.kind === "decide" ? focusDecision : focusAddFile)();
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
  const turn = decideTarget(evaluation);
  const open = !search.tab && evaluation.requirements.some((r) => r.id === search.requirement);
  if (!turn || open || (bar && search.file)) return null;
  const button = (
    <Button
      variant="brand"
      touch
      className={bar ? "w-full" : "max-md:hidden"}
      onClick={() => void takeTurn(navigate, turn)}
    >
      {turn.label}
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
