import { describe, expect, it } from "vitest";
import { type DraftDetail, draftLabel, editedInput, respan, sendLabel } from "./act-drafts";

const field = (f: Partial<DraftDetail["fields"][number]>): DraftDetail["fields"][number] => ({
  field: "body",
  label: "Text",
  kind: "text",
  old: null,
  proposed: "x",
  value: "x",
  included: true,
  optional: false,
  ...f,
});

describe("a Draft's label", () => {
  it("names who drafted it, and that the reader edited it, in words", () => {
    expect(draftLabel({ drafted_by: "Claude", edited: false })).toBe("Drafted in Claude");
    expect(draftLabel({ drafted_by: "Claude", edited: true })).toBe(
      "Drafted in Claude, edited by you",
    );
    expect(draftLabel({ drafted_by: "the assistant", edited: true })).toBe(
      "Drafted by the assistant, edited by you",
    );
  });
});

describe("who wrote which part", () => {
  const model = (end: number) => [{ start: 0, end, by: "model" as const }];

  it("keeps the drafter's text and marks what the reader typed", () => {
    expect(respan("Fine.", "Fine by me.", model(5))).toEqual([
      { start: 0, end: 4, by: "model" },
      { start: 4, end: 10, by: "person" },
      { start: 10, end: 11, by: "model" },
    ]);
  });

  it("keeps a passage that is part each, and shifts what follows an edit", () => {
    const before = [
      { start: 0, end: 4, by: "model" as const },
      { start: 4, end: 7, by: "person" as const },
    ];
    expect(respan("Fine me", "Fine, me", before)).toEqual([
      { start: 0, end: 4, by: "model" },
      { start: 4, end: 8, by: "person" },
    ]);
  });

  it("leaves nothing when the text is cleared", () => {
    expect(respan("Fine.", "", model(5))).toEqual([]);
  });
});

describe("the reader's changes", () => {
  it("leaves unticked optional fields out and writes a record's ticked values", () => {
    const draft = {
      input: { record_id: "r", values: { vendor: "A", amount: "1" } },
      amended_input: null,
      fields: [
        field({ field: "values.vendor", value: "A", optional: true }),
        field({ field: "values.amount", value: "1", kind: "value", optional: true }),
      ],
    };
    expect(editedInput(draft, { "values.vendor": "B" }, new Set(["values.vendor"]))).toEqual({
      record_id: "r",
      values: { vendor: "B" },
    });
    expect(sendLabel({ operation: "update-record", fields: draft.fields }, 1)).toBe(
      "Update 1 value",
    );
    expect(sendLabel({ operation: "update-record", fields: draft.fields }, 2)).toBe(
      "Update 2 values",
    );
  });

  it("drops an unticked field and keeps the rest", () => {
    const draft = {
      input: { case_id: "c", body: "Hi", title: "T" },
      amended_input: null,
      fields: [field({ field: "body" }), field({ field: "title", optional: true, value: "T" })],
    };
    expect(editedInput(draft, { body: "Hello" }, new Set(["body"]))).toEqual({
      case_id: "c",
      body: "Hello",
    });
    expect(sendLabel({ operation: "create-comment", fields: draft.fields }, 1)).toBe("Send");
    expect(sendLabel({ operation: "decide", fields: [] }, 0)).toBe("Decide");
  });
});
