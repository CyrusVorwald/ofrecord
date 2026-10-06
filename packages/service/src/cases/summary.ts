import { startSentence } from "@ofrecord/engine";
import type { FormSchema } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { notFound } from "../errors.ts";
import { recordDisplayNames } from "../records/display-name.ts";
import { valueTexter } from "../records/values.ts";
import { one, type Tx } from "../session/index.ts";
import type { LoadedCase } from "./load-state.ts";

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
  const titling = (await recordDisplayNames(tx, [loaded.row], asOf)).attribute(
    loaded.row.record_id,
  );
  const intake = loaded.row.intake_form_response_id
    ? await one<{ values: Record<string, unknown>; schema: FormSchema }>(
        tx,
        sql`SELECT fr.values, fv.schema FROM form_responses fr JOIN form_versions fv ON fv.id = fr.form_version_id
             WHERE fr.id = ${loaded.row.intake_form_response_id}`,
      )
    : undefined;
  const held = [
    ...loaded.attributes
      .filter((a) => !a.archived_at && a.id !== titling)
      .map((a) => ({ ...a, label: a.name, value: loaded.values[a.slug] })),
    ...(intake?.schema.fields ?? [])
      .filter((f) => !f.attribute)
      .map((f) => ({ ...f, config: { options: f.options ?? [] }, value: intake?.values[f.slug] })),
  ];
  const textOf = await valueTexter(tx, held, asOf);
  return held.flatMap((f) => {
    const value = textOf(f, f.value);
    return value ? [{ slug: f.slug, label: f.label, value }] : [];
  });
}

/** How the emailed pages and notices name a Case: its title, then its Process, number, and start. */
export interface CaseHeading {
  /** The Record's display name (DECISIONS.md, a Record's display name is its first text value). */
  title: string;
  /** No text value titles the Record, so the title is the Case's own label. */
  untitled: boolean;
  processName: string;
  number: number;
  /** "Started by Riley Requester on 1 October 2026.", the engine's sentence. */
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
  const c = await one<Row & { record_id: string; started_at: Date; by: string; starter?: string }>(
    tx,
    sql`SELECT c.title, p.name AS "processName", c.number, c.project_id AS "projectId", c.record_id, c.started_at,
               c.created_by_actor_id AS by, a.display_name AS starter
          FROM cases c JOIN processes p ON p.id = c.process_id LEFT JOIN actors a ON a.id = c.created_by_actor_id
         WHERE c.id = ${caseId}`,
  );
  if (!c) throw notFound("That case was not found.");
  const { record_id, started_at, by, starter, ...heading } = c;
  const text = (await recordDisplayNames(tx, [c], null)).text(record_id);
  const names = starter ? { [by]: starter } : {};
  return { ...heading, untitled: text === null, started: startSentence(names, by, started_at) };
}

/** "Purchase request, Case 12. Started by Riley Requester on 1 October 2026." */
export const startedSentence = (c: CaseHeading): string =>
  `${c.processName}, Case ${c.number}. ${c.started}`;
