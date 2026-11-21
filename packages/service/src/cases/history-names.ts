import {
  type CaseState,
  type HistoryNameFields,
  type HistoryNames,
  type HistorySentenceEntry,
  historyLabels,
  type historyNameFields,
  historySentence,
  sentenceActorIds,
} from "@ofrecord/engine";
import {
  CONFLICT_CHANGES_LIMIT,
  HistoryChange,
  HistoryDetail,
  StoredProcessDefinition,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { actorNames } from "../members.ts";
import { clientNames } from "../oauth/client-names.ts";
import { valueTexter } from "../records/values.ts";
import type { OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { RequirementCatalog } from "./catalog.ts";
import { evidenceItemSelect } from "./evidence-items.ts";
import type { LoadedCase } from "./load-state.ts";
import { historyColumns } from "./rows.ts";

const Changes = z.array(HistoryChange);

type NamedEntry = Parameters<typeof historyNameFields>[2] & {
  process_version_id: string;
  sequence: number;
};

/** What a caller already holds of the Case: its state, under the version that state runs. */
type Known = {
  versionId: string;
  state: Pick<CaseState, "definition" | "changes" | "names" | "calendar">;
};

/**
 * Each entry's catalog: the definition of its own version and the specs added by it or before,
 * from what the caller holds where it holds it, else read.
 */
async function catalogs(tx: Tx, caseId: string, entries: readonly NamedEntry[], known?: Known) {
  const last = Math.max(...entries.map((e) => e.sequence));
  const changes =
    known?.state.changes ??
    // Only the entries that changed the Case's Requirements, and only their changes: a page read
    // no longer parses the whole detail of every entry before it (runtime audit R2-17).
    (
      await rows<{ changes: unknown }>(
        tx,
        sql`SELECT detail->'changes' AS changes FROM case_history
             WHERE case_id = ${caseId} AND sequence <= ${last} AND jsonb_array_length(detail->'changes') > 0
             ORDER BY sequence`,
      )
    ).flatMap((d) => Changes.parse(d.changes));
  const definitions = new Map(known ? [[known.versionId, known.state.definition]] : []);
  const missing = [...new Set(entries.map((e) => e.process_version_id))].filter(
    (id) => !definitions.has(id),
  );
  for (const v of missing.length
    ? await rows<{ id: string; definition: unknown }>(
        tx,
        sql`SELECT id, definition FROM process_versions WHERE id = ANY(${uuidArray(missing)})`,
      )
    : [])
    definitions.set(v.id, StoredProcessDefinition.parse(v.definition));
  return (entry: NamedEntry) => {
    const definition = definitions.get(entry.process_version_id);
    return {
      definition,
      catalog: RequirementCatalog.of(
        definition,
        changes.filter((c) => c.sequence <= entry.sequence),
      ),
    };
  };
}

type SentenceRow = NamedEntry &
  Omit<HistorySentenceEntry, keyof HistoryNameFields | "detail"> & { detail: unknown };

/**
 * History rows of one Case with their name fields and their sentence (docs/api-surface.md,
 * `get-case-history`), which calls `reader`, when given, "you". Actors, Attributes, Evidence, and
 * Process versions are named as they are today, as the Audit package names them, and a record a
 * value refers to as it read at `asOf`, so a read as of an instant prints the package's timeline.
 * A caller that has loaded the Case passes what it `known`s, which is then not read again.
 */
export async function withHistorySentences<T extends SentenceRow>(
  ctx: Pick<OperationContext, "tx" | "permissions">,
  caseId: string,
  entries: T[],
  reader: string | undefined,
  options: { asOf?: Date | null; known?: Known } = {},
): Promise<(T & HistoryNameFields & { client_name: string | null; sentence: string })[]> {
  if (entries.length === 0) return [];
  const at = await catalogs(ctx.tx, caseId, entries, options.known);
  const names = await sentenceNames(ctx, caseId, entries, options.asOf ?? null, options.known);
  // A moved deadline's time on the reader's own clock (wave 7, review S11).
  const timeFormat = reader ? await readerTimeFormat(ctx.tx, reader) : undefined;
  return entries.map((entry) => {
    const { definition, catalog } = at(entry);
    const fields = catalog.historyNames(entry);
    const sentence = historySentence(
      { ...entry, ...fields, detail: HistoryDetail.parse(entry.detail) },
      {
        ...names,
        ...(timeFormat ? { timeFormat } : {}),
        requirements: catalog.names(),
        milestones: Object.fromEntries((definition?.milestones ?? []).map((m) => [m.id, m.name])),
      },
      reader,
    );
    return { ...entry, ...fields, client_name: names.clients?.[entry.channel] ?? null, sentence };
  });
}

/** How `actorId` reads times, "24h" or "12h"; none for an Actor who is not a Member. */
async function readerTimeFormat(tx: Tx, actorId: string): Promise<"24h" | "12h" | undefined> {
  const found = await one<{ time_format: "24h" | "12h" }>(
    tx,
    sql`SELECT time_format FROM members WHERE actor_id = ${actorId}`,
  );
  return found?.time_format;
}

/**
 * What changed on a Case after the version a client saw, as a conflict tells it: the sentences of
 * the latest entries after `sequence`, at most `CONFLICT_CHANGES_LIMIT`, oldest first, addressed to
 * the reader.
 */
export async function changesSince(
  ctx: Pick<OperationContext, "tx" | "permissions">,
  loaded: Pick<LoadedCase, "row" | "state">,
  sequence: number,
  reader: string,
): Promise<string[]> {
  const latest = await rows<SentenceRow>(
    ctx.tx,
    sql`SELECT ${historyColumns} FROM case_history h LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id
         WHERE h.case_id = ${loaded.row.id} AND h.sequence > ${sequence}
         ORDER BY h.sequence DESC LIMIT ${CONFLICT_CHANGES_LIMIT}`,
  );
  const named = await withHistorySentences(ctx, loaded.row.id, latest.reverse(), reader, {
    known: { versionId: loaded.row.process_version_id, state: loaded.state },
  });
  return named.map((e) => e.sentence);
}

/** The names the entries' sentences read beside the Requirements and Milestones. */
async function sentenceNames(
  ctx: Pick<OperationContext, "tx" | "permissions">,
  caseId: string,
  entries: readonly SentenceRow[],
  asOf: Date | null,
  known: Known | undefined,
): Promise<Omit<HistoryNames, "requirements" | "milestones">> {
  const { tx } = ctx;
  const details = entries.map((e) => HistoryDetail.parse(e.detail));
  const present = <V>(values: (V | null | undefined)[]): V[] => [
    ...new Set(values.filter((v): v is V => v !== null && v !== undefined)),
  ];
  const actors =
    known?.state.names.actors ??
    (await actorNames(
      tx,
      present([
        ...entries.flatMap((e) => [e.actor_id, e.on_behalf_of_actor_id]),
        ...details.flatMap(sentenceActorIds),
      ]),
    ));
  const decisions = present(entries.map((e) => e.decision_id));
  const outcomes = decisions.length
    ? await rows<{ id: string; outcome: string }>(
        tx,
        sql`SELECT id, outcome FROM decisions WHERE id = ANY(${uuidArray(decisions)})`,
      )
    : [];
  const evidenceIds = present(entries.flatMap((e) => e.evidence_ids));
  const evidence = evidenceIds.length
    ? await rows<{
        id: string;
        document_name: string | null;
        version_number: number | null;
        form_name: string | null;
      }>(tx, sql`${evidenceItemSelect(ctx, null)} WHERE e.id = ANY(${uuidArray(evidenceIds)})`)
    : [];
  const valueIds = present(entries.map((e) => e.attribute_value_id));
  const values = valueIds.length
    ? await rows<{
        id: string;
        slug: string;
        type: string;
        config: Record<string, unknown>;
        value: unknown;
      }>(
        tx,
        // The row an entry names and every row written with it, so a list reads whole.
        sql`SELECT f.id, a.slug, a.type, a.config, jsonb_agg(v.value ORDER BY v.ordinal) AS value
              FROM attribute_values f JOIN attributes a ON a.id = f.attribute_id
              JOIN attribute_values v ON v.attribute_id = f.attribute_id AND v.case_id = f.case_id AND (v.id = f.id OR v.history_id = f.history_id)
             WHERE f.id = ANY(${uuidArray(valueIds)}) GROUP BY f.id, a.slug, a.type, a.config`,
      )
    : [];
  // Money is exact in a decision's sentence (I18-2), whatever places its Attribute shows.
  const textOf = await valueTexter(tx, values, asOf, "money");
  const slugs = present([
    ...details.flatMap((d) => d.changed_attributes ?? []),
    ...values.map((v) => v.slug),
  ]);
  const attributes = slugs.length
    ? await rows<{ slug: string; name: string }>(
        tx,
        sql`SELECT a.slug, a.name FROM attributes a JOIN cases c ON c.id = ${caseId} JOIN processes p ON p.id = c.process_id
             WHERE a.slug = ANY(${textArray(slugs)}) AND (a.process_id = p.id OR a.object_id = p.object_id)`,
      )
    : [];
  // The case calendar's zone, which a moved deadline's time is named in (wave 7, CMP-3).
  const zone =
    known?.state.calendar?.timeZone ??
    (
      await rows<{ zone: string | null }>(
        tx,
        sql`SELECT calendar->>'timeZone' AS zone FROM cases WHERE id = ${caseId}`,
      )
    )[0]?.zone ??
    undefined;
  const clients = await clientNames(
    tx,
    entries.map((e) => e.channel),
  );
  const versions = await rows<{ id: string; name: string; version_number: number }>(
    tx,
    sql`SELECT pv.id, p.name, pv.version_number FROM process_versions pv JOIN processes p ON p.id = pv.process_id
         WHERE pv.id = ANY(${uuidArray(present(entries.map((e) => e.process_version_id)))})`,
  );
  return {
    actors,
    attributes: Object.fromEntries(attributes.map((a) => [a.slug, a.name])),
    outcomes: Object.fromEntries(outcomes.map((d) => [d.id, d.outcome])),
    evidence: Object.fromEntries(
      evidence.flatMap((e) => {
        const label = historyLabels.evidence(e);
        return label ? [[e.id, label]] : [];
      }),
    ),
    values: Object.fromEntries(
      values.map((v) => [v.id, { attribute: v.slug, value: historyValueText(textOf(v, v.value)) }]),
    ),
    processVersions: Object.fromEntries(
      versions.map((v) => [v.id, historyLabels.version(v.name, v.version_number)]),
    ),
    ...(zone ? { timeZone: zone } : {}),
    clients: Object.fromEntries(clients),
  };
}

/** A value as a history sentence reads it; an empty one was cleared. */
export const historyValueText = (text: string): string | null => text || null;
