import { automaticStart, caseStarted, startSentence } from "@ofrecord/engine";
import type { FormSchema } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { caseNotFound } from "../errors.ts";
import { recordNames } from "../records/display-name.ts";
import { valueTexter } from "../records/values.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import type { LoadedCase } from "./load-state.ts";
import { starterOf } from "./starter.ts";

/**
 * What a person needs to recognise a Case away from the app, as an emailed notice and the emailed
 * page show it, and as `get-case` names its facts: every Attribute value the Case holds and the
 * intake answers that name no Attribute, each with its slug, in the order the Audit package prints
 * them, at the instant the Case was loaded. The title is the Case's name, so the one Attribute it
 * came from is left out.
 */
export async function caseFacts(
  tx: Tx,
  loaded: Pick<LoadedCase, "row" | "attributes" | "values">,
  asOf: Date | null = null,
): Promise<{ slug: string; label: string; value: string }[]> {
  const [facts = []] = await caseFactsOf(tx, [loaded], asOf);
  return facts;
}

/** `caseFacts` for many Cases, in order, each kind of row read once for all of them. */
export async function caseFactsOf(
  tx: Tx,
  loaded: readonly Pick<LoadedCase, "row" | "attributes" | "values">[],
  asOf: Date | null = null,
): Promise<{ slug: string; label: string; value: string }[][]> {
  const titles = await recordNames(
    tx,
    loaded.map((l) => l.row.record_id),
    asOf,
  );
  const intakes = await intakeAnswers(
    tx,
    loaded.flatMap((l) => l.row.intake_form_response_id ?? []),
  );
  const helds = loaded.map((l) =>
    heldFacts(
      l,
      titles.attribute(l.row.record_id),
      intakes.get(l.row.intake_form_response_id ?? ""),
      asOf,
    ),
  );
  // Money is exact in a decision's sentence (I18-2), whatever places its Attribute shows.
  const textOf = await valueTexter(tx, helds.flat(), asOf, "money");
  return helds.map((held) =>
    held.flatMap((f) => {
      const value = textOf(f, f.value);
      return value ? [{ slug: f.slug, label: f.label, value }] : [];
    }),
  );
}

type Intake = { values: Record<string, unknown>; schema: FormSchema };

/** The intake answers and their Form's schema, by response id, in one statement. */
async function intakeAnswers(tx: Tx, ids: readonly string[]): Promise<Map<string, Intake>> {
  if (ids.length === 0) return new Map();
  const found = await rows<Intake & { id: string }>(
    tx,
    sql`SELECT fr.id, fr.values, fv.schema FROM form_responses fr JOIN form_versions fv ON fv.id = fr.form_version_id
         WHERE fr.id = ANY(${uuidArray([...ids])})`,
  );
  return new Map(found.map(({ id, ...intake }) => [id, intake]));
}

/**
 * The Attribute values a Case holds, not archived by the instant and not the one that titles it,
 * then the intake answers that name no Attribute, each with its label and value.
 */
function heldFacts(
  loaded: Pick<LoadedCase, "attributes" | "values">,
  titling: string | undefined,
  intake: Intake | undefined,
  asOf: Date | null,
) {
  return [
    ...loaded.attributes
      .filter(
        (a) => !(a.archived_at && a.archived_at <= (asOf ?? a.archived_at)) && a.id !== titling,
      )
      .map((a) => ({ ...a, label: a.name, value: loaded.values[a.slug] })),
    ...(intake?.schema.fields ?? [])
      .filter((f) => !f.attribute)
      .map((f) => ({ ...f, config: { options: f.options ?? [] }, value: intake?.values[f.slug] })),
  ];
}

/** How many facts a notice, a chat card, and the top of an emailed page show without a choice. */
const KEY_FACTS = 4;

/**
 * The key few of a Case's facts and the rest (wave 7): those its Process names, in that order, else
 * the first four; the rest stay for the record, folded on a page. Facts not held are not shown.
 */
export function keyFactsOf<F extends { slug: string }>(
  facts: F[],
  keyFacts: readonly string[] | undefined,
): { key: F[]; rest: F[] } {
  const key = keyFacts?.length
    ? keyFacts.flatMap((slug) => facts.filter((f) => f.slug === slug))
    : facts.slice(0, KEY_FACTS);
  return { key, rest: facts.filter((f) => !key.includes(f)) };
}

/** How the emailed pages and notices name a Case: its title, then its Process, number, and start. */
export interface CaseHeading {
  /** The Record's display name (DECISIONS.md, a Record's display name is its first text value). */
  title: string;
  /** No text value titles the Record, so the title is the Case's own label. */
  untitled: boolean;
  processName: string;
  number: number;
  /**
   * "Started by Riley Requester on 1 October 2026.", the engine's sentence naming the starter as
   * `starterIdOf` does, the Member an App filed it for else who started it; for a Case the System
   * started, "Started automatically on 1 October 2026.", never "Started by System".
   */
  started: string;
}

/**
 * The Case's heading as the emailed pages and notices show it, its title the one stored on it, read
 * without loading the Case: its row with its Process and starter, then whether its Record has text.
 */
export async function readCaseHeading(
  tx: Tx,
  caseId: string,
): Promise<CaseHeading & { projectId: string }> {
  type Row = Pick<CaseHeading, "title" | "processName" | "number"> & { projectId: string };
  const c = await one<
    Row & {
      record_id: string;
      started_at: Date;
      by: string;
      starter?: string;
      system: boolean;
      zone: string | null;
    }
  >(
    tx,
    sql`SELECT c.title, p.name AS "processName", c.number, c.project_id AS "projectId", c.record_id, c.started_at, c.calendar->>'timeZone' AS zone,
               ${starterOf(sql`c`)} AS by, a.display_name AS starter, a.kind IS NOT DISTINCT FROM 'system' AS system
          FROM cases c JOIN processes p ON p.id = c.process_id LEFT JOIN actors a ON a.id = ${starterOf(sql`c`)}
         WHERE c.id = ${caseId}`,
  );
  if (!c) throw caseNotFound();
  const { record_id, started_at, by, starter, system, zone, ...heading } = c;
  const text = (await recordNames(tx, [record_id], null)).text(record_id);
  const names = starter ? { [by]: starter } : {};
  // The day the case started where it counts its days, as its deadlines name theirs (CMP-3).
  const day = zone ?? undefined;
  const started = system
    ? automaticStart(started_at, day)
    : startSentence(names, by, started_at, day);
  return { ...heading, untitled: text === null, started };
}

/**
 * The Case as an External Participant reads it (2): by its Record's name where that name is their
 * own Party's, the Record a reference titling it names, else by its Process alone, and its number.
 */
export async function participantHeading(
  tx: Tx,
  caseId: string,
  actorId: string,
): Promise<{ title: string | null; processName: string; number: number }> {
  const c = await one<{ record_id: string; number: number; process_name: string; party: string }>(
    tx,
    sql`SELECT c.record_id, c.number, p.name AS process_name, ep.party_record_id AS party
          FROM cases c JOIN processes p ON p.id = c.process_id JOIN external_participants ep ON ep.actor_id = ${actorId}
         WHERE c.id = ${caseId}`,
  );
  if (!c) throw caseNotFound();
  const names = await recordNames(tx, [c.record_id], null);
  const own = names.reference(c.record_id) === c.party;
  return {
    title: own ? names.text(c.record_id) : null,
    processName: c.process_name,
    number: c.number,
  };
}

/** "Purchase request, Case 12. Started by Riley Requester on 1 October 2026.", the engine's. */
export const startedSentence = (c: CaseHeading): string =>
  caseStarted(c.processName, c.number, c.started);
