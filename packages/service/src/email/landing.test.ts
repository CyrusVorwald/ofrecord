import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { participantHeading } from "../cases/summary.ts";
import { createHarness, decideByLink, type Harness, hasDatabase } from "../testing/harness.ts";
import {
  emailFile,
  type PartyFixture,
  partyFixture,
  REPORTS,
  REVIEW,
  submitReports,
} from "../testing/participants.ts";
import { blockedBy, shownChecklist, without } from "./landing.ts";

describe("shownChecklist", () => {
  const met = {
    kind: "evidence",
    met: true,
    sentence: "Everything it asks for is added.",
  } as const;
  const checks = { kind: "checks", met: false, sentence: "A check needs a look." } as const;

  it("counts only the lines it shows, so a met line is not 1 thing to look at", () => {
    expect(shownChecklist([met, checks], true)).toEqual({
      checklist: [met],
      checklistSummary: "Ready to decide.",
    });
    expect(shownChecklist([met, checks], false).checklistSummary).toBe(
      "1 thing to look at before you decide.",
    );
  });
});

describe("blockedBy", () => {
  const outcomes = [
    { name: "Accept", effect: "satisfies", rationaleRequired: false },
    { name: "Return", effect: "returns", rationaleRequired: true },
  ] as const;
  const missing = ["The single audit reporting package is missing."];

  it("keeps the satisfying Outcome where the page takes the file, saying to add it first", () => {
    expect(
      blockedBy([...outcomes], missing, {
        allowed: true,
        types: ["Single audit reporting package"],
      }),
    ).toEqual({
      sentence: "Add the single audit reporting package above, then Accept.",
      here: true,
    });
  });

  it("says what is missing where the page cannot take it, and nothing when nothing is", () => {
    expect(blockedBy([...outcomes], missing, { allowed: false, types: [] })).toEqual({
      sentence: "The single audit reporting package is missing.",
      here: false,
    });
    expect(blockedBy([...outcomes], [], { allowed: true, types: [] })).toBeUndefined();
    expect(blockedBy([outcomes[1]], missing, { allowed: true, types: [] })).toBeUndefined();
  });
});

describe("without", () => {
  const missing = ["The quote is missing.", "2 more justification documents are missing."];

  it("drops the missing sentences and the space that joined them", () => {
    expect(
      without(
        `Anyone with Finance can decide. ${missing.join(" ")} It is due on 3 May 2026.`,
        missing,
      ),
    ).toBe("Anyone with Finance can decide. It is due on 3 May 2026.");
    expect(without(`Anyone with Finance can decide. ${missing.join(" ")}`, missing)).toBe(
      "Anyone with Finance can decide.",
    );
    expect(without(`${missing.join(" ")} It is due on 3 May 2026.`, missing)).toBe(
      "It is due on 3 May 2026.",
    );
    expect(without(missing.join(" "), missing)).toBe("");
  });

  it("collapses the spaces left behind and any doubled in the explanation, and trims", () => {
    expect(
      without(
        `  Anyone with Finance  can decide.  ${missing[0]}   It is due on 3 May 2026. ${missing[1]} `,
        missing,
      ),
    ).toBe("Anyone with Finance can decide. It is due on 3 May 2026.");
    expect(without("Anyone with Finance  can decide. ", [])).toBe(
      "Anyone with Finance can decide.",
    );
  });

  it("leaves an explanation with nothing missing, or without those sentences, as it is", () => {
    expect(without("Anyone with Finance can decide.", [])).toBe("Anyone with Finance can decide.");
    expect(without("Anyone with Finance can decide.", missing)).toBe(
      "Anyone with Finance can decide.",
    );
  });
});

/**
 * An External Participant's page is an allowlisted projection (2; docs/api-surface.md, Emailed
 * pages): against a Case rich in facts, comments, other Requirements, a Member's file of the type she
 * adds, a Return's asks of every kind, and a Condition a Member reasoned, the serialized view holds
 * none of what she may not read, and their used link names the Case and their Decision alone.
 */
