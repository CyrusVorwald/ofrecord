import type { Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { preview, run } from "./commands/run.ts";
import { definitionSentences } from "./definition-sentences.ts";
import { evaluate } from "./evaluate/index.ts";
import { addedByOrganization, participantLabel } from "./evaluate/names.ts";
import { added, participants, partyCase, partyReports } from "./fixtures/participants.ts";
import { at, reassignment, upload } from "./fixtures/state.ts";
import { expectWritten } from "./fixtures/writing.ts";
import { automaticStart } from "./history-sentence.ts";
import { decisionEvidenceIds, fileTarget } from "./index.ts";
import {
  accessCode,
  addThenDecide,
  approvalCard,
  linkPreview,
  noticeAction,
  noticeConcerns,
  noticeLead,
  participantNotice,
  participantPage,
  stepSubject,
} from "./notices.ts";
import type { CaseState } from "./state.ts";

/** External Participants (2; docs/external-participants-plan.md, EP1). */
describe("an External Participant", () => {
  const now = new Date(Date.UTC(2026, 8, 2, 10));
  const { dana, rowan } = participants;

  it("adds evidence toward what they are asked, without project.write, under eligibility", () => {
    const r = run(partyCase(), upload("q2-reports", "financial-report", "e1"), dana, now);
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.entry.authority).toBe("eligibility");
    expect(r.state.evidence.at(-1)).toMatchObject({ id: "e1", addedBy: "dana" });
    // A Member's add rests on project.write as before.
    const byRowan = run(partyCase(), upload("q2-reports", "financial-report", "e2"), rowan, now);
    expect(byRowan.ok && byRowan.entry.authority).toBe("project.write");
    // Their page offers it from the actions, as the command allows it, and nothing toward the case.
    expect(
      evaluate(partyCase(), now, dana, "dana").actions.filter((a) => a.command === "add-evidence"),
    ).toEqual([{ command: "add-evidence", requirementId: "q2-reports" }]);
  });

  it("adds nothing toward a Requirement they are not asked on, nor toward the case", () => {
    const toward = (requirementId?: string) =>
      preview(partyCase(), upload(requirementId, "financial-report", "e3"), dana, now);
    const refused = (requirementId?: string) => {
      const p = toward(requirementId);
      return p.ok ? null : p.refusal.message;
    };
    expect(refused("q2-review")).toBe(
      "Dana Reyes of Ferncliff Housing Alliance may not add evidence toward Quarter 2 review because they are not among the people asked.",
    );
    expect(refused()).toBe(
      "Dana Reyes of Ferncliff Housing Alliance does not have permission to add evidence.",
    );
    const disabled = partyCase({ eligibility: { "q2-reports": [], "q2-review": ["rowan"] } });
    const p = preview(disabled, upload("q2-reports", "financial-report", "e4"), dana, now);
    expect(p.ok ? null : p.refusal.code).toBe("not-eligible");
  });

  it("versions only a Document they added, so a Member's is never theirs to replace", () => {
    const members = partyCase({
      evidence: [added("agreement", "q2-reports", "financial-report", "rowan", 2)],
    });
    expect(fileTarget(members, "q2-reports", "financial-report", dana)).toEqual({});
    expect(fileTarget(members, "q2-reports", "financial-report", rowan)).toMatchObject({
      replaces: { documentId: "doc-agreement" },
    });
    const theirs = partyCase({
      evidence: [added("first", "q2-reports", "financial-report", "dana", 2)],
    });
    expect(fileTarget(theirs, "q2-reports", "financial-report", dana)).toMatchObject({
      replaces: { documentId: "doc-first" },
    });
  });

  it("cites the evidence toward their Requirement, which their page shows", () => {
    const state = partyCase({
      evidence: [
        added("agreement", "q2-reports", "financial-report", "rowan", 2),
        added("theirs", "q2-reports", "performance-report", "dana", 3),
        added("review", "q2-review", "financial-report", "dana", 4),
      ],
      lastSequence: 4,
    });
    expect(decisionEvidenceIds(state, { actor: dana, requirementId: "q2-reports" })).toEqual([
      "agreement",
      "theirs",
    ]);
    expect(decisionEvidenceIds(state, { actor: rowan, requirementId: "q2-review" })).toEqual([
      "agreement",
      "theirs",
      "review",
    ]);
    expect(decisionEvidenceIds(state)).toEqual(["agreement", "theirs", "review"]);
  });

  it("says a Party with no one invited waits on no one", () => {
    const nobody = partyCase({
      facts: { party: "marrow" },
      eligibility: { "q2-reports": [], "q2-review": ["rowan"] },
    });
    const read = evaluate(nobody, now, rowan, "rowan");
    expect(read.headline).toBe("No one at Marrow Hill Senior Services is invited.");
    expect(read.blockers).toContain(
      "Quarter 2 reports waits on no one, since no one at Marrow Hill Senior Services is invited.",
    );
    // With no Party set, no one is able to act, as for any Requirement.
    const unset = evaluate(
      partyCase({ facts: { party: null }, eligibility: { "q2-reports": [] } }),
      now,
      rowan,
      "rowan",
    );
    expect(unset.headline).toBe("No one is currently able to act on Quarter 2 reports.");
    // A preview that introduces a Requirement asking that Party says so too.
    const extra: Requirement = {
      id: "q3-reports",
      name: "Quarter 3 reports",
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { partyAttribute: "party" },
      outcomes: [{ name: "Submit", effect: "satisfies" }],
    };
    const references = {
      roles: [],
      forms: [],
      members: [],
      policies: [],
      documentTypes: [],
      attributes: [
        { slug: "party", name: "Subrecipient", type: "record_reference", party: true } as const,
      ],
    };
    const adding = preview(
      nobody,
      { command: "add-requirement", requirement: extra, reason: "Late", references },
      rowan,
      now,
    );
    expect(adding.ok && adding.difference.unattended).toEqual([
      "No one at Marrow Hill Senior Services is invited.",
    ]);
  });

  it("is named with their Party, or alone when the Party is a person or bears the name", () => {
    expect(participantLabel("Dana Reyes", "Ferncliff Housing Alliance")).toBe(
      "Dana Reyes of Ferncliff Housing Alliance",
    );
    expect(participantLabel("Dana Reyes", "Dana Reyes")).toBe("Dana Reyes");
    expect(participantLabel("Dana Reyes", "Reyes Consulting", true)).toBe("Dana Reyes");
    expect(participantLabel("Dana Reyes", null)).toBe("Dana Reyes");
  });

  it("accepts a participant's shown set, which leaves out evidence toward other requirements", () => {
    const mine = added("e-fin", "q2-reports", "financial-report", "dana", 1);
    const perf = added("e-perf", "q2-reports", "performance-report", "dana", 2);
    const theirs = added("e-memo", "q2-review", "financial-report", "rowan", 3);
    const state = partyCase({ evidence: [mine, perf, theirs], lastSequence: 3 });
    const r = run(
      state,
      {
        command: "decide",
        requirementId: "q2-reports",
        decisionId: "d-dana",
        outcome: "Submit",
        shownEvidenceIds: [mine.id, perf.id],
      },
      dana,
      at(10),
    );
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.decision?.deciderId).toBe("dana");
  });

  it("names no Party for a reassigned Requirement, or for one whose Party has no name", () => {
    const why = (s: CaseState) =>
      evaluate(s, now, dana, "dana").requirements.find((r) => r.id === "q2-reports")?.whyYouMayAct;
    const reassigned = partyCase({
      eligibility: { "q2-reports": ["dana", "rowan"], "q2-review": ["rowan"] },
      reassignments: [reassignment(1, "q2-reports", ["rowan"])],
    });
    expect(why(reassigned)).toBe("You were asked to act on this step.");
    expect(why(partyCase({ facts: { party: "unknown" } }))).toBe(
      "You were asked to act on this step.",
    );
    const { parties: _p, ...unnamed } = partyCase().names;
    expect(why(partyCase({ names: unnamed }))).toBe("You were asked to act on this step.");
    // With no one invited, a Party with no name is not said.
    const nobody = partyCase({
      facts: { party: "unknown" },
      eligibility: { "q2-reports": [], "q2-review": ["rowan"] },
    });
    expect(
      evaluate(nobody, now).requirements.find((r) => r.id === "q2-reports")?.explanation,
    ).toContain("No one is currently able to act on this.");
  });

  it("holds an External Participant to every command's permission but add-evidence's", () => {
    const r = run(
      partyCase(),
      { command: "set-fact", attribute: "party", value: "marrow" },
      dana,
      now,
    );
    expect(r.ok ? null : r.refusal.code).toBe("not-permitted");
  });
});

