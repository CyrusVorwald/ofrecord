import { contextLinkModes } from "@ofrecord/schemas/context";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CONTEXT_LIMITS,
  type ContextCandidateShape,
  candidateProblems,
  caseMailboxAddress,
  casesAddressed,
  contextKey,
  excerptOf,
  linkBack,
  linkStep,
  mergeCandidates,
  outsideTextSentence,
  rankLeads,
  searchCoverage,
} from "./context.ts";

/** A property holds for every run fast-check makes, its counterexample reported otherwise. */
function holds<T extends unknown[]>(property: fc.IProperty<T>) {
  const run = fc.check(property);
  expect(run.failed, fc.defaultReportMessage(run) ?? "").toBe(false);
}

const thread = (over: Partial<ContextCandidateShape> = {}): ContextCandidateShape => ({
  kind: "chat_thread",
  externalId: "19:abc@thread.v2/1700000000000",
  url: "https://teams.microsoft.com/l/message/19:abc/1700000000000",
  title: "Second quote for the laptops",
  text: "Can we get a second quote before Friday?",
  author: { name: "Rowan Reviewer", address: "reviewer@example.com" },
  occurredAt: new Date("2026-10-01T10:00:00Z"),
  ...over,
});

describe("contextKey", () => {
  it("is one per app and id, trimmed, case kept", () => {
    expect(contextKey("teams", " 19:Ab ")).toBe("teams:19:Ab");
    expect(contextKey("teams", "19:Ab")).not.toBe(contextKey("teams", "19:ab"));
    expect(contextKey("teams", "x")).not.toBe(contextKey("slack", "x"));
  });

  it("is idempotent over trimming", () => {
    holds(
      fc.property(fc.string(), fc.string(), (source, id) => {
        expect(contextKey(source, id)).toBe(
          contextKey(source, contextKey(source, id).slice(source.length + 1)),
        );
      }),
    );
  });
});

describe("a link back", () => {
  it("is an https address alone (N-href)", () => {
    expect(linkBack("https://outlook.office.com/mail/id/1")).toBe(
      "https://outlook.office.com/mail/id/1",
    );
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,x",
      "http://a.example",
      "not a url",
      null,
    ])
      expect(linkBack(bad)).toBeNull();
  });
});

describe("candidateProblems", () => {
  it("accepts a whole candidate", () => {
    expect(candidateProblems(thread(), ["chat_thread", "meeting"])).toEqual([]);
    expect(candidateProblems(thread({ url: null, text: null }), ["chat_thread"])).toEqual([]);
  });

  it("names each problem by its field", () => {
    const paths = (c: ContextCandidateShape) =>
      candidateProblems(c, ["chat_thread"]).map((p) => p.path);
    expect(paths(thread({ kind: "mail_thread" }))).toEqual(["kind"]);
    expect(paths(thread({ externalId: "  " }))).toEqual(["externalId"]);
    expect(paths(thread({ url: "http://teams.example/x" }))).toEqual(["url"]);
    expect(paths(thread({ url: "javascript:alert(1)" }))).toEqual(["url"]);
    expect(paths(thread({ title: "" }))).toEqual(["title"]);
    expect(paths(thread({ title: "x".repeat(CONTEXT_LIMITS.title + 1) }))).toEqual(["title"]);
    expect(paths(thread({ text: "x".repeat(CONTEXT_LIMITS.text + 1) }))).toEqual(["text"]);
    expect(paths(thread({ author: { name: " ", address: null } }))).toEqual(["author.name"]);
    expect(paths(thread({ occurredAt: new Date("nope") }))).toEqual(["occurredAt"]);
  });

  it("never throws, whatever the strings", () => {
    holds(
      fc.property(fc.string(), fc.string(), fc.option(fc.string()), (id, title, url) => {
        candidateProblems(thread({ externalId: id, title, url }), ["chat_thread"]);
      }),
    );
  });
});

describe("excerptOf", () => {
  it("puts the text on one line and cuts it at a word", () => {
    expect(excerptOf("  Two\n\nquotes   please ")).toBe("Two quotes please");
    expect(excerptOf(null)).toBeNull();
    expect(excerptOf(" \n ")).toBeNull();
    expect(excerptOf("alpha beta gamma delta", 12)).toBe("alpha beta…");
  });

  it("is never longer than its limit", () => {
    holds(
      fc.property(fc.string({ maxLength: 2000 }), fc.integer({ min: 4, max: 400 }), (text, max) => {
        const e = excerptOf(text, max);
        expect(e === null || e.length <= max).toBe(true);
      }),
    );
  });
});

describe("mergeCandidates", () => {
  it("keeps the latest sight of each item", () => {
    const early = thread({ title: "early", occurredAt: new Date("2026-10-01T00:00:00Z") });
    const late = thread({ title: "late", occurredAt: new Date("2026-10-02T00:00:00Z") });
    const other = thread({ externalId: "other" });
    expect(mergeCandidates("teams", [early, other, late]).map((c) => c.title)).toEqual([
      "late",
      other.title,
    ]);
  });
});

