import { describe, expect, it } from "vitest";
import { answerAt, CHECKED_AT_2026_10_11, changeModules, requestAt } from "./api-changes.ts";
import { apiVersions } from "./api-versions.ts";

// Each change module's round trip (ADR 0015, section 11): the current answer converted back holds
// only what the earlier API version's shape allows.

/** The InboxGroupKey a 2026-10-11 caller knows. */
const OLD_KEY = /^(case|notice):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id = "0190a000-0000-7000-8000-000000000001";
const reminders = `reminders:${id}`;
const caseKey = `case:${id}`;

describe("the automatic reminders' group (2026-10-21)", () => {
  it("leaves the group out of list-inbox for a caller pinned to 2026-10-11, and its count", () => {
    const now = { items: [{ id: reminders }, { id: caseKey }], next_cursor: null, total: 2 };
    const back = answerAt("list-inbox", now, "2026-10-11");
    expect(back).toEqual({ items: [{ id: caseKey }], next_cursor: null, total: 1 });
    for (const row of back.items as { id: string }[]) expect(row.id).toMatch(OLD_KEY);
    // At its own version or later, the answer is as it is.
    expect(answerAt("list-inbox", now, "2026-10-21")).toBe(now);
  });

  it("leaves it out of the change feed's rows and tombstones, and of a write's groups", () => {
    const delta = {
      rows: [
        { model: "inbox", id: reminders, data: {} },
        { model: "inbox", id: caseKey, data: {} },
        { model: "case", id, data: {} },
      ],
      tombstones: [{ model: "inbox", id: reminders }],
    };
    expect(answerAt("get-sync-delta", delta, "2026-10-11")).toEqual({
      rows: [
        { model: "inbox", id: caseKey, data: {} },
        { model: "case", id, data: {} },
      ],
      tombstones: [],
    });
    const written = { groups: [{ group_key: reminders }, { group_key: caseKey }] };
    expect(answerAt("mark-all-inbox-read", written, "2026-10-11")).toEqual({
      groups: [{ group_key: caseKey }],
    });
  });

  it("touches no other operation, and marks its API version as breaking", () => {
    const body = { items: [{ id: reminders }] };
    expect(answerAt("list-cases", body, "2026-10-11")).toBe(body);
    for (const m of changeModules)
      expect(apiVersions.find((v) => v.version === m.date)?.breaking).toBe(true);
  });
});

describe("a webhook's chosen events (2026-10-21)", () => {
  it("serves a caller pinned to 2026-10-11 an empty list as before: every event", () => {
    expect(requestAt("create-webhook", { url: "u", events: [] }, "2026-10-11")).toEqual({
      url: "u",
    });
    const updated = requestAt("update-webhook", { webhook_id: "w", events: [] }, "2026-10-11");
    expect(updated.events).toContain("case.ended");
    expect(updated.events).not.toContain("draft.changed");
  });

  it("leaves a chosen list, a current caller, and every other operation alone", () => {
    const chosen = { url: "u", events: ["case.ended"] };
    expect(requestAt("create-webhook", chosen, "2026-10-11")).toBe(chosen);
    const empty = { url: "u", events: [] };
    expect(requestAt("create-webhook", empty, "2026-10-21")).toBe(empty);
    expect(requestAt("list-cases", empty, "2026-10-11")).toBe(empty);
  });
});

describe("a document a requirement takes optionally (2026-10-21)", () => {
  const definition = (documents: { type: string; min?: number }[], kept?: unknown[]) => ({
    requirements: [
      { id: "documents", requires: { documents, ...(kept ? { optional_documents: kept } : {}) } },
    ],
  });
  const now = {
    current_version: {
      definition: definition([{ type: "quote" }, { type: "justification", min: 0 }]),
    },
  };

  it("serves a 2026-10-11 caller only required documents, the optional ones kept beside them", () => {
    const back = answerAt("get-process", now, "2026-10-11");
    expect(back).toEqual({
      current_version: {
        definition: definition([{ type: "quote" }], [{ type: "justification", min: 0 }]),
      },
    });
    // Every document it reads as asked has the minimum a 2026-10-11 client reads (at least 1).
    const read = back.current_version as { definition: ReturnType<typeof definition> };
    for (const d of read.definition.requirements[0]?.requires.documents ?? [])
      expect(d.min ?? 1).toBeGreaterThanOrEqual(1);
    expect(answerAt("get-process", now, "2026-10-21")).toBe(now);
  });

  it("brings them forward again on a save, so a read and a save at 2026-10-11 lose nothing", () => {
    const read = answerAt("get-process", now, "2026-10-11").current_version as {
      definition: unknown;
    };
    const saved = requestAt(
      "save-process-version",
      { process_id: "p", definition: read.definition },
      "2026-10-11",
    );
    expect(saved).toEqual({ process_id: "p", definition: now.current_version.definition });
    // A current caller's body is as it is.
    const current = { process_id: "p", definition: now.current_version.definition };
    expect(requestAt("save-process-version", current, "2026-10-21")).toBe(current);
  });

  it("keeps a list named documents that is not a requirement's", () => {
    const other = { documents: ["a", "b"], min: 0 };
    expect(answerAt("get-case-history", other, "2026-10-11")).toEqual(other);
  });
});

describe("email and phone values checked (2026-10-21)", () => {
  it("marks a 2026-10-11 caller's write with that version's checks, out of reach of JSON", () => {
    const input = { object_id: "o", values: { email: ["anything"] } };
    const converted = requestAt("create-record", input, "2026-10-11");
    expect(converted[CHECKED_AT_2026_10_11 as unknown as string]).toBe(true);
    expect(JSON.parse(JSON.stringify(converted))).toEqual(input);
  });

  it("leaves a current caller and the answer alone", () => {
    const input = { object_id: "o", values: {} };
    expect(requestAt("create-record", input, "2026-10-21")).toBe(input);
    const body = { id: "r" };
    expect(answerAt("create-record", body, "2026-10-11")).toEqual(body);
  });
});
