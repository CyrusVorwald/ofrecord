import { isWorkable } from "@ofrecord/engine";
import {
  HistoryDetail,
  ProcessDefinition,
  type Requirement,
  type RequirementStatus,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { byCodeUnit } from "../text.ts";

/**
 * The names a history entry carries beside its ids (docs/audit-package.md, JSON): the Requirement's
 * name, the Requirements open after it, and the Milestones reached after it, all as the version in
 * force at the entry named them, with Requirements added to the Case by their own spec. The command
 * that writes an entry and every read of it compute them here, so the event payload and the read
 * agree.
 */
export interface HistoryNameFields {
  requirement_name: string | null;
  open_requirements_after: string[];
  milestone_names_after: string[];
}

interface NamedEntry {
  requirement_id: string | null;
  requirement_statuses_after: Record<string, string>;
  milestones_after: string[];
}

/** Requirement specs a Case gained by `added` or lost by `removed`, the latest per id. */
export function specsOf(
  changes: readonly {
    kind: string;
    requirementId?: string | undefined;
    spec?: Requirement | undefined;
  }[],
) {
  const specs = new Map<string, Requirement>();
  for (const c of changes) {
    if ((c.kind === "added" || c.kind === "removed") && c.spec && c.requirementId)
      specs.set(c.requirementId, c.spec);
  }
  return specs;
}

export function historyNameFields(
  definition: ProcessDefinition,
  specs: ReadonlyMap<string, Requirement>,
  entry: NamedEntry,
): HistoryNameFields {
  const requirementName = (id: string): string =>
    definition.requirements.find((r) => r.id === id)?.name ?? specs.get(id)?.name ?? id;
  const milestoneName = (id: string): string =>
    definition.milestones.find((m) => m.id === id)?.name ?? id;
  return {
    requirement_name: entry.requirement_id === null ? null : requirementName(entry.requirement_id),
    open_requirements_after: Object.entries(entry.requirement_statuses_after)
      .filter(([, status]) => isWorkable(status as RequirementStatus))
      .map(([id]) => requirementName(id))
      .sort(byCodeUnit),
    milestone_names_after: entry.milestones_after.map(milestoneName),
  };
}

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
    const definition = definitions.get(entry.process_version_id);
    if (!definition)
      throw new Error("A history entry names a process version that is not visible.");
    const specs = specsOf(
      changes.filter((c) => c.sequence <= entry.sequence).flatMap((c) => c.changes),
    );
    return { ...entry, ...historyNameFields(definition, specs, entry) };
  });
}
