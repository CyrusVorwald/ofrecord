import { describe, expect, it } from "vitest";
import { expectWritten, name, sampleNames } from "./fixtures/writing.ts";
import { startSentence } from "./history-sentence.ts";
import {
  asOfBeforeStart,
  cantDo,
  caseLine,
  caseStarted,
  caseStateChange,
  caseSubject,
  commentNotice,
  conditionsMet,
  deliveryFailure,
  earlierComments,
  inboxReason,
  jobFailure,
  memberSubject,
  noticeFooter,
  noticeLead,
  stepAside,
  stillNeeded,
} from "./notices.ts";
import { plainDue } from "./text.ts";

describe("the inbox line of a requirement no one can act on", () => {
  it("is said in the Case page's words, with why", () => {
    expect(
      inboxReason("no_one_able", {
        requirement: "Site visit",
        what: "No one holds the Program officer role.",
      }),
    ).toBe("No one is currently able to act on Site visit. No one holds the Program officer role.");
  });
});

describe("how a matching Case's state changed", () => {
  it("says an ending with its state and a reopening, and nothing else", () => {
    expect(caseStateChange({ kind: "ended", state: "approved" })).toBe("Ended as approved");
    expect(caseStateChange({ kind: "case_reopened" })).toBe("Reopened");
    expect(caseStateChange({ kind: "ended" })).toBeNull();
    expect(caseStateChange({ kind: "decide" })).toBeNull();
  });
});

