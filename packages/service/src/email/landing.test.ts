import {
  addThenDecide,
  askText,
  documentMissing,
  participantNotice,
  participantPage,
  withSummary,
} from "@ofrecord/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { participantHeading } from "../cases/summary.ts";
import { createHarness, decideByLink, type Harness, hasDatabase } from "../testing/harness.ts";
import {
  addByEmail,
  emailFile,
  type PartyFixture,
  partyFixture,
  REPORTS,
  REVIEW,
  subawardIntake,
  submitReports,
} from "../testing/participants.ts";
import { blockedBy, shownChecklist } from "./landing.ts";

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
      checklistSummary: withSummary([met]).checklistSummary,
    });
    expect(shownChecklist([met, checks], false).checklistSummary).toBe(
      withSummary([met, checks]).checklistSummary,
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
      sentence: addThenDecide(["Single audit reporting package"], "Accept"),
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
    // Its dates, added once the case starts from the clock's day, each as written and as stored.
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
    const intake = subawardIntake(f.ferncliff, h.clock.now());
    caseId = (await f.start(f.ferncliff)).id;
    for (const day of [intake.period_of_performance_end, intake.federal_award_date]) {
      const written = new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      });
      forbidden.push(written, day);
    }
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

  it("asks a person invited for themselves, not for a party, when the party's kind is Person", async () => {
    const kind = (option_id: string) =>
      h.run("update-record", "admin", {
        record_id: f.ferncliff,
        values: { kind: { option_id } },
      });
    await kind("person");
    try {
      const { link } = await f.linkTo("dana@ferncliff.example");
      const view = await h.service.participantView(link);
      expect(view.ask).toBe(
        participantPage.ask({
          organization: link.organization.name,
          party: null,
          requirement: "Quarter 2 reports",
          asked: "submission",
        }),
      );
    } finally {
      await kind("organization");
    }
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
      ask: participantPage.ask({
        organization: org,
        party: "Ferncliff Housing Alliance",
        requirement: "Quarter 2 reports",
        asked: "submission",
      }),
      requirement: {
        id: REPORTS,
        name: "Quarter 2 reports",
        hint: "Add the quarter's financial report and performance report, then submit.",
        missing: [documentMissing("the financial report", 1)],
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
      next: participantPage.next(org, false),
      addedYou: participantPage.addedYou("Avery Admin", org, "Ferncliff Housing Alliance"),
      noteHelp: participantPage.noteHelp(org),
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
      await addByEmail(h, link, { file: emailFile(text), documentTypeSlug: type });
    }
    expect((await h.service.participantView(link)).ready).toBe(
      participantPage.ready(link.organization.name, "Submit"),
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
    // In her words, where it stands, what she sent, and no new link while nothing needs her (O21, O22).
    expect(used?.decided).toMatch(/^You sent Quarter 2 reports on /);
    expect(used).toMatchObject({
      standing: expect.stringMatching(/is looking at it\./),
      again: false,
    });
    await h.decide("reviewer", caseId, REVIEW, "Return", {
      rationale: "The performance report covers July only.",
      asks: [
        { about: { document: "performance-report" }, origin: "named" },
        { about: { other: true }, origin: "named", text: "Say who signed it" },
        { about: { field: "amount_obligated" }, origin: "named" },
        { about: { check: covers.id }, origin: "named" },
      ],
    });
    const back = await f.linkTo("dana@ferncliff.example");
    const again = back.link;
    // Her Return's email replies in the ask's thread, says why, and lists what to fix (O1, O2).
    expect(back.message.subject).toMatch(/^Re: Submit: Quarter 2 reports/);
    expect(back.message.text).toContain("> The performance report covers July only.");
    expect(back.message.text).toContain(
      `${participantNotice.fix}\n- ${askText({ document: "Performance report", bound: true })}\n- Say who signed it`,
    );
    expect(back.message.text).toContain(
      participantNotice.asked([
        { name: "Financial report", missing: false },
        { name: "Performance report", missing: true },
      ]),
    );
    const returned = await h.service.participantView(again);
    expect(holds(returned)).toEqual([]);
    expect(returned.returned).toMatchObject({
      by: "Rowan Reviewer",
      reason: "The performance report covers July only.",
    });
    expect(returned.returned?.asks.map((a) => a.text)).toEqual([
      askText({ document: "Performance report", bound: true }),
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
    await addByEmail(h, again, {
      file: emailFile("Q2 performance report, whole quarter."),
      documentTypeSlug: "performance-report",
    });
    const replaced = await h.service.participantView(again);
    expect(replaced.needed.every((t) => !t.missing)).toBe(true);
    expect(replaced.ready).toBe(participantPage.ready(link.organization.name, "Submit"));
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
    // Accepted with a condition says so, with the condition, once (review S3).
    const results = f
      .mailTo("dana@ferncliff.example")
      .filter((m) => m.text.includes("accepted your Quarter 2 reports"));
    expect(results).toHaveLength(1);
    expect(results[0]?.text).toContain(
      participantNotice.acceptedWithCondition(
        provide.link.organization.name,
        "Quarter 2 reports",
        "Send the signed audit.",
      ),
    );
    const view = await h.service.participantView(provide.link);
    expect(holds(view)).toEqual([]);
    expect(JSON.stringify(view)).not.toMatch(/Rowan Reviewer|Their audit lapsed|Name what/);
    // A short heading; the condition's text is quoted under it (ET-10).
    expect(view.ask).toBe(
      participantPage.ask({
        organization: provide.link.organization.name,
        party: "Ferncliff Housing Alliance",
        requirement: "Quarter 2 reports",
        asked: "condition",
      }),
    );
    expect(view.condition).toBe("Send the signed audit.");
    expect(view.requirement).not.toHaveProperty("hint");
  });

  it("sends her a receipt once she submits and the result once it is accepted, each replying in the ask's thread with no link (outside O21)", async () => {
    const c = await f.start(f.ferncliff);
    const first = await f.linkTo("dana@ferncliff.example");
    await submitReports(h, first.link);
    await h.drain();
    const latest = () => f.mailTo("dana@ferncliff.example").at(-1);
    const receipt = latest();
    expect(receipt?.subject).toBe(`Re: ${first.message.subject}`);
    expect(receipt?.text).toContain(
      participantNotice.received(first.link.organization.name, "Quarter 2 reports"),
    );
    expect(receipt?.text).toMatch(
      /Sent \d+ \w+ \d{4}, \d\d:\d\d \w+\.\n- quote\.txt\n- quote\.txt/,
    );
    expect(receipt?.text).not.toContain("/email/");
    await h.decide("reviewer", c.id, REVIEW, "Not excluded");
    await h.drain();
    const result = latest();
    expect(result?.subject).toBe(`Re: ${first.message.subject}`);
    expect(result?.text).toContain(
      participantNotice.accepted(first.link.organization.name, "Quarter 2 reports"),
    );
    // Her used link says what she sent and where it stands, and offers no new link.
    const used = await h.service.emailUsedLink({
      organizationId: h.organization.organizationId,
      actorId: first.link.actor.id,
      linkId: first.link.id,
    });
    expect(used).toMatchObject({
      decided: expect.stringMatching(/^You sent Quarter 2 reports on /),
      standing: expect.stringMatching(/accepted it\. Nothing more is needed from you\.$/),
      files: ["quote.txt", "quote.txt"],
      again: false,
    });
  });
});

/**
 * "Accepted" once every Requirement that waits on what she sent is decided (review S3): with two
 * reviews of her reports, the first deciding tells her nothing yet, and the second tells her once.
 */
describe.skipIf(!hasDatabase())("a participant's result with two reviews", () => {
  let h: Harness;
  let f: PartyFixture;
  beforeAll(async () => {
    h = await createHarness();
    f = await partyFixture(h, {
      [REVIEW]: { enforcement: "standard", requires: { documents: [] } },
      risk: {
        dependsOn: [REPORTS],
        requires: { documents: [] },
        distinctFromSubmitter: undefined,
      },
    });
    await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("says accepted once, when the last review that waits on her reports is decided", async () => {
    const c = await f.start(f.ferncliff);
    const { link } = await f.linkTo("dana@ferncliff.example");
    await submitReports(h, link);
    await h.decide("reviewer", c.id, REVIEW, "Not excluded");
    await h.drain();
    const accepted = () =>
      f.mailTo("dana@ferncliff.example").filter((m) => m.text.includes("accepted your"));
    expect(accepted()).toHaveLength(0);
    await h.decide("reviewer", c.id, "risk", "Accept");
    await h.drain();
    expect(accepted()).toHaveLength(1);
  });
});
