import { jobFailure } from "@ofrecord/engine";
import { describe, expect, it } from "vitest";
import { palette } from "../palette.ts";
import { escapeHtml } from "../text.ts";
import {
  type AssignmentNotice,
  type CeilingNotice,
  type CommentNotice,
  type DecisionNotice,
  type DigestNotice,
  type FailureNotice,
  type InvitationNotice,
  type NoticeCase,
  type NoticeContent,
  type ParticipantNotice,
  type ParticipantResultNotice,
  renderNotice,
} from "./templates.ts";

// Every kind of notice rendered whole, on a case of the purchase request template: the record's
// display name is its Item (OWN-4), and the facts are the intake form's, in its order, less the
// Item the title came from, so the vendor is among them.

const addressed = { recipientName: "Ada Approver", organizationName: "Example" };
const onCase: NoticeCase = {
  number: 12,
  processName: "Purchase request",
  title: "Designer laptops",
  untitled: false,
  started: "Started by Riley Requester on 1 June 2026.",
  facts: [
    { label: "Amount", value: "30,000.00 USD" },
    { label: "Vendor", value: "Northwind Traders" },
    { label: "Urgent", value: "Yes" },
    { label: "Category", value: "Equipment" },
    { label: "Reason for the purchase", value: "Three designers join in July." },
  ],
};
const untitled: NoticeCase = { ...onCase, title: "Case 12", untitled: true };
const link = {
  url: "https://ofrecord.example.com/email/q3Jx0b5bJp7Yt2Vf1kZcQx9mWnR4sLhE8aGdUoTiPyA",
  expiresAt: new Date("2026-07-01T09:00:00Z"),
};
const approval: AssignmentNotice["requirement"] = {
  name: "Approval",
  kind: "approval",
  due: "It is due on 4 June 2026.",
  overdue: false,
};
/** A deadline from a fact, past, as the Case page says it. */
const overdue = {
  ...approval,
  due: "It was due on 30 September 2026, 6 months after Audit accepted.",
  overdue: true,
};
const assignment = (
  kind: AssignmentNotice["kind"],
  extra: Partial<AssignmentNotice> = {},
): AssignmentNotice => ({
  kind,
  ...addressed,
  case: onCase,
  requirement: approval,
  link,
  ...extra,
});
const failure = (extra: Partial<FailureNotice> = {}): FailureNotice => ({
  kind: "job_failed",
  ...addressed,
  failure: { what: "generate the audit package for Case 12", attempts: 5 },
  ...extra,
});
const invitation = (extra: Partial<InvitationNotice> = {}): InvitationNotice => ({
  kind: "invited",
  ...addressed,
  inviterName: "Riley Requester",
  link: { url: "https://ofrecord.example.com/auth/sign-in?organization=example" },
  ...extra,
});
const comment = (kind: CommentNotice["kind"], quote: string[]): CommentNotice => ({
  kind,
  ...addressed,
  case: onCase,
  byName: "Rowan Reviewer",
  quote,
  link: {
    url: "https://ofrecord.example.com/auth/sign-in?organization=example&login_hint=approver%40example.com&return_to=%2Fprojects%2Fpurchasing%2Fcases%2F0190a000-0000-7000-8000-000000000001%3Ftab%3Dhistory%23comment-0190a000-0000-7000-8000-0000000000c1",
  },
});
const decision = (extra: Partial<DecisionNotice> = {}): DecisionNotice => ({
  kind: "decided",
  ...addressed,
  case: onCase,
  byName: "Rowan Reviewer",
  requirement: "Legal review",
  outcome: "Approve",
  link: {
    url: "https://ofrecord.example.com/auth/sign-in?organization=example&login_hint=approver%40example.com&return_to=%2Fprojects%2Fpurchasing%2Fcases%2F0190a000-0000-7000-8000-000000000001%3Frequirement%3Dlegal",
  },
  ...extra,
});
const ceiling = (extra: Partial<CeilingNotice> = {}): CeilingNotice => ({
  kind: "checks_ceiling_raised",
  ...addressed,
  from: "require",
  to: "decide",
  link: {
    url: "https://ofrecord.example.com/auth/sign-in?organization=example&login_hint=approver%40example.com&return_to=%2Fsettings%2Forganization",
  },
  ...extra,
});
const signIn = (to: string) =>
  `https://ofrecord.example.com/auth/sign-in?organization=example&login_hint=approver%40example.com&return_to=${encodeURIComponent(to)}`;