describe("how notices are worded", () => {
  it("opens each notice of an open assignment by its kind, by the rules", () => {
    const of = { requirement: name.requirement, caseNumber: 12 };
    const returned = { byName: name.actor, fromName: name.other };
    const leads = [
      ...noticeLead("assigned", of),
      ...noticeLead("reassigned", of),
      ...noticeLead("overdue", of),
      ...noticeLead("resent", of),
      ...noticeLead("returned", {
        ...of,
        returned: { ...returned, rationale: "Get a second quote" },
      }),
      ...noticeLead("returned", { ...of, returned }),
      ...noticeLead("returned", of),
      ...noticeLead("reminder", of),
      ...noticeLead("reminder", { ...of, remindedBy: name.actor }),
      inboxReason("reminder", { requirement: name.requirement }),
      inboxReason("reminder", { requirement: name.requirement, by: name.actor, manual: true }),
    ];
    expect(leads).toEqual([
      `${name.requirement} is waiting on you.`,
      `${name.requirement} was reassigned to you.`,
      `${name.requirement} is overdue.`,
      `Here is a new link for ${name.requirement}.`,
      `${name.actor} returned Case 12 to you from ${name.other}: Get a second quote.`,
      `${name.requirement} is open again.`,
      `${name.actor} returned Case 12 to you from ${name.other}.`,
      `${name.requirement} is open again.`,
      `${name.requirement} is open again.`,
      `${name.requirement} is still waiting on you.`,
      `${name.actor} asked you to look at ${name.requirement} on Case 12.`,
      `Reminder: ${name.requirement} was waiting on you.`,
      `${name.actor} asked you to look at ${name.requirement}.`,
    ]);
    expectWritten(leads, sampleNames);
  });
  it("names each delivery failure and says what to do, by the rules", () => {
    const failures = ["bounced", "blocked", "complained", "unopened"] as const;
    const sentences = failures.map((f) => deliveryFailure.sentence(f, name.actor));
    expect(sentences).toEqual([
      `${name.actor}'s notice bounced.`,
      `${name.actor}'s notice was blocked.`,
      `${name.actor} marked their notice as spam.`,
      `${name.actor} has not opened their notice, and its link expired.`,
    ]);
    expect(deliveryFailure.sentence("bounced", name.actor, "ada@example.com")).toBe(
      `${name.actor}'s notice to ada@example.com bounced.`,
    );
    // What to do is worded for the reader: only those who may reassign are told to, and to send
    // it again; a complaint is never sent to again.
    const managers = failures.map((f) => deliveryFailure.next(f, name.requirement, true));
    expect(managers).toEqual([
      `Check the address with them and send it again, or reassign ${name.requirement}.`,
      `Check the address with them and send it again, or reassign ${name.requirement}.`,
      `Ask them another way, or reassign ${name.requirement}.`,
      `Remind them another way, send it again, or reassign ${name.requirement}.`,
    ]);
    const requesters = failures.map((f) => deliveryFailure.next(f, name.requirement, false));
    expect(requesters).toEqual([
      `Check the address with them, or ask an admin to send it again or reassign ${name.requirement}.`,
      `Check the address with them, or ask an admin to send it again or reassign ${name.requirement}.`,
      `Ask them another way, or ask an admin to reassign ${name.requirement}.`,
      `Remind them another way, or ask an admin to send it again or reassign ${name.requirement}.`,
    ]);
    // An address that still bounces is never sent to unchanged (AWS's guidance on hard bounces): a
    // member's comes from their invitation, a party's is corrected first (wave 5 fix phase, P-D2).
    expect(deliveryFailure.next("bounced", name.requirement, true, "invite")).toBe(
      `Check the address with them and invite them at the right one, or reassign ${name.requirement}.`,
    );
    expect(deliveryFailure.next("blocked", name.requirement, false, "invite")).toBe(
      `Check the address with them, or ask an admin to reassign ${name.requirement}.`,
    );
    expect(deliveryFailure.next("bounced", name.requirement, true, "correct")).toBe(
      `Check the address with them, correct it, and send it again, or reassign ${name.requirement}.`,
    );
    expect(deliveryFailure.next("bounced", name.requirement, false, "correct")).toBe(
      `Check the address with them, or ask an admin to correct it and send it again or reassign ${name.requirement}.`,
    );
    // A soft bounce (a full mailbox) leaves the address good: it says so, and asks to send it again
    // later, as SES retries one before it reports it (wave 5 fix phase).
    expect(deliveryFailure.sentence("bounced", name.actor, "ada@example.com", false)).toBe(
      `${name.actor}'s notice to ada@example.com could not be delivered for now.`,
    );
    expect(deliveryFailure.next("bounced", name.requirement, true, "later")).toBe(
      `Send it again later, or reassign ${name.requirement}.`,
    );
    expect(deliveryFailure.next("blocked", name.requirement, false, "later")).toBe(
      `Remind them another way, or ask an admin to send it again later or reassign ${name.requirement}.`,
    );
    // Neither changes what a complaint or an unopened link asks.
    expect(deliveryFailure.next("unopened", name.requirement, true, "invite")).toBe(managers[3]);
    expect(deliveryFailure.next("complained", name.requirement, false, "correct")).toBe(
      requesters[2],
    );
    const titles = failures.map((f) => deliveryFailure.title(f, name.requirement, name.actor));
    expect(titles).toEqual([
      ...Array(3).fill(`Delivery failed: ${name.requirement}, ${name.actor}`),
      `Notice not opened: ${name.requirement}, ${name.actor}`,
    ]);
    expectWritten([...sentences, ...managers, ...requesters], sampleNames);
  });
  it("names a case and writes what a comment's and a failed job's notices say, by the rules", () => {
    const started = startSentence({ x: name.actor }, "x", new Date("2026-06-01T12:00:00Z"));
    const sentences = [
      caseStarted(name.project, 12, started),
      commentNotice.lead("mentioned", name.actor, 12),
      commentNotice.lead("replied", name.actor, 12),
      commentNotice.lead("commented", name.actor, 12),
      commentNotice.summaryLine("mentioned", name.actor, "Check the quote."),
      jobFailure.sentence(`track the deadline for ${name.requirement}`, 1),
      jobFailure.sentence(`track the deadline for ${name.requirement}`, 5),
      asOfBeforeStart(new Date("2026-06-01T14:05:00Z")),
      asOfBeforeStart(new Date("2026-06-01T14:05:00Z"), 4),
      earlierComments(1),
      earlierComments(1204),
      stillNeeded(["Quote"]),
      stillNeeded(["Quote", "Justification"]),
      ...noticeLead("returned", {
        requirement: name.requirement,
        caseNumber: 12,
        returned: { byName: name.actor },
      }),
    ];
    expect(sentences).toEqual([
      `${name.project}, Case 12. Started by ${name.actor} on 1 June 2026.`,
      `${name.actor} mentioned you on Case 12.`,
      `${name.actor} replied to your comment on Case 12.`,
      `${name.actor} commented on Case 12.`,
      `${name.actor} mentioned you: Check the quote.`,
      `OfRecord could not track the deadline for ${name.requirement} after 1 try.`,
      `OfRecord could not track the deadline for ${name.requirement} after 5 tries.`,
      "Choose a time after the case started on 1 June 2026, 14:05:00 UTC.",
      "Choose a time after Case 4 started on 1 June 2026, 14:05:00 UTC.",
      "1 earlier comment is not shown.",
      "1,204 earlier comments are not shown.",
      "Add what is still needed: Quote.",
      "Add what is still needed: Quote and Justification.",
      `${name.actor} returned Case 12 to you from a requirement no longer on the case.`,
      `${name.requirement} is open again.`,
    ]);
    expectWritten(sentences, [...sampleNames, "OfRecord"]);
    expect([
      caseLine(name.project, 12),
      caseSubject(name.project, 12),
      jobFailure.name("Source watch"),
      jobFailure.name("Processing", "quote.pdf"),
      memberSubject({
        ask: "approval",
        title: "Pinecrest Furniture",
        processName: name.project,
        caseNumber: 12,
        fact: "11,240.00 USD",
      }),
      memberSubject({ ask: "returned", title: null, processName: name.project, caseNumber: 12 }),
      memberSubject({
        title: `${"家".repeat(58)}👩‍👩‍👧😀😀`,
        processName: name.project,
        caseNumber: 12,
      }),
      memberSubject({
        title: "Desks\r\nBcc: x",
        processName: name.project,
        caseNumber: 12,
        fact: "a".repeat(50),
      }),
    ]).toEqual([
      `${name.project}, Case 12`,
      `${name.project} (Case 12)`,
      "Source watch failed",
      "Processing failed: quote.pdf",
      "Approve: Pinecrest Furniture, 11,240.00 USD",
      `Returned: ${name.project} (Case 12)`,
      `${"家".repeat(58)}👩‍👩‍👧…`,
      `Desks Bcc: x, ${"a".repeat(39)}…`,
    ]);
  });
  it("words each inbox row's reason by its kind, by the rules", () => {
    const by = name.actor;
    const reasons = [
      inboxReason("assigned", { requirement: name.requirement }),
      inboxReason("assigned", { requirement: name.requirement, escalated: true }),
      inboxReason("reassigned", { by, requirement: name.requirement }),
      inboxReason("returned", { by, fromName: name.other, excerpt: "We need a second quote" }),
      inboxReason("returned", { by }),
      inboxReason("overdue", { requirement: name.requirement }),
      inboxReason("reminder", { requirement: name.requirement }),
      inboxReason("due_soon", { requirement: name.requirement }),
      inboxReason("assigned", { requirement: name.requirement, fallback: true }),
      inboxReason("mentioned", { by, excerpt: "can you check the quote?" }),
      inboxReason("mentioned", { by, excerpt: "the vendor sent a long note about…" }),
      inboxReason("replied", { by, excerpt: "Done" }),
      inboxReason("commented", { by }),
      inboxReason("decided", { by, outcome: "Approve", requirement: name.requirement }),
      inboxReason("decided", {}),
      inboxReason("job_failed", { what: "track the deadline for Budget review" }),
      inboxReason("checks_ceiling_raised", { ceiling: "decide" }),
      inboxReason("view_matched", { what: name.other }),
      inboxReason("export_ready", { what: `${name.other} (12,340 cases)` }),
      inboxReason("export_ready", { what: `everything ${name.other} holds` }),
      inboxReason("export_ready", { what: `the audit log of ${name.other}` }),
      inboxReason("export_ready", {
        what: `${name.other} (12,355 cases, 12,340 when you asked)`,
        readAt: new Date("2026-10-27T14:05:07Z"),
      }),
      inboxReason("import_done", { what: `${name.other}.csv is done: 300 created · 2 skipped` }),
    ];
    expect(reasons).toEqual([
      `${name.requirement} was assigned to you.`,
      `${name.requirement} was escalated to you after its deadline.`,
      `${by} reassigned ${name.requirement} to you.`,
      `${by} returned it to you from ${name.other}: We need a second quote.`,
      `${by} returned it to you.`,
      `${name.requirement} passed its deadline.`,
      `Reminder: ${name.requirement} was waiting on you.`,
      `Reminder: ${name.requirement}'s deadline was near.`,
      `${name.requirement} was assigned to you, since no one else may decide it.`,
      `${by} mentioned you: can you check the quote?`,
      `${by} mentioned you: the vendor sent a long note about…`,
      `${by} replied to your comment: Done.`,
      `${by} commented.`,
      `${by} chose Approve on ${name.requirement}.`,
      "Someone chose an outcome on a requirement.",
      "OfRecord could not track the deadline for Budget review.",
      "Checks are now allowed up to decide.",
      `Now matches ${name.other}.`,
      `Your export of ${name.other} (12,340 cases) is ready.`,
      `Your export of everything ${name.other} holds is ready.`,
      `Your export of the audit log of ${name.other} is ready.`,
      `Your export of ${name.other} (12,355 cases, 12,340 when you asked) is ready, the list as it stood at 27 October 2026, 14:05:07 UTC.`,
      `Your import of ${name.other}.csv is done: 300 created · 2 skipped.`,
    ]);
    // A quote that ends its own way, cut short or asking, keeps its ending.
    expectWritten(
      reasons.filter((r) => r.endsWith(".")),
      sampleNames,
    );
  });
  it("says why a Member got a notice, that replies go nowhere, and where to change it (ET-7)", () => {
    const lines = [
      noticeFooter.why("assigned", { requirement: "Approval" }) as string,
      noticeFooter.why("mentioned", { by: "Rowan Reviewer" }) as string,
      noticeFooter.why("decided", { caseNumber: 12 }) as string,
      noticeFooter.why("view_matched", { view: "Open purchases" }) as string,
      noticeFooter.why("digest", {}) as string,
      noticeFooter.noReply,
      noticeFooter.stopped,
    ];
    expect(lines.slice(0, 5)).toEqual([
      "You got this because Approval is waiting on you.",
      "You got this because Rowan Reviewer mentioned you.",
      "You got this because you follow Case 12.",
      "You got this because you subscribe to Open purchases.",
      "You got this because you get a daily summary.",
    ]);
    expect(noticeFooter.why("invited", {})).toBeUndefined();
    expectWritten(lines, sampleNames);
  });
  it("offers stepping aside while others may decide, else tells who may reassign (outside O25, O26)", () => {
    const lines = [
      stepAside.offer(["Avery Admin"], "approval"),
      stepAside.offer(["Avery Admin", "Sam Lee"], "review"),
      stepAside.done(["Avery Admin"]),
      stepAside.lead("Ada Approver", "Approval"),
      stepAside.comment("Approval", "I am away until 3 November."),
      cantDo.offer(["Avery Admin"]),
      cantDo.comment("Approval", "I am away until 3 November."),
      cantDo.said(cantDo.title("Ada Approver", "approval", "Grant writing course"), "I am away."),
      cantDo.acknowledge,
    ];
    expect(lines.slice(0, 4)).toEqual([
      "Avery Admin can also approve this. Step aside, and only they are asked.",
      "Avery Admin or Sam Lee can also review this. Step aside, and only they are asked.",
      "You stepped aside. Avery Admin is asked now.",
      "Ada Approver stepped aside from Approval. It is waiting on you.",
    ]);
    expect(lines[7]).toBe("Ada Approver can't approve Grant writing course: I am away.");
    expect(cantDo.action("Approval")).toBe("Reassign Approval");
    expectWritten(lines, sampleNames);
  });
  it("folds the met conditions into a count (outside O23)", () => {
    const lines = [
      conditionsMet(1, true),
      conditionsMet(3, true),
      conditionsMet(1, false),
      conditionsMet(3, false),
    ];
    expect(lines).toEqual([
      "1 other condition is met.",
      "3 other conditions are met.",
      "The condition is met.",
      "All 3 conditions are met.",
    ]);
    expectWritten(lines, sampleNames);
  });
  it("says a deadline as its day and how far off, never its rule (outside O4)", () => {
    const now = new Date("2026-10-22T15:00:00Z");
    const zone = "America/New_York";
    const lines = [
      plainDue({ dueOn: "2026-11-10" }, now, zone),
      plainDue({ dueOn: "2026-10-23" }, now, zone),
      plainDue({ dueOn: "2026-10-22" }, now, zone),
      plainDue({ dueOn: "2026-10-21" }, now, zone),
      plainDue({ dueOn: "2026-10-20" }, now, zone),
      // An instant is named on the case calendar's day: 03:00 UTC is still the 23rd's evening before.
      plainDue({ dueAt: "2026-10-24T03:00:00Z" }, now, zone),
      plainDue({ dueAt: "2026-10-22T13:00:00Z", overdue: true }, now, zone),
    ] as string[];
    expect(lines).toEqual([
      "Due Tuesday 10 November 2026, in 19 days.",
      "Due tomorrow, Friday 23 October 2026.",
      "Due today, Thursday 22 October 2026.",
      "It was due on Wednesday 21 October 2026, yesterday.",
      "It was due on Tuesday 20 October 2026, 2 days ago.",
      "Due tomorrow, Friday 23 October 2026.",
      "It was due today, Thursday 22 October 2026.",
    ]);
    expect(plainDue({}, now)).toBeUndefined();
    // An email is read later than it is sent, so it names the day alone (docs/api-surface.md, Notices).
    expect(plainDue({ dueOn: "2026-11-10" }, now, zone, false)).toBe(
      "Due Tuesday 10 November 2026.",
    );
    expect(plainDue({ dueOn: "2026-10-20" }, now, zone, false)).toBe(
      "It was due on Tuesday 20 October 2026.",
    );
    expectWritten(lines, sampleNames);
  });
});
