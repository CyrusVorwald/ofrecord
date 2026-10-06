import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as stored from "@ofrecord/db/schema";
import * as schemas from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { attributeTypeNames as ruledAttributeTypes } from "./records/values.ts";

/**
 * Closed lists a contract names are copied into packages/schemas, which imports no workspace
 * package. Each copy is bound here to its origin, the column's list in the database schema or the
 * service's own rules, by one test each; a list packages/schemas owns is named below with its
 * reason. A scan of packages/schemas finds every exported list, so a new one is bound or named.
 */
const same = (copy: readonly string[], origin: readonly string[]) => () =>
  expect([...copy]).toEqual([...origin]);

/** A copy that names fewer values than its origin, for the reason given. */
const within = (copy: readonly string[], origin: readonly string[]) => () => {
  for (const value of copy) expect(origin).toContain(value);
};

const bindings: Record<string, () => void> = {
  actorKinds: same(schemas.actorKinds, stored.actorKinds),
  assignmentStatuses: same(schemas.assignmentStatuses, stored.assignmentStatuses),
  attributeOwnerKinds: same(schemas.attributeOwnerKinds, stored.attributeOwnerKinds),
  // The column's order fixes its check constraint; the contract's is the picker's.
  attributeTypeNames: () => {
    same(schemas.attributeTypeNames, ruledAttributeTypes)();
    expect([...schemas.attributeTypeNames].sort()).toEqual([...stored.attributeTypes].sort());
  },
  auditPackageFormats: same(schemas.auditPackageFormats, stored.auditPackageFormats),
  auditPackageStatuses: same(schemas.auditPackageStatuses, stored.auditPackageStatuses),
  // `strict` enforcement is Phase 2: the column allows it, no Phase 1 definition may name it.
  enforcements: within(schemas.enforcements, stored.enforcements),
  evidenceKinds: same(schemas.evidenceKinds, stored.evidenceKinds),
  finalStates: same(schemas.finalStates, stored.finalStates),
  historyCommands: same(schemas.historyCommands, stored.commands),
  memberStatuses: same(schemas.memberStatuses, stored.memberStatuses),
  // Vetoes and conditional approval are Phase 2: the column allows them, no Phase 1 outcome names one.
  outcomeEffects: within(schemas.outcomeEffects, stored.outcomeEffects),
  renditionKinds: same(schemas.renditionKinds, stored.renditionKinds),
  requirementKinds: same(schemas.requirementKinds, stored.requirementKinds),
  requirementOrigins: same(schemas.requirementOrigins, stored.requirementOrigins),
  // The column stores `blocked` and `ended` as `open` and `needs_reconfirmation` as `satisfied`
  // (the engine's `storedStatus`), so it holds the evaluation's statuses less those three.
  requirementStatuses: same(
    schemas.requirementStatuses.filter(
      (s) => s !== "blocked" && s !== "ended" && s !== "needs_reconfirmation",
    ),
    stored.requirementStatuses,
  ),
  versionStatuses: same(schemas.versionStatuses, stored.documentVersionStatuses),
  // Views of Records arrive with package 11: the column allows them, no Phase 1 operation saves one.
  viewTargets: within(schemas.viewTargets, stored.viewTargets),
};

/** Lists packages/schemas owns, with no copy elsewhere to drift from. */
const schemasOwned: Record<string, string> = {
  addressParts:
    "An address's parts in the order it is written, which the service and the web read; a value stores them as JSON.",
  assignmentSorts: "The orders list-assignments offers; nothing stores them.",
  authorities:
    "Written by the engine and read back as history; the column is free text the engine alone fills.",
  caseGroups: "How list-cases groups its rows; a View stores it as JSON under its own schema.",
  caseSorts: "The orders list-cases offers; a View stores one as JSON under its own schema.",
  caseStates: "finalStates, which is bound, with active first.",
  caseViewColumns: "A View's columns, stored as JSON under the View's own schema.",
  comparisons: "Part of the Process definition, stored as JSON under its own schema.",
  errorCodes:
    "The codes an error body carries; the service and the API type theirs by it, and nothing stores them.",
  eventTypes:
    "The events the stream announces; the service writes only these and the column is free text it alone fills.",
  findingLevels: "What verify reports; nothing stores them.",
  formFieldTypes: "Part of the Form schema, stored as JSON under its own schema.",
  impactEffects: "Part of the Process definition, stored as JSON under its own schema.",
  milestoneFinals: "Part of the Process definition; finalStates, which is bound, holds each.",
  numericAttributeTypes:
    "The attribute types a comparison may test; the engine and the process editor read this one list.",
  processFilters: "The View filters that name part of a Process; a View stores them as JSON.",
  refusalCodes:
    "The codes the engine and the service refuse with; the scan in refusal-codes.test.ts holds each to an operation, and nothing stores them.",
  sortDirections: "The directions a sorted list offers; nothing stores them.",
  stageStatuses: "What the evaluation reports; nothing stores them.",
  staleReasons: "What the engine's evidence standing reports; nothing stores them.",
};

describe("contract lists", () => {
  it.each(Object.keys(bindings).sort())("bind %s to its origin", (name) => {
    bindings[name]?.();
  });

  it("bind or name every closed list packages/schemas exports", () => {
    const src = join(import.meta.dirname, "../../schemas/src");
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return files(path);
        return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
      });
    // An exported tuple of strings: `export const x = ["a", ...] as const`.
    const lists = files(src).flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/export const (\w+)\s*=\s*\[([^\]]*)\]\s*as const/g)]
        .filter((m) => /"[^"]*"/.test(m[2] ?? ""))
        .map((m) => m[1] ?? ""),
    );
    expect(lists.length).toBeGreaterThan(20);
    const unaccounted = lists.filter((name) => !(name in bindings) && !(name in schemasOwned));
    expect(unaccounted).toEqual([]);
    // Every name listed here is still exported, so neither list outlives its list.
    expect(
      [...Object.keys(bindings), ...Object.keys(schemasOwned)].filter((n) => !lists.includes(n)),
    ).toEqual([]);
  });
});
