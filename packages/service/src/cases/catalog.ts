import { type HistoryNameFields, historyNameFields } from "@ofrecord/engine";
import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";

/** A change as the history detail and the engine's state record it; only its spec is read here. */
interface SpecChange {
  kind: string;
  requirementId?: string | undefined;
  spec?: Requirement | undefined;
}

/**
 * The Requirements a Case knows, found by id in one way everywhere: the definition in force first,
 * then the spec a command added (or a removal recorded), the latest per id. Commands, projections,
 * the state loader, history names, the emailed pages, and the Audit package all read through it.
 */
export class RequirementCatalog {
  private readonly definition: ProcessDefinition | undefined;
  /** Specs a Case gained by `added` or lost by `removed`, the latest per id. */
  private readonly specs: ReadonlyMap<string, Requirement>;
  /** Specs a Case gained by `added`, the latest per id. */
  private readonly addedSpecs: ReadonlyMap<string, Requirement>;

  // Plain fields, not parameter properties: Node strips types and cannot rewrite those.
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
    const specs = new Map<string, Requirement>();
    const added = new Map<string, Requirement>();
    for (const c of changes) {
      if (!c.spec || !c.requirementId) continue;
      if (c.kind === "added" || c.kind === "removed") specs.set(c.requirementId, c.spec);
      if (c.kind === "added") added.set(c.requirementId, c.spec);
    }
    return new RequirementCatalog(definition, specs, added);
  }

  /** The Requirement with this id: the definition's, else the latest spec a change recorded. */
  spec(id: string): Requirement | undefined {
    return this.definition?.requirements.find((r) => r.id === id) ?? this.specs.get(id);
  }

  name(id: string): string | undefined {
    return this.spec(id)?.name;
  }

  /** The spec a change recorded for this id, whatever the definition says; for the stored row. */
  changedSpec(id: string): Requirement | undefined {
    return this.specs.get(id);
  }

  /** Requirements added by command with an inline spec that the definition lacks, the latest per id. */
  added(): Requirement[] {
    const ids = new Set(this.definition?.requirements.map((r) => r.id));
    return [...this.addedSpecs.values()].filter((r) => !ids.has(r.id));
  }

  /** Every Requirement the Case can have: the definition's, then those added by command. */
  all(): Requirement[] {
    return [...(this.definition?.requirements ?? []), ...this.added()];
  }

  /** Every id with a name: the definition's and those a change recorded. */
  names(): Record<string, string> {
    const ids = new Set([
      ...this.specs.keys(),
      ...(this.definition?.requirements.map((r) => r.id) ?? []),
    ]);
    return Object.fromEntries([...ids].map((id) => [id, this.name(id) ?? id]));
  }

  /** The names a history entry carries beside its ids, named by this catalog's definition and specs. */
  historyNames(entry: Parameters<typeof historyNameFields>[2]): HistoryNameFields {
    if (!this.definition)
      throw new Error("A history entry names a process version that is not visible.");
    return historyNameFields(this.definition, this.specs, entry);
  }
}
