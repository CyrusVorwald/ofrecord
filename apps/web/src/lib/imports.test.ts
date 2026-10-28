import { describe, expect, it } from "vitest";
import {
  applyLabel,
  decodeSpreadsheet,
  doneSentence,
  type ImportJob,
  matchSentence,
  mayUndo,
  missingRequired,
  planSentence,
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
    },
    {
      slug: "code",
      name: "Code",
      type: "text",
      is_required: false,
      is_unique: true,
      not_importable: null,
    },
  ],
  match_attribute: null,
  counts: { create: 0, update: 0, skip: 0 },
  rows: [],
  created_at: "2026-10-22T12:00:00Z",
  created_by_actor_id: "a",
  applied_at: null,
  applied_by_actor_id: null,
  undo_until: null,
  undone_at: null,
  undone_by_actor_id: null,
  values: [],
  value_totals: [],
  kept: null,
  ...patch,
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
    const columns = [{ name: "Code", samples: [], attribute: "code", currency_of: null }];
    expect(missingRequired(job({ columns }), names)).toBe(
      "Choose a column for Name. Every new vendor needs one.",
    );
    const named = [...columns, { name: "Name", samples: [], attribute: "name", currency_of: null }];
    expect(missingRequired(job({ columns: named }), names)).toBeNull();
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
