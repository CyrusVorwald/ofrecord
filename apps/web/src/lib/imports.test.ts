import { describe, expect, it } from "vitest";
import {
  applyLabel,
  decodeSpreadsheet,
  doneSentence,
  type ImportJob,
  importSummary,
  matchChoices,
  matchSentence,
  mayUndo,
  missingRequired,
  planSentence,
  undoAsks,
  undoConsequence,
} from "./imports";

const names = { one: "Vendor", many: "Vendors" };
const job = (patch: Partial<ImportJob> = {}): ImportJob => ({
  id: "i",
  project_id: "p",
  object_id: "o",
  file_name: "vendors.csv",
  status: "draft",
  row_count: 3,
  columns: [],
  attributes: [
    {
      slug: "name",
      name: "Name",
      type: "text",
      is_required: true,
      is_unique: false,
      not_importable: null,
      parts: [],
    },
    {
      slug: "code",
      name: "Code",
      type: "text",
      is_required: false,
      is_unique: true,
      not_importable: null,
      parts: [],
    },
  ],
  match_attribute: null,
  match_by: null,
  on_match: "skip",
  plan_version: 0,
  possible_duplicates: null,
  counts: { create: 0, update: 0, skip: 0, left_empty: 0 },
  rows: [],
  created_at: "2026-10-22T12:00:00Z",
  created_by_actor_id: "a",
  applied_at: null,
  applied_by_actor_id: null,
  undo_until: null,
  undone_at: null,
  undone_by_actor_id: null,
  discarded_at: null,
  discarded_by_actor_id: null,
  applying_at: null,
  apply_error: null,
  undoing_at: null,
  undo_error: null,
  values: [],
  value_totals: [],
  kept: null,
  defaults_left_out: [],
  too_large: null,
  ...patch,
});

describe("an import's list and its Undo (records-lists RL-6)", () => {
  const summary = {
    id: "i",
    file_name: "vendors.csv",
    row_count: 3,
    created_at: "2026-10-22T12:00:00Z",
    created_by_actor_id: "a",
    applied_at: null,
    applied_by_actor_id: null,
    undo_until: null,
    undone_at: null,
    undone_by_actor_id: null,
    applying_at: null,
    undoing_at: null,
    project_id: null,
  };
  it("says what each import did, with its rows, as Attio and HubSpot count one (review N5)", () => {
    expect(importSummary({ ...summary, status: "draft", counts: null })).toBe(
      "Not imported · 3 rows",
    );
    expect(
      importSummary({
        ...summary,
        status: "draft",
        counts: null,
        applying_at: "2026-10-28T12:00:00Z",
      }),
    ).toBe("Importing · 3 rows");
    const counts = { create: 2, update: 1, skip: 1 };
    expect(importSummary({ ...summary, status: "applied", counts })).toBe(
      "2 created · 1 updated · 1 skipped · 3 rows",
    );
    expect(importSummary({ ...summary, status: "undone", counts })).toBe(
      "Undone: 2 created and 1 updated taken back · 3 rows",
    );
  });

  it("says the choice for rows matched by name for one or several (review S9)", () => {
    expect(matchChoices(1, names).map(([, label]) => label)).toEqual([
      "Skip it",
      "Update the vendor",
      "Create anyway",
    ]);
    expect(matchChoices(2, names).map(([, label]) => label)).toEqual([
      "Skip them",
      "Update the vendors",
      "Create anyway",
    ]);
  });

  it("asks before an Undo of more than 15 records, saying what it does", () => {
    expect(undoAsks({ create: 15, update: 0, skip: 9 })).toBe(false);
    expect(undoAsks({ create: 15, update: 1, skip: 0 })).toBe(true);
    expect(undoAsks(null)).toBe(false);
    expect(undoConsequence({ create: 18, update: 0, skip: 0 }, names)).toBe(
      "The 18 vendors it created are archived. Any vendors someone changed since are kept.",
    );
    expect(undoConsequence({ create: 0, update: 1, skip: 0 }, names)).toBe(
      "The values it changed on 1 vendor are put back. Any vendors someone changed since are kept.",
    );
  });
});

describe("an import's sentences", () => {
  it("count the plan as Attio's preview does, naming the object once and no part that counts nothing", () => {
    expect(planSentence({ create: 196, update: 3, skip: 1 }, names)).toBe(
      "196 vendors will be created · 3 will be updated · 1 will be skipped",
    );
    expect(planSentence({ create: 1, update: 0, skip: 0 }, names)).toBe("1 vendor will be created");
    expect(planSentence({ create: 0, update: 2, skip: 1 }, names)).toBe(
      "2 vendors will be updated · 1 will be skipped",
    );
    expect(planSentence({ create: 0, update: 0, skip: 4 }, names)).toBe(
      "4 vendors will be skipped",
    );
    expect(planSentence({ create: 0, update: 0, skip: 0 }, names)).toBe(
      "0 vendors will be created",
    );
    expect(doneSentence({ create: 1200, update: 0, skip: 2 })).toBe("1,200 created · 2 skipped");
    expect(applyLabel({ create: 196, update: 3, skip: 1 }, names)).toBe("Import 199 vendors");
  });

  it("say how a row finds the record it updates, or what to map for it to", () => {
    expect(matchSentence(job({ match_attribute: "code" }), names)).toBe(
      "A row updates the vendor with the same Code.",
    );
    expect(matchSentence(job(), names)).toBe(
      "Every row makes a new vendor. Choose a column for Code to update vendors that have it.",
    );
    expect(matchSentence(job({ attributes: [] }), names)).toBe("Every row makes a new vendor.");
  });

  it("name a required attribute no column fills", () => {
    const column = (name: string, attribute: string) => ({
      name,
      samples: [],
      attribute,
      currency_of: null,
      auto_mapped: false,
    });
    const columns = [column("Code", "code")];
    expect(missingRequired(job({ columns }), names)).toBe(
      "Choose a column for Name. Every new vendor needs one.",
    );
    expect(
      missingRequired(job({ columns: [...columns, column("Name", "name")] }), names),
    ).toBeNull();
    // A part of a required address fills it (records-lists 6.6).
    const site = {
      ...(job().attributes[0] as ImportJob["attributes"][number]),
      slug: "site",
      name: "Site",
      type: "location" as const,
    };
    expect(
      missingRequired(job({ attributes: [site], columns: [column("City", "site.city")] }), names),
    ).toBeNull();
  });

  it("offer Undo only while the window is open", () => {
    const applied = job({ status: "applied", undo_until: "2026-10-22T12:10:00Z" });
    expect(mayUndo(applied, new Date("2026-10-22T12:09:59Z"))).toBe(true);
    expect(mayUndo(applied, new Date("2026-10-22T12:10:00Z"))).toBe(false);
    expect(
      mayUndo(job({ status: "undone", undo_until: "2026-10-22T12:10:00Z" }), new Date(0)),
    ).toBe(false);
  });
});

describe("reading a spreadsheet's bytes", () => {
  const bytes = (...b: number[]) => new Uint8Array(b).buffer;
  it("reads UTF-8, UTF-16 by its mark, and Windows-1252 where the bytes are not UTF-8", () => {
    expect(decodeSpreadsheet(new TextEncoder().encode("Café").buffer as ArrayBuffer)).toBe("Café");
    // Excel's "CSV (Comma delimited)" on Windows: é is 0xE9.
    expect(decodeSpreadsheet(bytes(0x43, 0x61, 0x66, 0xe9))).toBe("Café");
    expect(decodeSpreadsheet(bytes(0xff, 0xfe, 0x41, 0x00))).toBe("A");
  });
});
