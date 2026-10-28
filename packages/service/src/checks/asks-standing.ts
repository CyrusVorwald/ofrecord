import {
  askStanding,
  askStandingSentence,
  askTally,
  overrideSentence,
  requirementSpecOf,
  returnedLead,
  SOMEONE,
  time,
} from "@ofrecord/engine";
import type { ReturnedAsks } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { LoadedCase } from "../cases/load-state.ts";
import { rows, type Tx } from "../session/index.ts";
import {
  belongs,
  changedFor,
  changesSince,
  filesOf,
  intakeFields,
  kindOf,
  namedFacts,
} from "./asks.ts";
import { type Returning, returnsOf } from "./sources.ts";
import { hidden, type Row, recordedBy, runColumns, runsFrom, storedRun } from "./views.ts";

/**
 * Where a Return's asks stand against the resubmission (docs/assisted-submission.md, Return asks),
 * read from rows with `as_of` and no model, the engine's `askStanding` deciding: an ask about a
 * Check by the Check's newest run on the Requirement, as the hold counts it; any other by its test
 * in code, then its newest run made at or after the last change the test saw.
 */

/**
 * By reopened Requirement, the asks of the Return still in force by the Case's last entry that
 * reopened it, those that belong to it, each with its standing, its sentence, and the reason given
 * past it, and the lead and, once it was submitted again, the tally, each naming "You" to the
 * `reader` who returned it and the reviewer to anyone else; a Return that carries no asks leaves
 * its Requirement out.
 */
export async function returnedAsks(
  tx: Tx,
  loaded: LoadedCase,
  asOf: Date | null,
  reader: string | undefined,
): Promise<Record<string, ReturnedAsks>> {
  const { state } = loaded;
  const returns = await returnsOf(tx, loaded.row.id, state.lastSequence);
  const spec = requirementSpecOf(state);
  const asked = [...new Set(returns.flatMap((r) => r.reopened))].flatMap((id) => {
    const ret = returns.find((r) => r.reopened.includes(id)) as Returning;
    const asks = ret.asks.filter((a) => belongs(state.definition, spec(id), a));
    return asks.length ? [{ id, ret, asks }] : [];
  });
  if (!asked.length) return {};
  const runs = (
    await rows<Row>(
      tx,
      sql`SELECT ${runColumns}, ${hidden(asOf)} AS hidden FROM ${runsFrom(asOf ?? undefined)}
           WHERE r.case_id = ${loaded.row.id} AND r.moment <> 'return' AND ${recordedBy(asOf)} ORDER BY r.id`,
    )
  ).filter((x) => !x.hidden);
  const fields = await intakeFields(tx, loaded);
  const named = namedFacts(state.definition, fields);
  const read = async ({ id, ret, asks }: (typeof asked)[number]) => {
    const files = filesOf(state, [id]);
    const changes = await changesSince(tx, { row: loaded.row, ret, files, named }, asOf);
    const row = loaded.requirementRowIds.get(id);
    const resubmitted = state.decisions.some(
      (d) => d.requirementId === id && d.sequence > ret.sequence && d.effect === "satisfies",
    );
    const stood = asks.map((a) => {
      const { about } = a;
      const { last } = changedFor(about, changes, fields);
      const run = runs.findLast((x) =>
        "check" in about
          ? x.check_id === about.check && x.case_requirement_id === row
          : x.decision_id === ret.id && x.ask_id === a.id && time(x.created_at) >= (last ?? 0),
      );
      const standing = askStanding({
        kind: kindOf(about),
        passed: last !== null,
        run: run ? { result: run.result, answered: run.answers !== null } : null,
        resubmitted,
      });
      const [said] = run ? overrideSentence(storedRun(run)) : [];
      const override = run?.override;
      // A field ask names its field's Attribute, the fact the case page opens to change (wave 7).
      const attribute =
        "field" in about ? (fields.find((f) => f.slug === about.field)?.attribute ?? null) : null;
      return {
        ...a,
        attribute,
        standing,
        sentence: askStandingSentence(standing, a.text),
        override:
          override && said
            ? {
                person: override.actor_name,
                reason_kind: override.reason_kind,
                reason: override.reason,
                sentence: said,
              }
            : null,
      };
    });
    const you = reader === ret.actor_id;
    const person = asOf ? ret.actor_name : (state.names.actors[ret.actor_id] ?? ret.actor_name);
    const done = stood.filter((a) => a.standing === "done").length;
    const shown: ReturnedAsks = {
      decision_id: ret.id,
      by_requirement_id: ret.by_requirement_id,
      by_requirement_name: ret.by_requirement_name,
      lead: returnedLead(you ? "You" : person, stood.length),
      reason: ret.rationale,
      asks: stood,
      tally: resubmitted ? askTally(person, you, done, stood.length) : null,
    };
    return [id, shown] as const;
  };
  // In turn: the transaction's one client runs one statement at a time (exploratory F2).
  const shown = [];
  for (const a of asked) shown.push(await read(a));
  return Object.fromEntries(shown);
}

/** The Return in force on a participant's Requirement: who returned it, why, and the asks they can answer. */
export interface ParticipantReturn {
  by: string;
  /** When it was sent back. */
  at: Date;
  reason: string | null;
  lead: string | null;
  asks: { id: string; text: string; sentence: string }[];
}

/** The asks a participant can answer: a document or their own words, never a fact or a Check. */
const answerable = (about: { [k: string]: unknown }) => "document" in about || "other" in about;

/**
 * The Return in force on a participant's Requirement while it is to be worked, with its answerable
 * asks, which their page and their Return's email both show (wave 7, outside O2); which types they
 * leave missing is the engine's (`evidence.accepts`, A).
 */
export async function returnedTo(
  tx: Tx,
  loaded: LoadedCase,
  to: { requirementId: string; actorId: string },
  status: string,
): Promise<ParticipantReturn | null> {
  const { state } = loaded;
  if (status !== "open" && status !== "blocked") return null;
  const change = state.changes.findLast(
    (c) => c.kind === "returned" && c.requirementId === to.requirementId,
  );
  const decision =
    change?.kind === "returned" ? state.decisions.find((d) => d.id === change.decisionId) : null;
  if (!decision) return null;
  const by = state.names.actors[decision.deciderId] ?? SOMEONE;
  const shown = (await returnedAsks(tx, loaded, null, to.actorId))[to.requirementId];
  const asked = (shown?.decision_id === decision.id ? shown.asks : []).filter((a) =>
    answerable(a.about),
  );
  const asks = asked.map((a) => ({ id: a.id, text: a.text, sentence: a.sentence }));
  return {
    by,
    at: decision.at,
    reason: decision.rationale ?? null,
    lead: asks.length ? returnedLead(by, asks.length) : null,
    asks,
  };
}