describe("linkStep", () => {
  it("inserts, confirms, revives, and tells a person of a link already there", () => {
    expect(linkStep(undefined, "suggestion")).toBe("insert");
    expect(linkStep({ by: "suggestion", unlinked: false }, "person")).toBe("raise");
    expect(linkStep({ by: "suggestion", unlinked: false }, "rule")).toBe("raise");
    expect(linkStep({ by: "person", unlinked: false }, "person")).toBe("already");
    expect(linkStep({ by: "suggestion", unlinked: true }, "person")).toBe("revive");
  });

  it("never suggests again what was dismissed, nor relinks what a person unlinked", () => {
    expect(linkStep({ by: "suggestion", unlinked: true }, "suggestion")).toBe("keep");
    expect(linkStep({ by: "suggestion", unlinked: true }, "rule")).toBe("keep");
    expect(linkStep({ by: "person", unlinked: true }, "rule")).toBe("keep");
  });

  it("never lowers a link, and only a person revives one", () => {
    const mode = fc.constantFrom(...contextLinkModes);
    const rank = { suggestion: 0, rule: 1, person: 2 };
    holds(
      fc.property(mode, fc.boolean(), mode, (by, unlinked, incoming) => {
        const step = linkStep({ by, unlinked }, incoming);
        if (step === "raise") expect(rank[incoming]).toBeGreaterThan(rank[by]);
        if (step === "revive") expect(incoming).toBe("person");
        if (unlinked && incoming !== "person") expect(step).toBe("keep");
      }),
    );
  });
});

describe("the case mailbox", () => {
  const token = "0123456789abcdef";
  it("gives each case its own plus address, with its own token (SB-4)", () => {
    expect(caseMailboxAddress("cases@agency.gov", "purchasing", 3, token)).toBe(
      "cases+purchasing-3-0123456789abcdef@agency.gov",
    );
  });

  it("finds the cases an item's addresses name with their token, each once, and nothing else", () => {
    expect(
      casesAddressed("cases@agency.gov", [
        "Cases+Purchasing-3-0123456789ABCDEF@Agency.gov",
        "cases+purchasing-3-0123456789abcdef@agency.gov",
        "cases+fy-2026-12-fedcba9876543210@agency.gov",
        // A guess from the case number alone, with no token, or one too short.
        "cases+purchasing-3@agency.gov",
        "cases+purchasing-4-0123@agency.gov",
        "cases@agency.gov",
        "cases+purchasing-3-0123456789abcdef@other.gov",
        "other+purchasing-4-0123456789abcdef@agency.gov",
        "cases+purchasing-0-0123456789abcdef@agency.gov",
      ]),
    ).toEqual([
      { projectSlug: "purchasing", number: 3, token },
      { projectSlug: "fy-2026", number: 12, token: "fedcba9876543210" },
    ]);
  });
});

describe("a search's coverage note", () => {
  it("says what it searched as whom, and what it did not and why", () => {
    expect(
      searchCoverage({
        as: "Rowan Reviewer",
        searched: ["ofrecord", "outlook", "teams", "sharepoint"],
        notConnected: ["slack"],
        notAllowed: [],
        failed: [],
      }),
    ).toBe(
      "Searched OfRecord, Outlook, Microsoft Teams, and SharePoint as Rowan Reviewer; Slack not connected.",
    );
    expect(
      searchCoverage({
        as: "Ada Approver",
        searched: ["ofrecord", "outlook"],
        notConnected: [],
        notAllowed: ["sharepoint", "onedrive"],
        failed: ["teams"],
      }),
    ).toBe(
      "Searched OfRecord and Outlook as Ada Approver; SharePoint and OneDrive not allowed; Microsoft Teams did not answer.",
    );
  });
});

describe("the outside-text sentence", () => {
  it("is one sentence for every surface, said only when outside text was read", () => {
    expect(outsideTextSentence(true)).toBe(
      "It read text written outside your organization, so what it proposes waits for you.",
    );
    expect(outsideTextSentence(false)).toBeNull();
  });
});

describe("leads ranked across apps", () => {
  const now = new Date("2026-10-20T00:00:00Z");
  const lead = (title: string, excerpt: string | null, daysAgo: number, app: string) => ({
    title,
    excerpt,
    occurredAt: new Date(now.getTime() - daysAgo * 86_400_000),
    app,
  });
  it("puts the best match first whatever app it came from, then the newer", () => {
    const ranked = rankLeads(
      [
        lead("Lunch plans", "the retention review is late", 2, "outlook"),
        lead("Records retention review", null, 300, "outlook"),
        lead("Retention review notes", "Cedar and Pike", 1, "teams"),
        lead("Retention", null, 1, "sharepoint"),
      ],
      "retention review",
      now,
    );
    expect(ranked.map((l) => [l.title, l.app])).toEqual([
      ["Retention review notes", "teams"],
      ["Records retention review", "outlook"],
      ["Retention", "sharepoint"],
      ["Lunch plans", "outlook"],
    ]);
  });

  it("keeps the order the apps answered when nothing tells two apart", () => {
    const same = [lead("A", null, 1, "outlook"), lead("B", null, 1, "teams")];
    expect(rankLeads(same, "", now).map((l) => l.app)).toEqual(["outlook", "teams"]);
  });
});
