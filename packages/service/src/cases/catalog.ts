import { type HistoryNameFields, historyNameFields, humanizeKey } from "@ofrecord/engine";
import {
  type ProcessDefinition,
  type Requirement,
  StoredProcessDefinition,
  StoredRequirement,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { one, type Tx } from "../session/index.ts";

/** A change as the history detail and the engine's state record it; only its spec is read here. */
interface SpecChange {
  kind: string;
  requirementId?: string | undefined;
  spec?: Requirement | undefined;
}

/**
 * The Requirements a Case knows, found by id in one way everywhere, as the engine finds them: the
 * spec a command added, the latest per id, then the definition in force, then the spec a removal
 * recorded. Commands, projections,
 * the state loader, history names, the emailed pages, and the Audit package all read through it.
 */
export class RequirementCatalog {
  private readonly definition: ProcessDefinition | undefined;
  /** Specs a Case gained by `added` or lost by `removed`, the latest per id. */
  private readonly specs: ReadonlyMap<string, Requirement>;
  /** Specs a Case gained by `added`, the latest per id. */
  private readonly addedSpecs: ReadonlyMap<string, Requirement>;

  private constructor(
    definition: ProcessDefinition | undefined,
    specs: ReadonlyMap<string, Requirement>,
    addedSpecs: ReadonlyMap<string, Requirement>,
  ) {
    this.definition = definition;
    this.specs = specs;
    this.addedSpecs = addedSpecs;
  }

  static of(
    definition: ProcessDefinition | undefined,
    changes: readonly SpecChange[],
  ): RequirementCatalog {
    return RequirementCatalog.growing()(definition, changes);
  }

  /**
   * A catalog that grows entry by entry, for a history read in order: each call adds that entry's
   * changes to the ones before and answers the catalog under the entry's definition, reading no
   * change twice. Every catalog it answers shares the growing specs, so each is read at once.
   */
  static growing(): (
    definition: ProcessDefinition | undefined,
    changes: readonly SpecChange[],
  ) => RequirementCatalog {
    const specs = new Map<string, Requirement>();
    const added = new Map<string, Requirement>();
    return (definition, changes) => {
      for (const c of changes) {
        if (!c.spec || !c.requirementId) continue;
        if (c.kind === "added" || c.kind === "removed") specs.set(c.requirementId, c.spec);
        if (c.kind === "added") added.set(c.requirementId, c.spec);
      }
      return new RequirementCatalog(definition, specs, added);
    };
  }

  spec(id: string): Requirement | undefined {
    return (
      this.addedSpecs.get(id) ??
      this.definition?.requirements.find((r) => r.id === id) ??
      this.specs.get(id)
    );
  }

  name(id: string): string | undefined {
    return this.spec(id)?.name;
  }

  /**
   * A Requirement's name as every list shows it (wave 7): as this catalog names it, else its id made
   * readable, never the raw id.
   */
  label(id: string): string {
    return this.name(id) ?? humanizeKey(id);
  }

  /** The spec a change recorded for this id, whatever the definition says; for the stored row. */
  changedSpec(id: string): Requirement | undefined {
    return this.specs.get(id);
  }

  /** Every Requirement the Case can have: the definition's, then those added by command that it lacks. */
  all(): Requirement[] {
    const defined = this.definition?.requirements ?? [];
    const ids = new Set(defined.map((r) => r.id));
    return [
      ...defined.map((r) => this.addedSpecs.get(r.id) ?? r),
      ...[...this.addedSpecs.values()].filter((r) => !ids.has(r.id)),
    ];
  }

  /** Every id with a name: the definition's and those a change recorded. */
  names(): Record<string, string> {
    const ids = new Set([
      ...this.specs.keys(),
      ...(this.definition?.requirements.map((r) => r.id) ?? []),
    ]);
    return Object.fromEntries([...ids].map((id) => [id, this.label(id)]));
  }

  /** The names a history entry carries beside its ids, named by this catalog's definition and specs. */
  historyNames(entry: Parameters<typeof historyNameFields>[2]): HistoryNameFields {
    if (!this.definition)
      throw new Error("A history entry names a process version that is not visible.");
    return historyNameFields(this.definition, this.specs, entry);
  }
}

/**
 * One Case Requirement's spec, read from its row and the Case's Process version: from the version's
 * definition, else the inline spec an `add-requirement` stored on `case_requirements.spec`.
 */
export async function loadRequirementSpec(
  tx: Tx,
  caseRequirementRowId: string,
): Promise<Requirement | undefined> {
  const found = await one<{ requirement_id: string; spec: unknown; definition: unknown }>(
    tx,
    sql`SELECT cr.requirement_id, cr.spec, pv.definition
          FROM case_requirements cr
          JOIN cases c ON c.id = cr.case_id
          JOIN process_versions pv ON pv.id = c.process_version_id
         WHERE cr.id = ${caseRequirementRowId}`,
  );
  if (!found) return undefined;
  const spec = found.spec == null ? undefined : StoredRequirement.parse(found.spec);
  const added = spec ? [{ kind: "added" as const, requirementId: spec.id, spec }] : [];
  return RequirementCatalog.of(StoredProcessDefinition.parse(found.definition), added).spec(
    found.requirement_id,
  );
}

/**
 * A Case Requirement's name as the case list reads it: as the evaluation stored it with the row,
 * else the catalog's `label`. cases/reads.ts, its one caller, is held; once it is free it calls
 * `stored ?? catalog.label(id)` and this goes.
 */
export const requirementNameOf = (
  stored: string | null,
  catalog: Pick<RequirementCatalog, "label">,
  id: string,
): string => stored ?? catalog.label(id);
