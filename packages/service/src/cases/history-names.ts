import {
  type HistoryNameFields,
  type HistoryNames,
  type HistorySentenceEntry,
  historyNameFields,
  historySentence,
} from "@ofrecord/engine";
import { CONFLICT_CHANGES_LIMIT, HistoryDetail, ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { optionsOf, valueText } from "../records/values.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { RequirementCatalog } from "./catalog.ts";
import { evidenceItemSelect } from "./evidence-items.ts";
import { historyColumns } from "./rows.ts";

/**
 * The names a history entry carries beside its ids (docs/audit-package.md, JSON): the Requirement's
 * name, the Requirements open after it, and the Milestones reached after it, all as the version in
 * force at the entry named them, with Requirements added to the Case by their own spec. The engine
 * computes them; the command that writes an entry and every read of it call it through here, so the
 * event payload and the read agree.
 */
export { type HistoryNameFields, historyNameFields };

type NamedEntry = Parameters<typeof historyNameFields>[2] & {
  process_version_id: string;
  sequence: number;
};

/** Each entry's catalog: the definition of its own version and the specs added by it or before. */
async function catalogs(tx: Tx, caseId: string, entries: readonly NamedEntry[]) {
  const last = Math.max(...entries.map((e) => e.sequence));
  const details = await rows<{ sequence: number; detail: unknown }>(
    tx,
    sql`SELECT sequence::int AS sequence, detail FROM case_history WHERE case_id = ${caseId} AND sequence <= ${last} ORDER BY sequence`,
  );
  const versionIds = [...new Set(entries.map((e) => e.process_version_id))];
  const versions = await rows<{ id: string; definition: unknown }>(
    tx,
    sql`SELECT id, definition FROM process_versions WHERE id = ANY(${uuidArray(versionIds)})`,
  );
  const definitions = new Map(versions.map((v) => [v.id, ProcessDefinition.parse(v.definition)]));
  const changes = details.map((d) => ({
    sequence: d.sequence,
    changes: HistoryDetail.parse(d.detail).changes,
  }));
  return (entry: NamedEntry) => {
    const definition = definitions.get(entry.process_version_id);
    return {
      definition,
      catalog: RequirementCatalog.of(
        definition,
        changes.filter((c) => c.sequence <= entry.sequence).flatMap((c) => c.changes),
      ),
    };
  };
}

/**
 * Adds the name fields to history rows of one Case read from the table: each entry is named by the
 * definition of its own Process version and the specs added by that entry or an earlier one.
 */
export async function withHistoryNames<T extends NamedEntry>(
  tx: Tx,
  caseId: string,
  entries: T[],
): Promise<(T & HistoryNameFields)[]> {
  if (entries.length === 0) return [];
  const at = await catalogs(tx, caseId, entries);
  return entries.map((entry) => ({ ...entry, ...at(entry).catalog.historyNames(entry) }));
}

type SentenceRow = NamedEntry &
  Omit<HistorySentenceEntry, keyof HistoryNameFields | "detail"> & { detail: unknown };

/**
 * History rows of one Case with their name fields and their sentence (docs/api-surface.md,
 * `get-case-history`), which calls `reader`, when given, "you". Actors, Attributes, Evidence, and
 * Process versions are named as they are today, as the Audit package names them, so a read as of
 * an instant prints the package's timeline.
 */
export async function withHistorySentences<T extends SentenceRow>(
  ctx: Pick<OperationContext, "tx" | "permissions">,
  caseId: string,
  entries: T[],
  reader: string | undefined,
): Promise<(T & HistoryNameFields & { sentence: string })[]> {
  if (entries.length === 0) return [];
  const at = await catalogs(ctx.tx, caseId, entries);
  const names = await sentenceNames(ctx, caseId, entries);
  return entries.map((entry) => {
    const { definition, catalog } = at(entry);
    const fields = catalog.historyNames(entry);
    const sentence = historySentence(
      { ...entry, ...fields, detail: HistoryDetail.parse(entry.detail) },
      {
        ...names,
        requirements: catalog.names(),
        milestones: Object.fromEntries((definition?.milestones ?? []).map((m) => [m.id, m.name])),
      },
      reader,
    );
    return { ...entry, ...fields, sentence };
  });
}

/**
 * What changed on a Case after the version a client saw, as a conflict tells it: the sentences of
 * the latest entries after `sequence`, at most `CONFLICT_CHANGES_LIMIT`, oldest first, addressed to
 * the reader.
 */
export async function changesSince(
  ctx: Pick<OperationContext, "tx" | "permissions">,
  caseId: string,
  sequence: number,
  reader: string,
): Promise<string[]> {
  const latest = await rows<SentenceRow>(
    ctx.tx,
    sql`SELECT ${historyColumns} FROM case_history h LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id
         WHERE h.case_id = ${caseId} AND h.sequence > ${sequence}
         ORDER BY h.sequence DESC LIMIT ${CONFLICT_CHANGES_LIMIT}`,
  );
  const named = await withHistorySentences(ctx, caseId, latest.reverse(), reader);
  return named.map((e) => e.sentence);
}

/** The names the entries' sentences read beside the Requirements and Milestones. */
async function sentenceNames(
  ctx: Pick<OperationContext, "tx" | "permissions">,
  caseId: string,
  entries: readonly SentenceRow[],
): Promise<Omit<HistoryNames, "requirements" | "milestones">> {
  const { tx } = ctx;
  const details = entries.map((e) => HistoryDetail.parse(e.detail));
  const present = <V>(values: (V | null | undefined)[]): V[] => [
    ...new Set(values.filter((v): v is V => v !== null && v !== undefined)),
  ];
  const actors = await rows<{ id: string; display_name: string }>(
    tx,
    sql`SELECT id, display_name FROM actors`,
  );
  const actorNames = Object.fromEntries(actors.map((a) => [a.id, a.display_name]));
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
        sql`SELECT v.id, a.slug, a.type, a.config, v.value FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
             WHERE v.id = ANY(${uuidArray(valueIds)})`,
      )
    : [];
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
  const versions = await rows<{ id: string; name: string; version_number: number }>(
    tx,
    sql`SELECT pv.id, p.name, pv.version_number FROM process_versions pv JOIN processes p ON p.id = pv.process_id
         WHERE pv.id = ANY(${uuidArray(present(entries.map((e) => e.process_version_id)))})`,
  );
  return {
    actors: actorNames,
    attributes: Object.fromEntries(attributes.map((a) => [a.slug, a.name])),
    outcomes: Object.fromEntries(outcomes.map((d) => [d.id, d.outcome])),
    evidence: Object.fromEntries(
      evidence.flatMap((e) => {
        const label = historyEvidenceLabel(e);
        return label ? [[e.id, label]] : [];
      }),
    ),
    values: Object.fromEntries(
      values.map((v) => [
        v.id,
        {
          attribute: v.slug,
          value: historyValueText(
            valueText(v.type, v.value, {
              options: optionsOf(v.config),
              actorName: (id) => actorNames[id] ?? "Someone",
            }),
          ),
        },
      ]),
    ),
    processVersions: Object.fromEntries(
      versions.map((v) => [v.id, `${v.name} version ${v.version_number}`]),
    ),
  };
}

/**
 * An Evidence item as a history sentence names it, the same in a read and in the Audit package:
 * "Quote version 2", "Purchase request intake response"; null for one the reader cannot see.
 */
export function historyEvidenceLabel(item: {
  document_name: string | null;
  version_number: number | null;
  form_name: string | null;
}): string | null {
  if (item.document_name !== null) return `${item.document_name} version ${item.version_number}`;
  return item.form_name === null ? null : `${item.form_name} response`;
}

/** A value as a history sentence reads it; an empty one was cleared. */
export const historyValueText = (text: string): string | null => text || null;