describe.skipIf(!hasDatabase())("an External Participant's page", () => {
  let h: Harness;
  let f: PartyFixture;
  let caseId: string;
  /** What no part of the view may hold, whatever the view's shape. */
  const forbidden = [
    // Facts of the subaward.
    "120,000",
    "240,000",
    "30 June 2027",
    "1 June 2026",
    // A comment.
    "the board meets on Thursday",
    // Other Requirements, and the asks she cannot answer: a field and a Check.
    "Exclusion check",
    "Risk assessment",
    "Subaward agreement",
    "Agreement approval",
    "Amount obligated",
    "Covers the quarter",
    // Members but her inviter, and the label Members read her by.
    "Riley Requester",
    "Ada Approver",
    "of Ferncliff Housing Alliance",
  ];
  const holds = (view: unknown) => forbidden.filter((w) => JSON.stringify(view).includes(w));
  const covers = {
    id: "covers-quarter",
    name: "Covers the quarter",
    question: "Does the report cover the whole quarter?",
    answer: { type: "yes_no" as const },
    reads: [{ document: "performance-report" }],
    setting: "advise" as const,
  };

  beforeAll(async () => {
    h = await createHarness();
    f = await partyFixture(h, {
      [REPORTS]: { checks: [covers] },
      // A Condition her people provide, on a review that needs no record of its own here.
      [REVIEW]: {
        enforcement: "standard",
        requires: { documents: [] },
        outcomes: [
          { name: "Not excluded", effect: "satisfies" },
          { name: "Return", effect: "returns", returns: [REPORTS] },
          {
            name: "Not excluded, with conditions",
            effect: "satisfies_with_condition",
            condition: {
              text: "Name what the subrecipient must send.",
              owner: { partyAttribute: "party" },
              verifier: { role: "Grants manager" },
              blocks: { closure: true },
            },
          },
        ],
      },
    });
    await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
    caseId = (await f.start(f.ferncliff)).id;
    await h.run("create-comment", "reviewer", {
      case_id: caseId,
      body: "Remember the board meets on Thursday.",
    });
    const minutes = await h.seedDocument({
      name: "Board minutes",
      typeSlug: "performance-report",
      projectId: f.projectId,
      by: "admin",
    });
    await h.run("add-evidence", "admin", {
      project_id: f.projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: minutes.versionIds[0],
      requirement_id: REPORTS,
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  it("holds no fact, comment, other requirement, or member's name but her inviter's, and credits a member's file to the organization", async () => {
    const { link } = await f.linkTo("dana@ferncliff.example");
    const view = await h.service.participantView(link);
    const org = link.organization.name;
    expect(holds(view)).toEqual([]);
    expect(view).toMatchObject({
      recipient: { name: "Dana Reyes" },
      case: { title: "Ferncliff Housing Alliance", processName: "Subaward monitoring" },
      caseLine: `Subaward monitoring, Case ${view.case.number}`,
      ask: `${org} asks Ferncliff Housing Alliance for Quarter 2 reports.`,
      requirement: {
        id: REPORTS,
        name: "Quarter 2 reports",
        hint: "Add the quarter's financial report and performance report, then submit.",
        missing: ["The financial report is missing."],
      },
      returned: null,
      // In the order asked, the Member's performance report ticking its type.
      needed: [
        { slug: "financial-report", missing: true },
        { slug: "performance-report", missing: false },
      ],
      evidence: [
        {
          label: "Board minutes-1.txt",
          typeSlug: "performance-report",
          when: expect.stringMatching(/^\d{1,2} \w+ \d{4}$/),
          added: `Added by ${org}.`,
          downloadable: false,
        },
      ],
      next: `${org} looks at it next. If it needs more, you will get a new email.`,
      addedYou: `Avery Admin at ${org} added you for Ferncliff Housing Alliance.`,
      noteHelp: `Anything ${org} should know.`,
      upload: { allowed: true },
    });
    expect(view).not.toHaveProperty("ready");
    // A case titled by another party's name is headed by its process alone.
    const other = await f.start(f.marrow);
    const heading = await h.sql("system", (tx) => participantHeading(tx, other.id, link.actor.id));
    expect(heading).toEqual({
      title: null,
      processName: "Subaward monitoring",
      number: other.number,
    });
  });

  it("after a submission and a return, shows the returner's reason and the asks she can answer", async () => {
    const { link } = await f.linkTo("dana@ferncliff.example");
    for (const [type, text] of [
      ["financial-report", "Q2 financial report."],
      ["performance-report", "Q2 performance report."],
    ] as const) {
      await h.service.emailAddEvidence(link, { file: emailFile(text), documentTypeSlug: type });
    }
    expect((await h.service.participantView(link)).ready).toBe(
      `Everything asked for is here. Submit sends it to ${link.organization.name}.`,
    );
    await decideByLink(h, link, "Submit");
    const used = await h.service.emailUsedLink({
      organizationId: h.organization.organizationId,
      actorId: link.actor.id,
      linkId: link.id,
    });
    expect(holds(used)).toEqual([]);
    expect(used).toMatchObject({
      recipient: "Dana Reyes",
      title: "Ferncliff Housing Alliance",
      caseLine: expect.stringMatching(/^Subaward monitoring, Case \d+$/),
    });
    expect(used?.decided).toMatch(/^You chose Submit on /);
    await h.decide("reviewer", caseId, REVIEW, "Return", {
      rationale: "The performance report covers July only.",
      asks: [
        { about: { document: "performance-report" }, origin: "named" },
        { about: { other: true }, origin: "named", text: "Say who signed it" },
        { about: { field: "amount_obligated" }, origin: "named" },
        { about: { check: covers.id }, origin: "named" },
      ],
    });
    const again = (await f.linkTo("dana@ferncliff.example")).link;
    const returned = await h.service.participantView(again);
    expect(holds(returned)).toEqual([]);
    expect(returned.returned).toMatchObject({
      by: "Rowan Reviewer",
      reason: "The performance report covers July only.",
    });
    expect(returned.returned?.asks.map((a) => a.text)).toEqual([
      "Replace the performance report.",
      "Say who signed it",
    ]);
    // Her two files by her names, beside the Member's, which the Organization added.
    expect(returned.evidence.map((e) => [e.label, e.added])).toEqual([
      ["Board minutes-1.txt", `Added by ${link.organization.name}.`],
      ["quote.txt", undefined],
      ["quote.txt", undefined],
    ]);
    // The type the Return asks for again is needed until a newer file of it is here, and chosen.
    expect(returned.needed.map((t) => [t.slug, t.missing])).toEqual([
      ["financial-report", false],
      ["performance-report", true],
    ]);
    expect(returned).not.toHaveProperty("ready");
    expect(returned.upload).toMatchObject({
      accepts: [{ slug: "performance-report", missing: true }, { slug: "financial-report" }],
      chosen: "performance-report",
    });
    await h.service.emailAddEvidence(again, {
      file: emailFile("Q2 performance report, whole quarter."),
      documentTypeSlug: "performance-report",
    });
    const replaced = await h.service.participantView(again);
    expect(replaced.needed.every((t) => !t.missing)).toBe(true);
    expect(replaced.ready).toBe(
      `Everything asked for is here. Submit sends it to ${link.organization.name}.`,
    );
    expect(replaced.upload).not.toHaveProperty("chosen");
  });

  it("shows a condition she is asked to provide without the member who set it or their reason", async () => {
    const c = await f.start(f.ferncliff);
    const { link } = await f.linkTo("dana@ferncliff.example");
    await submitReports(h, link);
    await h.decide("reviewer", c.id, REVIEW, "Not excluded, with conditions", {
      rationale: "Their audit lapsed, Ada Approver says.",
      condition_text: "Send the signed audit.",
    });
    const provide = await f.linkTo("dana@ferncliff.example");
    expect(provide.link.requirementId).toBe(`${REVIEW}-condition-1-provide`);
    const view = await h.service.participantView(provide.link);
    expect(holds(view)).toEqual([]);
    expect(JSON.stringify(view)).not.toMatch(/Rowan Reviewer|Their audit lapsed|Name what/);
    expect(view.ask).toBe(
      `${provide.link.organization.name} asks Ferncliff Housing Alliance to meet this condition: Send the signed audit.`,
    );
    expect(view.requirement).not.toHaveProperty("hint");
  });
});
