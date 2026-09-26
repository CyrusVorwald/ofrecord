import { type HistoryNameFields, historyNameFields } from "@ofrecord/engine";
import { HistoryDetail, ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { RequirementCatalog } from "./catalog.ts";

/**
 * The names a history entry carries beside its ids (docs/audit-package.md, JSON): the Requirement's
 * name, the Requirements open after it, and the Milestones reached after it, all as the version in
 * force at the entry named them, with Requirements added to the Case by their own spec. The engine
 * computes them; the command that writes an entry and every read of it call it through here, so the
 * event payload and the read agree.
 */
export { type HistoryNameFields, historyNameFields };

type NamedEntry = Parameters<typeof historyNameFields>[2];

/**
 * Adds the name fields to history rows of one Case read from the table: each entry is named by the
 * definition of its own Process version and the specs added by that entry or an earlier one.
 */
export async function withHistoryNames<
  T extends NamedEntry & { process_version_id: string; sequence: number },
>(tx: Tx, caseId: string, entries: T[]): Promise<(T & HistoryNameFields)[]> {
  if (entries.length === 0) return [];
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
  return entries.map((entry) => {
    const catalog = RequirementCatalog.of(
      definitions.get(entry.process_version_id),
      changes.filter((c) => c.sequence <= entry.sequence).flatMap((c) => c.changes),
    );
    return { ...entry, ...catalog.historyNames(entry) };
  });
}
