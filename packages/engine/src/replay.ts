import { evaluate } from "./evaluate/index.ts";
import type { CaseState } from "./state.ts";
import { count } from "./text.ts";

/** One closed case to replay: as it ran, and with the draft in place of its version. */
export interface Replayed {
  id: string;
  number: number;
  /** The case's state under the version it ran under. */
  before: CaseState;
  /** The same case with the draft as its definition, eligibility resolved for the draft. */
  after: CaseState;
  /** When it closed: both are evaluated as of then. */
  at: Date;
}

type Difference = "added" | "removed" | "asked";

/** Whether a requirement applies as an evaluation reads it. */
const applying = (status: string) => status !== "not_applicable" && status !== "withdrawn";

/** Each requirement's differences, by id: the case numbers it would differ on, by kind. */
type Tally = Map<string, { name: string; added: number[]; removed: number[]; asked: number[] }>;

/** The eligible people of a requirement, in one order, to compare. */
const askedOf = (eligible: readonly string[]) => [...eligible].sort().join();

/** How a requirement differs on one case: applies now and not then, then and not now, or asks others. */
function differenceOf(
  now: { status: string; eligible: string[] },
  was: { status: string; eligible: string[] } | undefined,
): Difference | undefined {
  const appliesNow = applying(now.status);
  const appliedThen = was !== undefined && applying(was.status);
  if (appliesNow && !appliedThen) return "added";
  if (!appliesNow && appliedThen) return "removed";
  if (appliesNow && was && askedOf(now.eligible) !== askedOf(was.eligible)) return "asked";
  return undefined;
}

/** Each requirement's difference on one closed case, noted in `tally` by case number. */
function tallyCase(c: Replayed, tally: Tally) {
  const note = (id: string, name: string, kind: Difference) => {
    const entry = tally.get(id) ?? { name, added: [], removed: [], asked: [] };
    entry[kind].push(c.number);
    tally.set(id, entry);
  };
  const then = new Map(evaluate(c.before, c.at).requirements.map((r) => [r.id, r]));
  for (const now of evaluate(c.after, c.at).requirements) {
    const kind = differenceOf(now, then.get(now.id));
    if (kind) note(now.id, now.name, kind);
  }
  // A requirement the draft removes no longer applies to a case it applied to.
  const kept = new Set(c.after.definition.requirements.map((r) => r.id));
  for (const was of then.values())
    if (!kept.has(was.id) && applying(was.status)) note(was.id, was.name, "removed");
}

/**
 * What a draft would have changed over a process's closed cases (wave 7, AU-1; backlog row 53), as
 * GitHub's rulesets Evaluate mode reports over history: for each requirement, the cases it would
 * also have applied to, those it would no longer have applied to, and those it would have asked
 * other people on, each with the case numbers, said as a sentence. Decisions made are never judged
 * again: only what would have applied and whom it would have asked. Pure; the caller writes nothing.
 */
export function replay(cases: readonly Replayed[]) {
  const tally: Tally = new Map();
  for (const c of cases) tallyCase(c, tally);
  const total = cases.length;
  const words: Record<Difference, (name: string) => string> = {
    added: (name) => `would also have needed ${name}`,
    removed: (name) => `would no longer have needed ${name}`,
    asked: (name) => `would have asked other people for ${name}`,
  };
  const changes = [...tally.entries()].flatMap(([id, e]) =>
    (["added", "removed", "asked"] as const)
      .filter((kind) => e[kind].length > 0)
      .map((kind) => ({
        requirementId: id,
        kind,
        caseNumbers: e[kind],
        sentence: `${e[kind].length} of ${count(total, "case")} ${words[kind](e.name)}.`,
      })),
  );
  const differing = new Set(changes.flatMap((c) => c.caseNumbers)).size;
  const over = `Over the last ${count(total, "closed case")}`;
  return {
    cases: total,
    changes,
    summary: !total
      ? "This process has no closed case to replay."
      : differing
        ? `${over}, this draft would have differed in ${count(differing, "case")}. Nothing was saved or sent.`
        : `${over}, this draft would have changed nothing. Nothing was saved or sent.`,
  };
}
