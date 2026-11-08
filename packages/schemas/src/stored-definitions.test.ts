import { describe, expect, it } from "vitest";
import { ProcessVersionRow } from "./contracts/processes.ts";
import { HistoryDetail } from "./history-detail.ts";
import { CHOICES_MAX, DEFINITION_LIST_MAX, IDS_MAX, TABLE_ROWS_MAX } from "./limits.ts";
import {
  ProcessDefinition,
  StoredProcessDefinition,
  StoredRequirement,
} from "./process-definition.ts";
import { readViewDefinition, VIEW_DEFINITION_SCHEMA_VERSION } from "./views.ts";

const ProcessVersionDefinition = ProcessVersionRow.shape.definition;

/** One more than `n` items. */
const over = (n: number) => Array.from({ length: n + 1 }, (_, i) => i);
const requirement = (i: number) => ({
  id: `r${i}`,
  name: `Requirement ${i}`,
  kind: "review",
  satisfiedBy: { any: true },
  assignment: { role: "reviewer" },
});
const definition = (parts: object = {}, first: object = {}) => ({
  schemaVersion: 2,
  name: "Stored",
  intake: "intake",
  requirements: [{ ...requirement(0), ...first }],
  milestones: [{ id: "done", name: "Done", requires: ["r0"] }],
  ...parts,
});
const table = (parts: object) => ({
  id: "t",
  name: "Table",
  inputs: [{ attribute: "amount" }],
  output: { name: "risk" },
  rules: [],
  ...parts,
});

/**
 * Definitions each past one list maximum a request has (runtime R5-1), as a version saved under a
 * larger limit, or a limit lowered later, leaves them in storage; by the path the request refuses.
 */
const pastCaps: [string, object][] = [
  ["requirements", definition({ requirements: over(DEFINITION_LIST_MAX).map(requirement) })],
  [
    "requirements.0.dependsOn",
    definition({}, { dependsOn: over(DEFINITION_LIST_MAX).map((i) => `r${i}`) }),
  ],
  [
    "requirements.0.assignment",
    definition({}, { assignment: { members: over(IDS_MAX).map((i) => `p${i}@example.com`) } }),
  ],
  [
    "requirements.0.appliesWhen",
    definition({}, { appliesWhen: { all: [{ attribute: "amount", is: over(CHOICES_MAX) }] } }),
  ],
  [
    "milestones.0.requires",
    definition({
      milestones: [
        { id: "done", name: "Done", requires: over(DEFINITION_LIST_MAX).map((i) => `r${i}`) },
      ],
    }),
  ],
  [
    "tables.0.rules",
    definition({
      tables: [table({ rules: over(TABLE_ROWS_MAX).map((i) => ({ when: [[i]], result: "x" })) })],
    }),
  ],
  [
    "impact.perRequirement",
    definition({
      impact: {
        perRequirement: Object.fromEntries(over(DEFINITION_LIST_MAX).map((i) => [`r${i}`, {}])),
      },
    }),
  ],
];

describe("stored data read without request maxima", () => {
  it.each(pastCaps)(
    "reads a stored definition past %s's maximum, which a request is refused",
    (path, stored) => {
      const asked = ProcessDefinition.safeParse(stored);
      expect(asked.error?.issues.map((i) => i.path.join("."))).toContain(path);
      expect(StoredProcessDefinition.safeParse(stored).error).toBeUndefined();
    },
  );

  it("reads a stored Requirement past its maximum", () => {
    const spec = { ...requirement(0), dependsOn: over(DEFINITION_LIST_MAX).map((i) => `r${i}`) };
    expect(StoredRequirement.parse(spec).dependsOn).toHaveLength(DEFINITION_LIST_MAX + 1);
  });

  it("keeps the depth limit on a stored definition, whose read must stay safe for the stack", () => {
    let deep: object = { attribute: "amount", is: "-" };
    for (let i = 0; i < 100; i++) deep = { not: deep };
    expect(StoredRequirement.safeParse({ ...requirement(0), appliesWhen: deep }).success).toBe(
      false,
    );
  });

  it("reads a stored View past the columns maximum", () => {
    const view = {
      sort: "created",
      direction: "desc",
      group: "none",
      columns: over(IDS_MAX).map(() => "stage"),
    };
    expect(readViewDefinition(VIEW_DEFINITION_SCHEMA_VERSION, view).columns).toHaveLength(
      IDS_MAX + 1,
    );
  });
});

// A Condition's steps are added with ids the engine derives, past the 64 an author gives (review 3).
describe("a stored step the engine derived", () => {
  const id = `${"a".repeat(64)}-condition-12-provide`;
  it("reads from a history entry's added change", () => {
    const spec = { ...requirement(0), id };
    const change = {
      kind: "added",
      requirementId: id,
      spec,
      sequence: 1,
      at: "2026-11-08T12:00:00.000Z",
      by: "y",
    };
    expect(HistoryDetail.safeParse({ changes: [change] }).error).toBeUndefined();
  });
  it("reads in a stored version's definition", () => {
    const stored = definition({ requirements: [{ ...requirement(0), id }] });
    expect(ProcessVersionDefinition.safeParse(stored).error).toBeUndefined();
  });
});