const digest = (extra: Partial<DigestNotice> = {}): DigestNotice => ({
  kind: "digest",
  ...addressed,
  cases: [
    {
      case: onCase,
      lines: [
        "Rowan Reviewer mentioned you: @Ada Approver can you check the quote before Friday?",
        "Riley Requester replied to your comment: The second quote is attached.",
      ],
      link: { url: signIn("/projects/purchasing/cases/c1?tab=history#comment-1") },
    },

    {
      case: { ...untitled, number: 14 },
      lines: ["Avery Admin mentioned you: Please confirm the budget code."],
      link: { url: signIn("/projects/purchasing/cases/c2?tab=history#comment-2") },
    },
  ],
  news: ["comments"],
  ceilings: [{ from: "require", to: "decide", link: { url: signIn("/settings/organization") } }],
  link: { url: signIn("/work") },
  ...extra,
});
const returnedBy = { byName: "Ada Approver", fromName: "Approval" };
/** What a raised acknowledgement's addition recorded as its reason (raise.ts). */
const raised = jobFailure.sentence("track the deadline for Approval", 3);
const toRequester = { recipientName: "Riley Requester" };

/** An External Participant's notices (2): Dana Reyes, invited for Ferncliff Housing Alliance by Avery Admin. */
const participant = (
  kind: ParticipantNotice["kind"],
  extra: Partial<ParticipantNotice> = {},
): ParticipantNotice => ({
  kind,
  recipientName: "Dana Reyes",
  organizationName: "Kettle Basin Community Action Agency",
  participant: { party: "Ferncliff Housing Alliance", inviter: "Avery Admin", introduce: false },
  case: { title: "Ferncliff Housing Alliance", processName: "Subaward monitoring", number: 4 },
  requirement: {
    name: "Quarter 2 reports",
    asked: "submission",
    due: "Due Monday 29 June 2026.",
    dueShort: "due 29 Jun",
    overdue: false,
    documents: [
      { name: "Financial report", missing: true },
      { name: "Performance report", missing: true },
    ],
  },
  link,
  ...extra,
});

/** A participant's receipt and result (wave 7, outside O21). */
const result = (
  kind: ParticipantResultNotice["kind"],
  extra: Partial<ParticipantResultNotice> = {},
): ParticipantResultNotice => ({
  kind,
  recipientName: "Dana Reyes",
  organizationName: "Kettle Basin Community Action Agency",
  participant: { party: "Ferncliff Housing Alliance", inviter: "Avery Admin" },
  case: { title: "Ferncliff Housing Alliance", processName: "Subaward monitoring", number: 4 },
  requirement: { name: "Quarter 2 reports", asked: "submission" },
  ...extra,
});

