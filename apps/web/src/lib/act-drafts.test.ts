import { describe, expect, it } from "vitest";
import {
  audienceWords,
  type DraftDetail,
  type DraftSummary,
  draftLabel,
  draftLink,
  draftTitle,
  editedInput,
  isCaseCommand,
  respan,
  sendLabel,
  subjectName,
  subjectWords,
} from "./act-drafts";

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

describe("the Draft page's heading and button", () => {
  const subject = (fields: Partial<NonNullable<DraftDetail["subject"]>> = {}) => ({
    kind: "case" as const,
    id: "c",
    label: "Laptops for the field team",
    project_slug: "purchasing",
    case_number: 35,
    case_title: "Laptops for the field team",
    requirement_id: null,
    requirement_name: null,
    object_slug: null,
    ...fields,
  });
  const of = (operation: string, input: Record<string, unknown> = {}, more = {}) => ({
    operation,
    input,
    fields: [field({})],
    subject: subject(),
    ...more,
  });

  it("names what sending makes, and the act on its button", () => {
    const page = of("create-page", { title: " Case brief, 7 October 2026 " });
    expect([draftTitle(page), sendLabel(page, 1)]).toEqual([
      "New page: Case brief, 7 October 2026",
      "Create page",
    ]);
    const decide = of("decide", {}, { subject: subject({ requirement_name: "Approval" }) });
    expect([draftTitle(decide), sendLabel(decide, 1)]).toEqual(["Decision on Approval", "Decide"]);
    const comment = of("create-comment");
    expect([draftTitle(comment), sendLabel(comment, 1)]).toEqual(["New comment", "Post comment"]);
    const values = {
      ...of("update-record"),
      fields: [field({ field: "values.vendor" })],
      subject: subject({ kind: "record", label: "Northwind Traders" }),
    };
    expect(draftTitle(values)).toBe("Changes to Northwind Traders");
    const other = of("create-share");
    expect([draftTitle(other), sendLabel(other, 1)]).toEqual(["Draft", "Send"]);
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
    expect(sendLabel({ operation: "decide", fields: [] }, 0)).toBe("Decide");
  });
});

describe("where a Draft opens", () => {
  const subject = {
    kind: "case" as const,
    id: "c1",
    label: "Laptop refresh",
    project_slug: "purchasing",
    case_number: 4,
    case_title: "Laptop refresh",
    requirement_id: "approval",
    requirement_name: "Approval",
    object_slug: null,
  };
  const draft = (d: Partial<DraftSummary>) =>
    ({ id: "d1", operation: "decide", case_id: "c1", subject, ...d }) as DraftSummary;

  it("opens a decision in the case's own decision panel, prefilled", () => {
    expect(draftLink(draft({}))).toEqual({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug: "purchasing", caseId: "c1" },
      search: { requirement: "approval", draft: "d1" },
    });
  });

  it("opens every other act, and a decision whose case is out of sight, on its own page", () => {
    const own = { to: "/drafts/$draftId", params: { draftId: "d1" } };
    expect(draftLink(draft({ operation: "create-comment" }))).toEqual(own);
    expect(draftLink(draft({ subject: null }))).toEqual(own);
    expect(draftLink(draft({ subject: { ...subject, requirement_id: null } }))).toEqual(own);
  });
});

describe("what a Draft acts on, as its row names it", () => {
  it("names a record by its name and a case by its title", () => {
    expect(subjectName({ subject: null, confirmation: "Post the comment." })).toBe(
      "Post the comment.",
    );
    expect(
      subjectName({
        subject: { kind: "record", label: "Northwind Traders" } as DraftSummary["subject"],
        confirmation: "Change the record's values.",
      }),
    ).toBe("Northwind Traders");
  });
});

describe("what a Draft acts on, in words beside its act", () => {
  const caseSubject = {
    kind: "case" as const,
    id: "c1",
    label: "Laptop refresh",
    project_slug: "purchasing",
    case_number: 2,
    case_title: "Laptop refresh",
    requirement_id: null,
    requirement_name: null,
    object_slug: null,
  };
  it("names a case by its Project's key and number among several Projects, then its title", () => {
    expect(subjectWords(caseSubject, { key: "PUR" })).toBe("PUR Case 2 · Laptop refresh");
    expect(subjectWords(caseSubject, undefined)).toBe("Case 2 · Laptop refresh");
  });
  it("names a record by its name, and nothing when there is no subject", () => {
    expect(
      subjectWords(
        { ...caseSubject, kind: "record", case_number: null, label: "Northwind" },
        undefined,
      ),
    ).toBe("Northwind");
    expect(subjectWords(null, undefined)).toBe("");
  });
});

describe("who outside would see it", () => {
  it("joins the parties' names in words", () => {
    expect(audienceWords(["Ferncliff Housing Alliance"])).toBe("Ferncliff Housing Alliance");
    expect(audienceWords(["A", "B"])).toBe("A and B");
    expect(audienceWords(["A", "B", "C"])).toBe("A, B, and C");
  });
});

describe("which acts are reviewed against the case as it now stands", () => {
  it("rehearses a command on a case and nothing else", () => {
    expect(isCaseCommand("decide")).toBe(true);
    expect(isCaseCommand("close-case")).toBe(true);
    expect(isCaseCommand("create-comment")).toBe(false);
    expect(isCaseCommand("follow-case")).toBe(false);
  });
});