describe("how External Participants are said", () => {
  it("writes the sentences of External Participants by the rules (2)", () => {
    const now = new Date(Date.UTC(2026, 8, 2, 10));
    const { dana, rowan } = participants;
    const asked = evaluate(partyCase(), now, dana, "dana");
    const nobody = evaluate(
      partyCase({ facts: { party: "marrow" }, eligibility: { "q2-reports": [], "q2-review": [] } }),
      now,
      rowan,
      "rowan",
    );
    const reports = (e: typeof asked) => e.requirements.find((r) => r.id === "q2-reports");
    const sentences = [
      reports(asked)?.whyYouMayAct as string,
      reports(nobody)?.explanation as string,
      nobody.headline as string,
      ...nobody.blockers,
      definitionSentences(partyReports, {
        policies: [],
        attributes: [{ slug: "party", name: "Subrecipient", type: "record_reference" }],
        documentTypes: [
          { slug: "financial-report", name: "Financial report" },
          { slug: "performance-report", name: "Performance report" },
        ],
      }).requirements["q2-reports"] as string,
      `Waiting on ${participantLabel("Dana Reyes", "Ferncliff Housing Alliance")}.`,
      ...(["assigned", "reassigned", "returned", "overdue", "resent"] as const).map((kind) =>
        participantNotice.lead(kind, {
          organization: "Kettle Basin Community Action Agency",
          party: "Ferncliff Housing Alliance",
          requirement: "Quarter 2 reports",
        }),
      ),
      ...(["assigned", "returned", "overdue", "resent", "reminder"] as const).map((kind) =>
        participantNotice.lead(kind, {
          organization: "Kettle Basin Community Action Agency",
          party: "Ferncliff Housing Alliance",
          requirement: "Send the signed audit",
          condition: true,
        }),
      ),
      ...participantNotice.introduction(
        "Avery Admin",
        "Kettle Basin Community Action Agency",
        "Ferncliff Housing Alliance",
      ),
      ...participantNotice.introduction(
        null,
        "Kettle Basin Community Action Agency",
        "Ferncliff Housing Alliance",
      ),
      addedByOrganization("Kettle Basin Community Action Agency"),
      participantNotice.replies("Avery Admin", "Kettle Basin Community Action Agency"),
      participantNotice.replies(null, "Kettle Basin Community Action Agency"),
      ...(["submission", "condition", "acknowledgement"] as const).map((asked) =>
        participantPage.ask({
          organization: "Kettle Basin Community Action Agency",
          party: "Ferncliff Housing Alliance",
          requirement: asked === "condition" ? "Send the signed audit" : "Quarter 2 reports",
          asked,
        }),
      ),
      participantPage.ready("Kettle Basin Community Action Agency", "Submit"),
      participantPage.next("Kettle Basin Community Action Agency", false),
      participantPage.next("Kettle Basin Community Action Agency", true),
      participantPage.addedYou(
        "Avery Admin",
        "Kettle Basin Community Action Agency",
        "Ferncliff Housing Alliance",
      ),
      participantPage.addedYou(null, "Kettle Basin Community Action Agency", null),
      participantPage.noteHelp("Kettle Basin Community Action Agency"),
      // A receipt, a result, and a used link's page (wave 7, outside O21, O22).
      participantNotice.received("Kettle Basin", "Quarter 2 reports"),
      participantNotice.received("Kettle Basin", "Send the ledger", true),
      participantNotice.accepted("Kettle Basin", "Quarter 2 reports"),
      participantNotice.acceptedWithCondition(
        "Kettle Basin",
        "Quarter 2 reports",
        "Send the ledger for June",
      ),
      participantNotice.nothingMore,
      participantNotice.sentAt("22 October 2026, 14:05 EDT"),
      participantNotice.asked([
        { name: "Financial report", missing: true },
        { name: "Performance report", missing: false },
      ]),
      participantNotice.preview({ missing: ["Financial report", "Performance report"] }),
      participantNotice.preview({
        missing: ["Performance report"],
        due: "Due Tuesday 10 November 2026.",
      }),
      participantNotice.preview({
        returned: "The performance report covers July only.",
        missing: [],
      }),
      participantPage.did("Quarter 2 reports", false, "22 October 2026"),
      participantPage.did("Delivery", true, "22 October 2026"),
      ...(["reviewing", "accepted", "again"] as const).map((state) =>
        participantPage.standing("Kettle Basin", state),
      ),
      accessCode.notice("Kettle Basin", "Avery Admin"),
      accessCode.ask("Kettle Basin", true),
      accessCode.ask("Kettle Basin", false),
      accessCode.unset("Kettle Basin"),
      addThenDecide(["Single audit reporting package"], "Accept"),
      addThenDecide(["Financial report", "Performance report"], "Submit"),
      addThenDecide([], "Submit"),
      automaticStart(new Date("2026-10-21T08:00:00Z")),
    ];
    expect(sentences).toEqual(
      expect.arrayContaining([
        "Add the single audit reporting package above, then Accept.",
        "Add the financial report and performance report above, then Submit.",
        "Add what is missing above, then Submit.",
        "Started automatically on 21 October 2026.",
      ]),
    );
    // A button's label, not a sentence: what each kind asks of the reader.
    expect(
      (["approval", "review", "submission", "acknowledgement"] as const).map((k) =>
        noticeAction(k),
      ),
    ).toEqual([
      "Review and decide",
      "Review and decide",
      "Add what is asked",
      "Review and acknowledge",
    ]);
    // A Condition's verification, Accept or Return, is a decision.
    expect(noticeAction("acknowledgement", 2)).toBe("Review and decide");
    // While files are missing, the button asks for them.
    expect(noticeAction("review", 1, { types: ["Single audit reporting package"] })).toBe(
      "Add the single audit reporting package",
    );
    expect(noticeAction("review", 1, { types: [] })).toBe("Add what is asked");
    // A condition's part is named by the step it was set on, never by its words, a sentence of
    // their own: "… goes out. is waiting on you." (clarity critique, requester).
    const legal = (id: string) => (id === "legal" ? "Legal review" : undefined);
    expect(
      noticeLead("assigned", {
        requirement: stepSubject(
          "legal-condition-1-provide",
          "Send the signed agreement before the order goes out.",
          legal,
        ),
        caseNumber: 4,
      }),
    ).toEqual(["Condition on Legal review is waiting on you."]);
    expect(
      stepSubject("legal-condition-2-verify", "Confirm the condition was met: X.", legal),
    ).toBe("Condition check on Legal review");
    expect(stepSubject("budget", "Budget review", legal)).toBe("Budget review");
    // A notice asking someone to decide names what the checks found (clarity critique, decider).
    expect([noticeConcerns(1), noticeConcerns(3)]).toEqual([
      "The checks found 1 concern:",
      "The checks found 3 concerns:",
    ]);
    // The approval card's own lines (ADR 0014), which the same rules hold; its status while a press
    // is recorded is a status, ADR 0014's words, not a sentence.
    const { recording, ...cardLines } = approvalCard;
    expect(recording).toBe("Recording your decision…");
    sentences.push(
      ...Object.values(cardLines).filter((v): v is string => typeof v === "string"),
      approvalCard.elsewhere(["Return", "Reject"]),
      approvalCard.concerns(1),
      approvalCard.concerns(3),
      approvalCard.moreConcerns(2),
      approvalCard.connected("teams", "Avery Admin"),
      approvalCard.connected("slack", "Avery Admin"),
      approvalCard.notConnected("slack"),
      approvalCard.disconnected("teams"),
      approvalCard.notRecorded("Approve", "Avery Admin chose Reject on 11 October 2026."),
      approvalCard.connectCode("123456", "Avery Admin").summary,
      ...approvalCard.connectCode("123456", "Avery Admin").lines,
    );
    // A pasted case link's preview (wave 7, CMP-7).
    sentences.push(
      linkPreview.stages(["Review"]) as string,
      linkPreview.stages(["Review", "Legal review"]) as string,
      linkPreview.ended("approved"),
      linkPreview.summary("Purchase request", 12, [
        "In Review.",
        null,
        "Waiting on Rowan Reviewer for Legal review.",
      ]),
      linkPreview.connect("slack"),
      linkPreview.connect("teams"),
      linkPreview.asOf(new Date("2026-10-24T10:15:07Z")),
      linkPreview.offer(12),
      linkPreview.shown(12),
      linkPreview.notShown(12),
      linkPreview.unavailable,
    );
    expect(linkPreview.asOf(new Date("2026-10-24T10:15:07Z"))).toBe(
      "As of 24 October 2026, 10:15:07 UTC.",
    );
    expect(linkPreview.stages([])).toBeNull();
    expect(linkPreview.summary("Purchase request", 12, ["In Review.", null])).toBe(
      "Purchase request, Case 12. In Review.",
    );
    expect(approvalCard.connectCode("042917", "Avery Admin").title).toBe(
      "Your OfRecord code is 042 917",
    );
    expect(approvalCard.elsewhere(["Return", "Reject"])).toBe(
      "To choose Return or Reject, open it in OfRecord.",
    );
    expect(sentences).toContain(
      "Kettle Basin Community Action Agency asks Ferncliff Housing Alliance to meet a condition.",
    );
    expect(sentences).toEqual(
      expect.arrayContaining([
        "Kettle Basin Community Action Agency asks you to meet a condition.",
        "Kettle Basin Community Action Agency sent the condition back.",
        "Kettle Basin Community Action Agency still asks you to meet a condition.",
        "The condition for Kettle Basin Community Action Agency is overdue.",
        "Here is a new link for the condition.",
        "Kettle Basin received your Quarter 2 reports.",
        "Kettle Basin received what you sent for the condition.",
        "Kettle Basin accepted your Quarter 2 reports.",
        "Kettle Basin accepted your Quarter 2 reports, with a condition: Send the ledger for June.",
        "Still needed: financial report. Received: performance report.",
        "Still needed: financial report and performance report. No account needed.",
        "Still needed: performance report. Due Tuesday 10 November 2026. No account needed.",
        "Sent back: The performance report covers July only.",
        "You sent Quarter 2 reports on 22 October 2026.",
        "You acknowledged Delivery on 22 October 2026.",
        "Kettle Basin sent it back, so it needs you again. Ask for a new link below.",
        "You need an access code, which Avery Admin at Kettle Basin gives you by phone or in person. It is not in this email.",
        "Kettle Basin gives you this code by phone or in person, never by email. Don't have it? Reply to the email to ask for it.",
        "Kettle Basin gives you this code by phone or in person, never by email. Don't have it? Ask Kettle Basin for it.",
      ]),
    );
    expect(participantNotice.action("Send the signed audit", true)).toBe("Open the condition");
    // The subject leads with the act and names the ask, the Party, and the day (wave 7, outside O1).
    expect(
      participantNotice.subject({
        asked: "submission",
        requirement: "Quarter 2 reports",
        party: "Ferncliff Housing Alliance",
        due: "due 10 Nov",
      }),
    ).toBe("Submit: Quarter 2 reports for Ferncliff Housing Alliance, due 10 Nov");
    expect(
      participantNotice.subject({
        asked: "condition",
        requirement: "Send the ledger",
        party: null,
      }),
    ).toBe("Meet a condition");
    expect(
      participantNotice.subject({
        asked: "acknowledgement",
        requirement: "Delivery",
        party: "Ferncliff Housing Alliance",
      }),
    ).toBe("Acknowledge: Delivery for Ferncliff Housing Alliance");
    expect(participantPage.replace("Performance report")).toBe("Replace the performance report");
    expect(sentences).toContain(
      "Avery Admin at Kettle Basin Community Action Agency added you for Ferncliff Housing Alliance.",
    );
    expect(sentences).toContain("Kettle Basin Community Action Agency has your acknowledgement.");
    expect(reports(nobody)?.noOneInvited).toEqual({
      partyRecordId: "marrow",
      sentence: "No one at Marrow Hill Senior Services is invited.",
    });
    expect(reports(asked)?.noOneInvited).toBeUndefined();
    expect(sentences).toContain("You were invited to act for Ferncliff Housing Alliance.");
    expect(sentences).toContain("No one at Marrow Hill Senior Services is invited.");
    expectWritten(sentences, [
      "Ferncliff Housing Alliance",
      "Marrow Hill Senior Services",
      "Quarter 2 reports",
      "Quarter 2 review",
      "Subrecipient",
      "Dana Reyes",
      "Reviewed",
      "Kettle Basin Community Action Agency",
      "Avery Admin",
      "Send the signed audit",
    ]);
  });
});