const notices: Record<string, NoticeContent> = {
  "participant-first": participant("assigned", {
    participant: { party: "Ferncliff Housing Alliance", inviter: "Avery Admin", introduce: true },
  }),
  "participant-overdue": participant("overdue", {
    requirement: {
      name: "Quarter 2 reports",
      asked: "submission",
      due: "It was due on Monday 29 June 2026.",
      overdue: true,
    },
  }),
  "participant-condition": participant("assigned", {
    requirement: { name: "Send the signed audit", asked: "condition" },
  }),
  "participant-access-code": participant("assigned", {
    requirement: {
      name: "Quarter 2 reports",
      asked: "submission",
      due: "Due Monday 29 June 2026.",
      accessCode: true,
    },
  }),
  // A Return says why and what to fix, and what is still needed (wave 7, outside O2, O3).
  "participant-returned": participant("returned", {
    requirement: {
      name: "Quarter 2 reports",
      asked: "submission",
      due: "Due Monday 29 June 2026.",
      documents: [
        { name: "Financial report", missing: false },
        { name: "Performance report", missing: true },
      ],
    },
    returned: {
      reason: "The performance report covers July only.",
      asks: ["Replace the performance report."],
    },
  }),
  "participant-received": result("received", {
    sent: {
      files: ["q2-financial.pdf", "q2-performance.pdf"],
      note: "Both reports are for April to June.",
      at: "22 October 2026, 14:05 EDT",
    },
  }),
  "participant-accepted": result("accepted"),
  "participant-untitled-no-inviter": participant("resent", {
    participant: { party: "Ferncliff Housing Alliance", inviter: null, introduce: true },
    case: { title: null, processName: "Subaward monitoring", number: 4 },
  }),
  assigned: assignment("assigned"),
  reassigned: assignment("reassigned"),
  returned: assignment("returned", {
    ...toRequester,
    requirement: { name: "Quote", kind: "submission" },
    returned: { ...returnedBy, rationale: "We need a second quote" },
  }),
  "returned-without-reason": assignment("returned", {
    ...toRequester,
    case: untitled,
    requirement: { name: "Quote", kind: "submission" },
    returned: returnedBy,
  }),
  overdue: assignment("overdue", { requirement: { ...overdue } }),
  "assigned-escalated": assignment("assigned", {
    requirement: overdue,
    escalated: true,
  }),
  "assigned-fallback": assignment("assigned", { fallback: true }),
  // Files still missing: the button asks for them, as the page it opens does.
  "assigned-missing": assignment("assigned", {
    requirement: {
      ...approval,
      name: "Single audit obtained",
      kind: "review",
      missing: { types: ["Single audit reporting package"] },
    },
  }),
  resent: assignment("resent"),
  reminder: assignment("reminder"),
  // A reminder a person sent by hand names them, unlike the scheduled one (wave 7, CL-3).
  "reminder-manual": assignment("reminder", { remindedBy: "Riley Requester" }),
  due_soon: assignment("due_soon"),
  "participant-due-soon": participant("due_soon", {
    requirement: {
      name: "Quarter 2 reports",
      asked: "submission",
      due: "Due Monday 29 June 2026.",
      overdue: false,
    },
  }),
  raised: assignment("assigned", {
    ...toRequester,
    requirement: { name: "Deadline tracking failed: Approval", kind: "acknowledgement", raised },
  }),
  "raised-resent": assignment("resent", {
    ...toRequester,
    requirement: { name: "Deadline tracking failed: Approval", kind: "acknowledgement", raised },
  }),
  job_failed: failure({ case: onCase }),
  "job_failed-without-case": failure({ failure: { what: "process Signed quote", attempts: 1 } }),
  invited: invitation(),
  checks_ceiling_raised: ceiling(),
  export_ready: {
    kind: "export_ready",
    ...addressed,
    what: "organization",
    until: new Date("2026-10-28T21:00:00Z"),
    link: {
      url: "https://ofrecord.example.com/auth/sign-in?organization=example&login_hint=approver%40example.com&return_to=%2Fsettings%2Fexports",
    },
  },
  "export_ready-audit-log": {
    kind: "export_ready",
    ...addressed,
    what: "audit_log",
    until: new Date("2026-10-28T21:00:00Z"),
    link: {
      url: "https://ofrecord.example.com/auth/sign-in?organization=example&login_hint=approver%40example.com&return_to=%2Fsettings%2Fexports",
    },
  },
  "export_ready-case-list": {
    kind: "export_ready",
    ...addressed,
    what: "case_list",
    said: "Overdue (12,355 cases, 12,340 when you asked)",
    readAt: new Date("2026-10-21T14:05:07Z"),
    until: new Date("2026-10-28T21:00:00Z"),
    link: {
      url: "https://ofrecord.example.com/auth/sign-in?organization=example&login_hint=approver%40example.com&return_to=%2Fexports%2F0190a000-0000-7000-8000-0000000e0001",
    },
  },
  "checks_ceiling_raised-from-off": ceiling({ from: "off", to: "advise" }),
  delegated: {
    kind: "delegated",
    ...addressed,
    from: "Rowan Reviewer",
    sentence:
      "Rowan Reviewer is away until 29 October 2026. You decide their reviews and approvals in Purchasing and Subrecipient monitoring.",
    link: {
      url: "https://ofrecord.example.com/auth/sign-in?organization=example&login_hint=approver%40example.com&return_to=%2Fwork",
    },
  },
  delegation_ended: {
    kind: "delegation_ended",
    ...addressed,
    from: "Rowan Reviewer",
    sentence: "Rowan Reviewer is back. Their decisions return to them.",
    link: {
      url: "https://ofrecord.example.com/auth/sign-in?organization=example&login_hint=approver%40example.com&return_to=%2Fwork",
    },
  },
  mentioned: comment("mentioned", [
    "@Ada Approver can you check the quote (https://example.com/q) before Friday?",
    "- the total",
    "- the delivery date",
  ]),
  replied: comment("replied", [
    `${"The second quote is lower but ships later. ".repeat(14)}That is all.`,
  ]),
  commented: comment("commented", ["The vendor confirmed the delivery date for 12 June."]),
  decided: decision(),
  meeting_invited: {
    kind: "meeting_invited",
    ...addressed,
    case: onCase,
    byName: "Rowan Reviewer",
    title: "Risk review with Ferncliff",
    when: "20 October 2026, 14:00:00 UTC",
    notice:
      "This meeting is transcribed by OfRecord for the case record, with speech to text by Google Cloud Speech-to-Text. The transcript is kept with the case under its records schedule and is never used to train a model. If you object, say so now and capture stops.",
    link: {
      url: "https://ofrecord.example.com/auth/sign-in?organization=example&login_hint=approver%40example.com&return_to=%2Fprojects%2Fpurchasing%2Fcases%2F0190a000-0000-7000-8000-000000000001%2Fmeetings%2F0190a000-0000-7000-8000-0000000000m1",
    },
  },
  "decided-untitled": decision({ case: untitled, outcome: "Approve with conditions" }),
  view_matched: {
    kind: "view_matched",
    ...addressed,
    case: onCase,
    view: "Large purchases",
    link: { url: signIn("/projects/purchasing/cases/0190a000-0000-7000-8000-000000000001") },
  },
  no_one_able: {
    kind: "no_one_able",
    ...addressed,
    case: onCase,
    requirement: "Site visit",
    cause: "No one holds the Program officer role.",
    link: {
      url: signIn(
        "/projects/purchasing/cases/0190a000-0000-7000-8000-000000000001?requirement=site",
      ),
    },
  },
  digest: digest(),
  "digest-one-case": digest({ cases: digest().cases.slice(0, 1), ceilings: [] }),
  "digest-mixed": digest({
    cases: [
      ...digest().cases,
      {
        case: { ...onCase, number: 13, title: "Contoso Supplies" },
        lines: [
          "Rowan Reviewer chose Approve on Legal review.",
          "Avery Admin commented: The vendor confirmed the delivery date.",
        ],
        link: { url: signIn("/projects/purchasing/cases/c3?requirement=legal") },
      },
    ],
    news: ["comments", "decisions"],
  }),
  "digest-decisions": digest({
    cases: [
      {
        case: onCase,
        lines: ["Ada Approver chose Reject on Approval."],
        link: { url: signIn("/projects/purchasing/cases/c1?requirement=approval") },
      },
    ],
    news: ["decisions"],
    ceilings: [],
  }),
  "digest-view-matches": digest({
    cases: [
      {
        case: onCase,
        lines: ["Now matches Large purchases."],
        link: { url: signIn("/projects/purchasing/cases/c1") },
      },
    ],
    news: ["view matches"],
    ceilings: [],
  }),
};
/** The distinct shapes of the HTML; every kind's text is committed. */
const htmlShapes = new Set([
  "participant-first",
  "digest",
  "assigned",
  "returned-without-reason",
  "job_failed-without-case",
  "invited",
  "checks_ceiling_raised",
  "export_ready",
  "delegated",
  "delegation_ended",
  "mentioned",
  "decided",
  "meeting_invited",
  "participant-returned",
]);

