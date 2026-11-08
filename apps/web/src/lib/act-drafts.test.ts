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
    expect(draftLabel({ drafted_via: "mcp:claude", drafted_by: "Claude", edited: false })).toBe(
      "Drafted in Claude",
    );
    expect(draftLabel({ drafted_via: "mcp:claude", drafted_by: "Claude", edited: true })).toBe(
      "Drafted in Claude, edited by you",
    );
    expect(
      draftLabel({ drafted_via: "assistant", drafted_by: "the assistant", edited: true }),
    ).toBe("Drafted by the assistant, edited by you");
  });

  it("words a Draft by its channel, not its display name", () => {
    expect(
      draftLabel({ drafted_via: "assistant", drafted_by: "The assistant", edited: false }),
    ).toBe("Drafted by The assistant");
    expect(
      draftLabel({ drafted_via: "mcp:claude-code", drafted_by: "Claude Code", edited: false }),
    ).toBe("Drafted in Claude Code");
  });
});

describe("the Draft page's heading and button", () => {
  it("reads the server's words, counting a record's ticked values on its button", () => {
    expect(draftTitle({ title: "New page: Case brief" })).toBe("New page: Case brief");
    expect(draftTitle({})).toBe("Draft");
    expect(sendLabel({ fields: [field({})], act: "Create page" }, 1)).toBe("Create page");
    expect(sendLabel({ fields: [field({})] }, 1)).toBe("Send");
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
    expect(sendLabel({ fields: draft.fields }, 1)).toBe("Update 1 value");
    expect(sendLabel({ fields: draft.fields }, 2)).toBe("Update 2 values");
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