const entities: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};
/** The line a mail client previews, hidden in the body's first element (wave 7, outside O1). */
const PREHEADER = /^\s*<div style="display:none;[^"]*">([^<]*)<\/div>/;
const preheaderOf = (html: string) =>
  PREHEADER.exec(/<body[^>]*>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "")?.[1]?.split("\u2007")[0];

/** The text a reader sees in the HTML, one line per element, in order; the hidden preview line is no one's. */
const shown = (html: string) =>
  (/<body[^>]*>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "")
    .replace(PREHEADER, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => entities[e] ?? e)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

describe("notice templates", () => {
  for (const [name, content] of Object.entries(notices)) {
    it(`renders ${name} as committed`, async () => {
      const { subject, text, html } = renderNotice(content);
      await expect(`${subject}\n${text}\n`).toMatchFileSnapshot(`./__notices__/${name}.txt`);
      if (htmlShapes.has(name)) {
        await expect(html).toMatchFileSnapshot(`./__notices__/${name}.html`);
      }
    });

    it(`says the same in the same order in the text and the HTML of ${name}`, () => {
      const { text, html } = renderNotice(content);
      const about = "case" in content ? content.case : undefined;
      const onCaseFacts = about && "facts" in about ? (about as NoticeCase).facts : [];
      const facts = new Map(onCaseFacts.map((f) => [`${f.label}: ${f.value}`, f]));
      // A summary's section links by its words in the HTML; the text spells out the address.
      const behindLinks = new Set(
        content.kind === "digest"
          ? [...content.cases, ...content.ceilings].map((g) => g.link.url)
          : [],
      );
      const expected = text
        .split("\n")
        .filter((l) => l && !behindLinks.has(l))
        // The text marks a quoted comment's lines as mail quotes and a list's items with a dash; the
        // HTML sets them off by a rule and as list items.
        .map((l) => (l.startsWith("> ") ? l.slice(2) : l.replace(/^- /, "")))
        .flatMap((l) => {
          const fact = facts.get(l);
          return fact ? [fact.label, fact.value] : [l];
        });
      expect(shown(html).filter((l) => l !== "Or copy this link into your browser:")).toEqual(
        expected,
      );
    });
  }

  it("tells a participant only what is asked of them, from their organization's name (2)", () => {
    const { subject, text, html } = renderNotice(notices["participant-first"] as NoticeContent);
    // The act, the ask, the Party, and the day lead; the Organization is who it is from (O1).
    expect(subject).toBe("Submit: Quarter 2 reports for Ferncliff Housing Alliance, due 29 Jun");
    // The deadline as it stands now rides the preview, since later mail keeps the first subject (S5).
    expect(preheaderOf(html)).toBe(
      "Still needed: financial report and performance report. Due Monday 29 June 2026. No account needed.",
    );
    expect(text).toContain(
      "Avery Admin at Kettle Basin Community Action Agency added you as a contact for Ferncliff Housing Alliance.",
    );
    expect(text).toContain("Replies go to Avery Admin at Kettle Basin Community Action Agency.");
    expect(renderNotice(notices["participant-overdue"] as NoticeContent).text).not.toContain(
      "added you as a contact",
    );
    const alone = renderNotice(notices["participant-untitled-no-inviter"] as NoticeContent).text;
    expect(alone).toContain(
      "Kettle Basin Community Action Agency added you as a contact for Ferncliff Housing Alliance.",
    );
    expect(alone).toContain("Do not reply to this email; use the link.");
  });

  it("quotes a Return's reason and lists what to fix, and previews it (wave 7, outside O2)", () => {
    const { text, html } = renderNotice(notices["participant-returned"] as NoticeContent);
    expect(preheaderOf(html)).toBe("Sent back: The performance report covers July only.");
    expect(text).toContain("> The performance report covers July only.");
    expect(text).toContain("What to fix:\n- Replace the performance report.");
    expect(text).toContain("Still needed: performance report. Received: financial report.");
  });

  it("ends a Member's notice with why they got it, that replies go nowhere, and where to change it (ET-7)", () => {
    const asked = renderNotice(assignment("assigned")).text;
    expect(asked).toContain("You got this because Approval is waiting on you.");
    expect(asked).toContain("Do not reply to this email; use the link.");
    const settingsUrl =
      "https://ofrecord.example.com/auth/sign-in?return_to=%2Fsettings%2Fnotifications";
    const mention = renderNotice({
      ...(notices.mentioned as NoticeContent),
      settingsUrl,
    } as NoticeContent).text;
    expect(mention).toContain(`Change what OfRecord emails you: ${settingsUrl}`);
  });

  it("names the item in a member's subject: the ask, the title, and the first key fact", () => {
    // A title the requester typed reaches the subject on one line, so it cannot add a header.
    const typed = { ...onCase, title: "Laptops\r\nBcc: x\u2028(Case 12)" };
    expect(renderNotice(assignment("assigned", { case: typed })).subject).toBe(
      "Approve: Laptops Bcc: x (Case 12), 30,000.00 USD",
    );
    expect(renderNotice(assignment("assigned", { case: untitled })).subject).toBe(
      "Approve: Purchase request (Case 12), 30,000.00 USD",
    );
    const long = {
      ...onCase,
      title: "Ergonomic standing desks and monitor arms for the third floor design studio",
      facts: [{ label: "Reason", value: "Three designers join in July,\nand two more in August." }],
    };
    expect(renderNotice(assignment("assigned", { case: long })).subject).toBe(
      "Approve: Ergonomic standing desks and monitor arms for the third…, Three designers join in July, and two…",
    );
    expect(renderNotice(assignment("overdue")).subject).toBe(
      "Overdue: Designer laptops, 30,000.00 USD",
    );
    expect(renderNotice(notices.job_failed as NoticeContent).subject).toBe(
      "Designer laptops, 30,000.00 USD",
    );
    // A comment's text stays in the body: the subject names the case alone.
    const mention = renderNotice(notices.mentioned as NoticeContent);
    expect(mention.subject).toBe("Designer laptops, 30,000.00 USD");
    expect(mention.subject).not.toContain("quote");
    expect(renderNotice(notices["job_failed-without-case"] as NoticeContent).subject).toBe(
      "OfRecord could not process Signed quote",
    );
    expect(renderNotice(notices.invited as NoticeContent).subject).toBe(
      "Riley Requester invited you to Example",
    );
    expect(renderNotice(ceiling()).subject).toBe("Checks can do more in Example");
    // The summary says what it holds, so the inbox reads it unopened.
    expect(renderNotice(digest()).subject).toBe(
      "Your OfRecord summary: 2 cases with new comments and checks can do more",
    );
    expect(renderNotice(notices["digest-one-case"] as NoticeContent).subject).toBe(
      "Your OfRecord summary: 1 case with new comments",
    );
    expect(renderNotice(notices["digest-mixed"] as NoticeContent).subject).toBe(
      "Your OfRecord summary: 3 cases with new comments and decisions, and checks can do more",
    );
    expect(renderNotice(notices["digest-decisions"] as NoticeContent).subject).toBe(
      "Your OfRecord summary: 1 case with new decisions",
    );
    // A decision and a comment on a followed case name the item too, and no comment text.
    expect(renderNotice(decision()).subject).toBe("Designer laptops, 30,000.00 USD");
    expect(renderNotice(comment("commented", ["Hi."])).subject).toBe(
      "Designer laptops, 30,000.00 USD",
    );
    // The operator's new organization invites its administrator from no one.
    expect(renderNotice(invitation({ inviterName: null })).text).toContain(
      "You are the administrator of Example on OfRecord.",
    );
  });

  it("ends a quote whose lines fill 600 characters exactly without a lone mark", () => {
    const { text } = renderNotice(comment("mentioned", ["a".repeat(300), "b".repeat(300), "c"]));
    expect(text).toContain(`> ${"b".repeat(300)}\nThe comment continues on the case.`);
  });

  it("says after the lead who set a condition and its hint (2)", () => {
    const condition =
      "Rowan Reviewer set a condition on Legal review on 1 June 2026: Provide the insurance certificate. Name what the vendor must send. It blocks the Approved milestone until it is met.";
    const { text } = renderNotice(
      assignment("assigned", {
        requirement: {
          name: "Provide the insurance certificate",
          kind: "submission",
          condition,
          overdue: false,
        },
      }),
    );
    expect(text).toMatch(/^Provide the insurance certificate is waiting on you\.\n+Rowan Reviewer/);
    expect(text).toContain(condition);
  });

  it("paints an overdue date in the warning colour", () => {
    expect(renderNotice(notices.overdue as NoticeContent).html).toContain(
      `color:${palette.light.warning};">It was due on 30 September 2026, 6 months after Audit accepted.</p>`,
    );
  });

  it("escapes every value exactly once", () => {
    const hostile = {
      title: "R&D <laptops>",
      processName: "P&L <review>",
      requirement: "Q&A <sign-off>",
      label: "Cost & <tax>",
      value: "1 & <2>",
      byName: "Sam & <Lee>",
      fromName: "Final & <check>",
      rationale: "Too & <much>",
      what: "read A&B <file>",
      recipient: 'Ada & "<Approver>"',
      organization: "R&D <Ltd>",
      inviter: "Kim & <Co>",
    };
    const k: NoticeCase = {
      ...onCase,
      title: hostile.title,
      processName: hostile.processName,
      facts: [{ label: hostile.label, value: hostile.value }],
    };
    const people = { recipientName: hostile.recipient, organizationName: hostile.organization };
    const rendered = [
      assignment("returned", {
        ...people,
        case: k,
        requirement: { name: hostile.requirement, kind: "submission" },
        returned: {
          byName: hostile.byName,
          fromName: hostile.fromName,
          rationale: hostile.rationale,
        },
      }),
      failure({ ...people, failure: { what: hostile.what, attempts: 1 } }),
      invitation({ ...people, inviterName: hostile.inviter }),
      ceiling(people),
    ].map(renderNotice);
    const html = rendered.map((r) => r.html).join("\n");
    const text = rendered.map((r) => r.text).join("\n");
    for (const value of Object.values(hostile)) {
      expect(html, value).toContain(escapeHtml(value));
      expect(html, value).not.toContain(value);
      expect(text, value).toContain(value);
    }
    expect(html).not.toMatch(/&amp;(?:amp|lt|gt|quot|#39);/);
    for (const { subject, html: one } of rendered) {
      expect(one).toContain(`<title>${escapeHtml(subject)}</title>`);
    }
  });
});
