import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { Clock } from "@ofrecord/ports";
import type { CheckRunView } from "@ofrecord/schemas";
import type { LandingView, ParticipantView } from "@ofrecord/service";
import { escapeHtml } from "@ofrecord/service/testing";
import { arbitraryValues, coloursOutsideTheme } from "@ofrecord/ui/testing/colours";
import { Hono } from "hono";
import "@testing-library/jest-dom/vitest";
import { CHECK_REASON_FIELD_LABEL } from "@ofrecord/schemas/lists";
import { within } from "@testing-library/dom";
import { describe, expect, it } from "vitest";
import { type AuthDeps, bindAuth } from "./auth.ts";
import {
  connectCodePage,
  connectConfirmPage,
  connectedPage,
  connectRefusedPage,
  connectSignInPage,
  slackRefusedPage,
} from "./chat-pages.ts";
import {
  accessCodePage,
  decidedPage,
  landingPage,
  participantDonePage,
  participantPage,
  rejectionPage,
  signInPage,
} from "./email-pages.ts";
import { notice, pageHeaders } from "./pages.ts";
import { formPage, notOffered, refusedPage } from "./sign-up.ts";
import * as ui from "./styles/classes.gen.ts";
import { screenOf } from "./testing/dom.ts";
import { classesOf, undefinedClasses } from "./testing/page-classes.ts";
import { keysPage, notVerifiedPage, verifiedPage, verifyFormPage } from "./verify.ts";

/**
 * Every view the server renders, from fixtures: each class it uses is a selector in the built
 * stylesheet, it carries no style attribute and no script, and its policy allows the one
 * `<style>` element it carries by that element's hash.
 */
const heading = {
  title: "Northwind Traders",
  untitled: false,
  processName: "Purchase request",
  number: 12,
  started: "Started by Rowan Requester on 20 September 2026.",
};
const view: LandingView = {
  link: { id: "l1", life: "This link works once, until 27 October 2026." },
  recipient: {
    actorId: "a1",
    name: "Ada Approver",
    email: "ada@example.com",
    whyYouMayAct: "You hold the Approver role in Purchasing.",
  },
  organization: { name: "Acme", slug: "acme" },
  case: {
    id: "c1",
    ...heading,
    facts: [
      { label: "Amount", value: "30,000.00 USD" },
      { label: "Vendor", value: "Northwind" },
    ],
    moreFacts: [],
  },
  requirement: {
    id: "approval",
    name: "Approval",
    kind: "approval",
    whyRequired: "Approval applies to every case, under Delegation of authority.",
    explanation: "Waiting on you.",
    status: "open",
    due: "It was due 2 days ago.",
    overdue: true,
    waitingOn: [],
    missing: [],
    checklist: [],
  },
  // In the order the read model gives them: toward no Requirement first, then by Requirement.
  evidence: [
    {
      id: "e0",
      label: "Purchase request",
      kind: "form_response",
      downloadable: false,
      inFacts: true,
    },
    {
      id: "e1",
      label: "Quote",
      kind: "document",
      file: "PDF, 240 KB",
      downloadable: true,
      inFacts: false,
    },
    {
      id: "e2",
      label: "Justification",
      kind: "document",
      version: "Version 2, replaces version 1",
      file: "Word document, 18 KB",
      towardName: "Budget review",
      downloadable: false,
      inFacts: false,
    },
  ],
  // Listed as a Requirement may list them: the page puts the satisfying Outcome first.
  outcomes: [
    { name: "Reject", effect: "rejects", rationaleRequired: true },
    { name: "Approve", effect: "satisfies", rationaleRequired: false },
    { name: "Return", effect: "returns", rationaleRequired: true },
  ],
  reasonHelp: "Needed for Reject and Return.",
  upload: {
    allowed: true,
    accepts: [
      { slug: "quote", name: "Quote", missing: true, returned: false, replaces: null },
      {
        slug: "budget",
        name: "Budget",
        missing: false,
        returned: false,
        replaces: {
          id: "d1",
          name: "Budget sheet",
          sentence: "Any budget added becomes a new version of Budget sheet.",
        },
      },
    ],
    maxBytes: 32 * 1024 * 1024,
    stillNeeded: "Add what is still needed: Quote.",
  },
  cantDo: { told: ["Rowan Requester"] },
  signIn: {
    required: false,
    satisfied: true,
    href: "/auth/sign-in?organization=acme",
    sentence: "This decision needs you to sign in first.",
  },
  comments: [
    {
      id: "m1",
      author: "Rowan Reviewer",
      at: "26 September 2026, 14:05 UTC",
      body: "**Please** attach the [signed quote](https://example.com/q) <b>now</b>, @[Ada](actor:0190a000-0000-7000-8000-0000000000a1).\n\n- one\n- two\n\n> quoted\n\n```\ncode\n```",
      replies: [
        {
          id: "m2",
          author: "Ada Approver",
          at: "26 September 2026, 15:00 UTC",
          body: "Done.",
          replies: [],
        },
        {
          id: "m3",
          author: "Riley Requester",
          at: "26 September 2026, 15:30 UTC",
          body: null,
          deletedBy: "Avery Admin",
          replies: [],
        },
      ],
    },
    {
      id: "m4",
      author: "Ada Approver",
      at: "27 September 2026, 9:00 UTC",
      body: null,
      replies: [],
    },
  ],
  earlierText: "3 earlier comments are not shown.",
  names: (id) => (id === "0190a000-0000-7000-8000-0000000000a1" ? "Ada Approver" : "Someone"),
  mayComment: true,
  checks: null,
  asks: null,
};
/** What a Return may ask for, named by hand (A). */
const asks: LandingView["asks"] = {
  candidates: [
    { about: { document: "quote" }, text: "Replace the quote.", outcomes: ["Return"] },
    { about: { field: "vendor" }, text: "Change Vendor.", outcomes: ["Return"] },
  ],
};
const quoteAsk = JSON.stringify({ about: { document: "quote" }, outcomes: ["Return"] });
const notAsked = {
  asks: { given: [quoteAsk], problem: "That is not something this return can ask for." },
};
/** A submission whose Check found a concern that would hold its submit (A). */
const runId = "0190a000-0000-7000-8000-0000000000c1";
const checks: LandingView["checks"] = {
  summary: "Before you submit: 1 thing a reviewer may send back.",
  items: [
    {
      run: { requester_sentence: "The check Vendor on quote found a concern." } as CheckRunView,
      held: {
        check_run_id: runId,
        check_id: "vendor-on-quote",
        check_name: "Vendor on quote",
        requirement_id: "documents",
        requirement_name: "Quote",
        result: "concern",
        ask_id: null,
        sentence: "The check Vendor on quote found a concern.",
        prompt: "Fix this, or give a reason to submit anyway. The reviewer will see your reason.",
      },
    },
    { run: { requester_sentence: null } as CheckRunView, held: null },
  ],
};
/** A Return's ask the resubmission has still to do, held under `require` (A). */
const askRunId = "0190a000-0000-7000-8000-0000000000c2";
const asked: LandingView["checks"] = {
  summary: "Before you submit: 1 thing a reviewer may send back.",
  items: [
    {
      run: { requester_sentence: "Still to do: Replace the quote." } as CheckRunView,
      held: {
        check_run_id: askRunId,
        check_id: "ask:document:quote",
        check_name: "Replace the quote.",
        requirement_id: "documents",
        requirement_name: "Quote",
        result: "concern",
        ask_id: "1",
        sentence: "Still to do: Replace the quote.",
        prompt: "Fix this, or give a reason to submit anyway. The reviewer will see your reason.",
      },
    },
  ],
};

const app = new Hono();
app.use("*", pageHeaders);
app.get("/failure", (c) => notice(c, 500, "Something went wrong", "Nothing was recorded."));
app.get("/verify", (c) => verifyFormPage(c));
app.get("/verify/none", (c) => notVerifiedPage(c, "a".repeat(64)));
app.get("/verify/match", (c) =>
  verifiedPage(c, "a".repeat(64), {
    matches: true,
    case_numbers: [19],
    generated_at: ["2026-10-12T14:05:09.000Z", "2026-10-13T09:00:00.000Z"],
    signing_key_ids: ["b".repeat(64), "b".repeat(64)],
    timestamps: [{ at: "2026-10-12T14:05:10.000Z", authority: "timestamp.example" }, null],
  }),
);
app.get("/verify/keys", (c) =>
  keysPage(c, [
    {
      id: "c".repeat(64),
      algorithm: "ES256",
      public_key_pem: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
      certificate_pem: "",
      active_from: "2026-10-13T09:00:00.000Z",
      retired_at: null,
    },
    {
      id: "b".repeat(64),
      algorithm: "ES256",
      public_key_pem: "-----BEGIN PUBLIC KEY-----\nBBBB\n-----END PUBLIC KEY-----\n",
      certificate_pem: "",
      active_from: "2026-01-01T00:00:00.000Z",
      retired_at: "2026-10-13T09:00:00.000Z",
    },
  ]),
);
app.get("/unknown", (c) => rejectionPage(c, "s", "unknown"));
app.get("/expired", (c) => rejectionPage(c, "s", "expired", undefined, { organization: "Acme" }));
app.get("/used", (c) =>
  rejectionPage(c, "s", "used", undefined, {
    organization: "Acme",
    used: {
      recipient: "Ada Approver",
      case: heading,
      decided: "You chose Approve on 27 September 2026.",
      next: { open: [] },
      facts: [],
      moreFacts: [],
    },
  }),
);
app.get("/used/unnamed", (c) => rejectionPage(c, "s", "used", undefined, { organization: "Acme" }));
app.get("/used/participant", (c) =>
  rejectionPage(c, "s", "used", undefined, {
    organization: org,
    used: {
      recipient: "Dana Reyes",
      title: "Ferncliff Housing Alliance",
      caseLine: "Subaward monitoring, Case 4",
      decided: "You sent Quarter 2 reports on 27 September 2026.",
      standing:
        "Kettle Basin Community Action Agency is looking at it. If it needs more, you will get a new email.",
      files: ["q2-financial.pdf", "q2-performance.pdf"],
      again: false,
    },
  }),
);
app.get("/used/participant/held", (c) =>
  rejectionPage(c, "s", "used", undefined, {
    organization: org,
    used: {
      recipient: "Dana Reyes",
      title: null,
      caseLine: "",
      files: [],
      again: true,
      held: true,
    },
  }),
);
app.get("/used/participant/again", (c) =>
  rejectionPage(c, "s", "used", undefined, {
    organization: org,
    used: {
      recipient: "Dana Reyes",
      title: "Ferncliff Housing Alliance",
      caseLine: "Subaward monitoring, Case 4",
      decided: "You sent Quarter 2 reports on 27 September 2026.",
      standing:
        "Kettle Basin Community Action Agency sent it back, so it needs you again. Ask for a new link below.",
      files: [],
      again: true,
    },
  }),
);
app.get("/sign-in", (c) =>
  signInPage(c, 403, {
    organization: "Acme",
    recipient: "Ada Approver",
    signIn: view.signIn,
  }),
);
app.get("/someone-else", (c) =>
  signInPage(c, 403, {
    organization: "Acme",
    recipient: "Ada Approver",
    signedInAs: "Rowan Reviewer",
    signIn: view.signIn,
  }),
);
app.get("/landing/sign-in", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    signIn: { ...view.signIn, required: true, satisfied: false },
  }),
);
app.get("/landing/cannot-decide", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    outcomes: [],
    upload: { ...view.upload, allowed: false },
    cannotDecide: "Legal review must finish first.",
    case: { ...view.case, ended: "This case ended on 3 May 2026 as withdrawn." },
  }),
);
app.get("/landing/outcomes", (c) => landingPage(c, 200, "s", view));
// A task an operation completes (wave 7): no Outcome, and the code is set through sign-in.
app.get("/landing/task", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    outcomes: [],
    upload: { ...view.upload, allowed: false },
    task: {
      sentence: "Dana Reyes's email is held until you set their access code.",
      action: "Set the code",
      href: "/auth/sign-in?organization=acme&return_to=%2Fprojects%2Fsubawards%2Fcases%2Fc1%3Frequirement%3Daccess-code-needed-d1",
    },
  }),
);
app.get("/landing/more-facts", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    case: {
      ...view.case,
      moreFacts: [
        { label: "Urgent", value: "No" },
        { label: "Category", value: "Equipment" },
      ],
    },
  }),
);
app.get("/landing/replacing", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    upload: { ...view.upload, accepts: view.upload.accepts.filter((t) => t.replaces) },
  }),
);
app.get("/landing/no-reason", (c) =>
  landingPage(c, 422, "s", view, {
    refusal: { code: "rationale-required", message: "Reject on Approval needs a reason." },
  }),
);
app.get("/landing/refused", (c) =>
  landingPage(c, 422, "s", view, {
    uploadRefusal: "Choose a file to add. Nothing was added.",
    refusal: { code: "evidence-replaced", message: "The evidence cited has been replaced." },
    rationale: 'Over <b>"budget"</b> & late.',
  }),
);
// A decision refused for a file missing on a page that takes none: said as not recorded (minor 11).
app.get("/landing/missing-no-upload", (c) =>
  landingPage(
    c,
    422,
    "s",
    { ...view, upload: { ...view.upload, allowed: false } },
    { missingAsk: "Add the quote." },
  ),
);
app.get("/landing/done", (c) => landingPage(c, 200, "s", view, { done: "file" }));
// "Can't do this?": with the way to reassign, sent, and refused with the reason kept.
const reassigning = {
  ...view,
  cantDo: { told: ["Rowan Requester"], reassign: "/auth/sign-in?organization=acme&return_to=%2Fp" },
};
app.get("/landing/cant-reassign", (c) => landingPage(c, 200, "s", reassigning));
// Others asked may decide it: Step aside, not telling anyone to reassign (outside O25).
const aside = {
  ...view,
  cantDo: {
    told: ["Rowan Requester"],
    aside: { others: ["Avery Admin"], kind: "approval" as const },
  },
};
app.get("/landing/cant-aside", (c) => landingPage(c, 200, "s", aside));
app.get("/landing/cant-aside-done", (c) => landingPage(c, 200, "s", aside, { done: "aside" }));
app.get("/landing/cant-sent", (c) => landingPage(c, 200, "s", view, { done: "cant" }));
app.get("/landing/cant-refused", (c) =>
  landingPage(c, 400, "s", view, {
    cant: { text: "Away <b>until</b> Monday", problem: "Say why, so they can ask someone else." },
  }),
);
app.get("/landing/cant-reassign-only", (c) =>
  landingPage(c, 200, "s", { ...reassigning, mayComment: false }),
);
app.get("/landing/no-comment", (c) => landingPage(c, 200, "s", { ...view, mayComment: false }));
// The comment form, idle in every view above; here refused and too long, with the text kept.
app.get("/landing/comment-refused", (c) =>
  landingPage(c, 400, "s", view, {
    comment: { text: "Please look, @[Kit](actor:x).", problem: "Kit Other cannot see this case." },
  }),
);
app.get("/landing/comment-too-long", (c) =>
  landingPage(c, 400, "s", view, {
    comment: { text: "x".repeat(10_001), problem: "A comment is at most 10,000 characters." },
  }),
);
app.get("/landing/acknowledge", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    outcomes: [{ name: "Acknowledge", effect: "satisfies", rationaleRequired: false }],
    reasonHelp: "Optional.",
  }),
);
app.get("/landing/checks", (c) => landingPage(c, 200, "s", { ...view, checks }));
app.get("/landing/conditions-checks", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    checks,
    requirement: {
      ...view.requirement,
      checklist: [
        { kind: "checks", met: false, sentence: "The check Vendor on quote found a concern." },
        { kind: "separation", met: true, sentence: "You did not submit this case." },
      ],
    },
  }),
);
app.get("/landing/conditions-found", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    requirement: {
      ...view.requirement,
      concerns: [
        {
          id: "0190a000-0000-7000-8000-0000000c0de1",
          name: "Vendor on quote",
          sentence:
            "The check Vendor on quote found a concern. The quote names Kestrel Networks Ltd, the request Kestrel Networks.",
          trackRecord: null,
        },
      ],
      checklist: [
        { kind: "checks", met: false, sentence: "The check Vendor on quote found a concern." },
        { kind: "separation", met: true, sentence: "You did not submit this case." },
      ],
    },
  }),
);
app.get("/landing/conditions-concern", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    requirement: {
      ...view.requirement,
      checklist: [
        { kind: "checks", met: false, sentence: "The check Vendor on quote found a concern." },
      ],
    },
  }),
);
app.get("/landing/conditions", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    requirement: {
      ...view.requirement,
      checklist: [
        { kind: "evidence", met: true, sentence: "Everything it asks for is added: Desk quote." },
        { kind: "separation", met: true, sentence: "You did not submit this case." },
        { kind: "deadline", met: false, sentence: "It was due 2 days ago." },
        { kind: "others", met: false, sentence: "After yours, 1 more approval is needed." },
      ],
      checklistSummary: "2 things to look at before you decide.",
    },
  }),
);
app.get("/landing/held", (c) =>
  landingPage(
    c,
    400,
    "s",
    { ...view, checks },
    {
      checks: {
        given: [{ runId, kind: "other", reason: "" }],
        problems: { [runId]: "Enter a reason." },
      },
    },
  ),
);
app.get("/landing/held-ask", (c) =>
  landingPage(c, 422, "s", { ...view, checks: asked }, { checks: { given: [], problems: {} } }),
);
app.get("/landing/asks", (c) => landingPage(c, 200, "s", { ...view, asks }));
const missingQuote = {
  ...view.requirement,
  missing: ["The quote is missing."],
  checklist: [{ kind: "evidence" as const, met: false, sentence: "The quote is missing." }],
  checklistSummary: "1 thing to look at before you decide.",
};
// The page takes the file: Approve stays, and the bar says to add it first.
app.get("/landing/blocked-here", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    requirement: {
      ...missingQuote,
      blocked: { sentence: "Add the quote above, then Approve.", here: true },
    },
  }),
);
// Someone else adds it: Approve is disabled, described by what is missing.
app.get("/landing/blocked", (c) =>
  landingPage(c, 200, "s", {
    ...view,
    upload: { ...view.upload, allowed: false },
    requirement: { ...missingQuote, blocked: { sentence: "The quote is missing.", here: false } },
  }),
);
app.get("/landing/asks-refused", (c) => landingPage(c, 400, "s", { ...view, asks }, notAsked));
app.get("/landing/asks-stray", (c) => landingPage(c, 400, "s", view, notAsked));
app.get("/decided", (c) =>
  decidedPage(c, {
    organization: "Acme",
    recipient: "Ada Approver",
    case: heading,
    decided: "You chose Approve on 27 September 2026.",
    next: { ended: "This case ended on 27 September 2026 as approved.", open: [] },
    reason: "Within budget.",
    facts: view.case.facts,
    moreFacts: [{ label: "Urgent", value: "No" }],
  }),
);
const org = "Kettle Basin Community Action Agency";
const participant: ParticipantView = {
  link: { id: "l2", life: "This link works once, until 27 October 2026." },
  recipient: { actorId: "dana", name: "Dana Reyes", email: "dana@ferncliff.example" },
  organization: { name: org, slug: "kettle" },
  case: {
    id: "c4",
    title: "Ferncliff Housing Alliance",
    processName: "Subaward monitoring",
    number: 4,
  },
  caseLine: "Subaward monitoring, Case 4",
  ask: `${org} asks Ferncliff Housing Alliance for Quarter 2 reports.`,
  blocked: {
    sentence: "Add the financial report and performance report above, then Submit.",
    here: true,
  },
  requirement: {
    id: "q2",
    name: "Quarter 2 reports",
    kind: "submission",
    hint: "Add the quarter's financial report and performance report, then submit.",
    due: "Due on 30 October 2026.",
    overdue: false,
    status: "open",
    missing: ["The financial report is missing.", "The performance report is missing."],
  },
  returned: null,
  needed: [
    { slug: "financial-report", name: "Financial report", missing: true },
    { slug: "performance-report", name: "Performance report", missing: true },
  ],
  evidence: [],
  next: `${org} looks at it next. If it needs more, you will get a new email.`,
  done: "Sent",
  addedYou: `Avery Admin at ${org} added you for Ferncliff Housing Alliance.`,
  outcomes: [{ name: "Submit", effect: "satisfies", rationaleRequired: false }],
  noteHelp: `Anything ${org} should know.`,
  upload: {
    allowed: true,
    accepts: [
      {
        slug: "financial-report",
        name: "Financial report",
        missing: true,
        returned: false,
        replaces: null,
      },
      {
        slug: "performance-report",
        name: "Performance report",
        missing: true,
        returned: false,
        replaces: null,
      },
    ],
    maxBytes: 10 * 1024 * 1024,
  },
};
const files: ParticipantView["evidence"] = [
  {
    id: "e1",
    label: "Q2 financial report",
    typeSlug: "financial-report",
    when: "12 September 2026",
    file: "PDF, 240 KB",
    downloadable: true,
  },
  {
    id: "e2",
    label: "performance.pdf",
    typeSlug: "performance-report",
    when: "11 September 2026",
    file: "PDF, 120 KB",
    added: `Added by ${org}.`,
    downloadable: false,
  },
];
const { blocked: _blocked, ...unblocked } = participant;
const ready: ParticipantView = {
  ...unblocked,
  needed: participant.needed.map((t) => ({ ...t, missing: false })),
  upload: {
    ...participant.upload,
    accepts: participant.upload.accepts.map((t) => ({ ...t, missing: false })),
  },
  requirement: { ...participant.requirement, missing: [] },
  evidence: files,
  ready: `Everything asked for is here. Submit sends it to ${org}.`,
};
// Nothing the page shows takes a file: Submit is disabled, described by what is missing.
const stuck: ParticipantView = {
  ...participant,
  upload: { ...participant.upload, allowed: false },
  blocked: { sentence: "The financial report is missing.", here: false },
};
const oneMissing: ParticipantView = {
  ...participant,
  needed: [
    participant.needed[0],
    { ...participant.needed[1], missing: false },
  ] as ParticipantView["needed"],
  upload: {
    ...participant.upload,
    accepts: [
      participant.upload.accepts[0],
      { ...participant.upload.accepts[1], missing: false },
    ] as ParticipantView["upload"]["accepts"],
  },
  evidence: [files[1]] as ParticipantView["evidence"],
};
const returned: ParticipantView = {
  ...ready,
  returned: {
    by: "Rowan Reviewer",
    at: new Date("2026-10-14T12:00:00Z"),
    reason: "The performance report covers July only.",
    lead: "Rowan Reviewer sent this back and asked for 1 thing.",
    asks: [{ id: "k1", text: "Send a performance report for the whole quarter", sentence: "x" }],
  },
};
app.get("/participant", (c) => participantPage(c, 200, "s", participant));
// The access code's page (wave 7): asked, a wrong code, none set yet, and locked.
const gate = {
  organization: "Kettle Basin Community Action Agency",
  recipient: "Dana Reyes",
  inviter: "Avery Admin",
  left: 5,
};
app.get("/participant/code", (c) => accessCodePage(c, 200, "s", { ...gate, state: "ask" }));
app.get("/participant/code-wrong", (c) =>
  accessCodePage(
    c,
    422,
    "s",
    { ...gate, state: "ask", left: 4 },
    "That code is not right. 4 tries left.",
  ),
);
app.get("/participant/code-unset", (c) => accessCodePage(c, 200, "s", { ...gate, state: "unset" }));
app.get("/participant/code-locked", (c) =>
  accessCodePage(c, 403, "s", { ...gate, state: "locked", left: 0 }),
);
app.get("/participant/one-missing", (c) =>
  participantPage(c, 200, "s", oneMissing, { done: "file" }),
);
app.get("/participant/ready", (c) => participantPage(c, 200, "s", ready));
app.get("/participant/stuck", (c) => participantPage(c, 200, "s", stuck));
app.get("/participant/returned", (c) => participantPage(c, 200, "s", returned));
// The type the Return asks for again: its old file sent back, its field to replace it (ET-10).
app.get("/participant/returned-file", (c) =>
  participantPage(c, 200, "s", {
    ...returned,
    blocked: { sentence: "Add the performance report above, then Submit.", here: true },
    needed: [
      returned.needed[0],
      { ...(returned.needed[1] as ParticipantView["needed"][number]), missing: true },
    ] as ParticipantView["needed"],
    evidence: [
      files[0],
      {
        ...(files[1] as ParticipantView["evidence"][number]),
        added: undefined,
        sentBack: "14 October 2026",
      },
    ] as ParticipantView["evidence"],
  }),
);
app.get("/participant/refused", (c) =>
  participantPage(c, 422, "s", participant, {
    refusal: { code: "evidence-missing", message: "The financial report is missing." },
    uploadRefusal: "Choose a file to add.",
  }),
);
app.get("/participant/missing-no-upload", (c) =>
  participantPage(
    c,
    422,
    "s",
    { ...participant, upload: { ...participant.upload, accepts: [], allowed: false } },
    { missingAsk: "Add the financial report." },
  ),
);
app.get("/participant/acknowledge", (c) =>
  participantPage(c, 200, "s", {
    ...participant,
    ask: `${org} asks Ferncliff Housing Alliance to acknowledge Closeout notice.`,
    requirement: { ...participant.requirement, kind: "acknowledgement", missing: [] },
    needed: [],
    upload: { ...participant.upload, accepts: [], allowed: false },
    outcomes: [{ name: "Acknowledge", effect: "satisfies", rationaleRequired: false }],
  }),
);
// A Condition counts evidence and names no type: every type its Process asks for, none ticked.
const { hint: _hint, ...conditionRequirement } = participant.requirement;
app.get("/participant/condition", (c) =>
  participantPage(c, 200, "s", {
    ...participant,
    ask: `${org} asks Ferncliff Housing Alliance to meet a condition.`,
    condition: "Send the general ledger detail.",
    requirement: { ...conditionRequirement, missing: ["1 more piece of evidence is missing."] },
    needed: [],
  }),
);
// A condition whose process lets one type through: chosen, so nothing asks what only one answers.
app.get("/participant/condition-one-type", (c) =>
  participantPage(c, 200, "s", {
    ...participant,
    ask: `${org} asks Ferncliff Housing Alliance to meet a condition.`,
    condition: "Send the general ledger detail.",
    requirement: { ...conditionRequirement, missing: ["1 more piece of evidence is missing."] },
    needed: [],
    upload: { ...participant.upload, accepts: participant.upload.accepts.slice(0, 1) },
  }),
);
app.get("/participant/chosen", (c) =>
  participantPage(c, 200, "s", {
    ...participant,
    upload: { ...participant.upload, chosen: "performance-report" },
  }),
);
app.get("/participant/sent", (c) => participantDonePage(c, ready));
app.get("/participant/sent-without-file", (c) =>
  participantDonePage(c, { ...ready, fileNotAdded: true }),
);
app.get("/participant/acknowledged", (c) =>
  participantDonePage(c, {
    ...ready,
    evidence: [],
    next: `${org} has your acknowledgement.`,
    done: "Acknowledged",
  }),
);
// Self-serve sign-up (wave 7, OWN-2): the form, empty, with its problems, and the refusals.
const signUpView = {
  email: "ana@ferncliff.org",
  typed: {
    organization_name: "",
    organization_slug: "",
    display_name: "Ana Ruiz",
    time_zone: "America/New_York",
  },
  issues: [],
  memberOf: [{ slug: "kettle", name: "Kettle Basin" }],
  // The organizations the address's domain may join (owner, 22 October).
  joinable: [{ slug: "ferncliff", name: "Ferncliff Housing Alliance" }],
};
app.get("/sign-up", (c) => formPage(c, 200, signUpView));
app.get("/sign-up/problems", (c) =>
  formPage(c, 422, {
    ...signUpView,
    issues: [
      {
        path: ["organization_name"],
        message: "Enter a name for the organization.",
        code: "invalid_value",
      },
    ],
  }),
);
const ana = { issuer: "https://idp.test", subject: "ana", email: "ana@county.gov" };
const assisted = {
  signUp: {
    offered: true,
    proxyHops: 0,
    assistedInstallEmail: "sales@ofrecord.example",
    blockedDomains: [],
    perDay: { identity: 3, mailbox: 3, domain: 5 },
  },
};
app.get("/sign-up/government", (c) => refusedPage(c, "government", ana, assisted));
app.get("/sign-up/throwaway", (c) => refusedPage(c, "throwaway", ana, assisted));
app.get("/sign-up/unverified", (c) => refusedPage(c, "unverified", ana, assisted));
app.get("/sign-up/not-offered", (c) => notOffered(c));
// Connecting a Teams or Slack account (chat.ts), each view once.
app.get("/chat/sign-in", (c) =>
  connectSignInPage(c, {
    platform: "teams",
    path: "/chat/connect/t",
    name: "Ada",
    askOrganization: true,
  }),
);
app.get("/chat/confirm", (c) =>
  connectConfirmPage(c, {
    platform: "slack",
    path: "/chat/connect/t",
    name: "ada",
    workspace: "Acme",
    member: "Ada Approver",
    confirmation: "Cards that need you will come to this Slack account.",
  }),
);
app.get("/chat/code", (c) =>
  connectCodePage(c, { platform: "teams", path: "/chat/connect/t", name: null, pending: "p" }),
);
app.get("/chat/connected", (c) => connectedPage(c, "slack", "ada"));
app.get("/chat/refused", (c) => connectRefusedPage(c, 410, "This connect link has expired."));
app.get("/chat/slack-refused", (c) =>
  slackRefusedPage(c, {
    kind: "install",
    why: "Only an administrator adds Slack.",
    back: "/settings/organization",
  }),
);
// The failure page of a sign-in whose cookie is gone reads nothing but the clock.
bindAuth(app, {
  publicUrl: "http://localhost:3000",
  defaultOrganizationSlug: "acme",
  clock: { now: () => new Date() } as Clock,
} as unknown as AuthDeps);

/**
 * Every view the fixture app serves, from its own GET routes (quality api D-11), so a fixture added
 * is checked without a second list to keep: `/auth/sign-in` alone is left out, a redirect to the
 * identity provider with no page of its own.
 */
const paths = [
  ...new Set(
    app.routes
      .filter((r) => r.method === "GET" && !r.path.includes("*") && r.path !== "/auth/sign-in")
      .map((r) => r.path),
  ),
];
const text = async (path: string) => (await app.request(path)).text();

describe.each(paths)("the page at %s", (path) => {
  it("uses only classes the stylesheet defines, no style attribute, and no script", async () => {
    const page = await text(path);
    expect(classesOf(page).length).toBeGreaterThan(3);
    expect(undefinedClasses(page)).toEqual([]);
    expect(page).not.toMatch(/\sstyle=/);
    expect(page).not.toContain("<script");
  });

  it("links only to the anchors it has (clarity review, minor 11)", async () => {
    const page = await text(path);
    const ids = new Set([...page.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    const targets = [...page.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    expect(targets.filter((t) => !ids.has(t))).toEqual([]);
  });

  it("is allowed its one style element by that element's hash", async () => {
    const response = await app.request(path);
    const page = await response.text();
    const styles = [...page.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1] as string);
    expect(styles).toHaveLength(1);
    const hash = createHash("sha256")
      .update(styles[0] as string)
      .digest("base64");
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toContain(`style-src 'sha256-${hash}';`);
    expect(policy).not.toContain("unsafe-inline");
    expect(policy).toContain("default-src 'none'");
  });
});

describe("the page templates", () => {
  // Every module that draws a page: each that imports pages.ts, found by reading the folder (D-11).
  const drawing = readdirSync(new URL(".", import.meta.url))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .filter((f) => readFileSync(new URL(f, import.meta.url), "utf8").includes('from "./pages.ts"'));
  it("finds the modules that draw pages", () => {
    expect(drawing).toEqual(
      expect.arrayContaining(["email-pages.ts", "chat-pages.ts", "verify.ts"]),
    );
  });
  it.each(["pages.ts", ...drawing])("%s names only design tokens", (file) => {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(coloursOutsideTheme(source)).toEqual([]);
    expect(arbitraryValues(source)).toEqual([]);
  });
});

/** Where each part first appears on a page, in order, or a failure naming the one missing. */
const inOrder = (page: string, parts: string[]) => {
  const at = parts.map((part) => [part, page.indexOf(part)] as const);
  expect(at.filter(([, i]) => i < 0).map(([part]) => part)).toEqual([]);
  expect(at.map(([part]) => part)).toEqual(
    [...at].sort((a, b) => a[1] - b[1]).map(([part]) => part),
  );
};

/** A page parsed and queried as a reader finds things (testing/dom.ts, quality api D-12). */
const screen = async (path: string) => screenOf(await text(path));

/** The lines of the list of what to look at before deciding, as read aloud. */
const conditions = (page: string) =>
  within(screenOf(page).getByRole("list", { name: "Before you decide" }))
    .getAllByRole("listitem")
    .map((li) => li.textContent ?? "");

/** An Outcome button's look: the design system recipe its class starts with. */
const looks = {
  destructive: ui.buttonDestructive,
  outline: ui.buttonOutline,
  primary: ui.button,
};
const lookOf = (classes: string) =>
  Object.entries(looks).find(
    ([, recipe]) => classes === recipe || classes.startsWith(`${recipe} `),
  )?.[0];

describe("the decision page", () => {
  it("reads from whose it is to the Case, what is asked, the facts, the Evidence, the form, and the link", async () => {
    inOrder(await text("/landing/outcomes"), [
      ">Acme</p>",
      "For Ada Approver",
      ">Northwind Traders</h1>",
      "Purchase request, Case 12. Started by Rowan Requester on 20 September 2026.",
      ">Approval</h2>",
      "Waiting on you.",
      "It was due 2 days ago.",
      ">30,000.00 USD</dd>",
      ">Evidence</h2>",
      'action="/email/s/decide#problems"',
      "This link works once, until 27 October 2026.",
      "Not Ada Approver? Close this page.",
    ]);
    // A passed deadline is the engine's sentence beside the clock, in amber, with no word of the API's.
    const due = (await screen("/landing/outcomes")).getByText("It was due 2 days ago.");
    expect(due).toHaveClass("text-warning");
    expect(due.querySelector("svg")).not.toBeNull();
    // Why this person may act is the case page's; the emailed page keeps to what to check (O23).
    expect(await text("/landing/outcomes")).not.toContain("You hold the Approver role");
  });

  it("shows the key facts, then every other folded under how many, before the Evidence", async () => {
    const page = await text("/landing/more-facts");
    inOrder(page, [
      ">30,000.00 USD</dd>",
      ">Northwind</dd>",
      "<details><summary",
      ">2 more facts</summary>",
      ">Urgent</dt>",
      ">Equipment</dd>",
      ">Evidence</h2>",
    ]);
    expect(await text("/landing/outcomes")).not.toContain("more fact");
    // The page after a decision keeps every fact the decision was made on, folded the same way.
    inOrder(await text("/decided"), [">Northwind</dd>", ">1 more fact</summary>", ">No</dd>"]);
  });

  it("leaves out the intake answers and groups the Evidence by Requirement, those toward none first", async () => {
    const page = await text("/landing/outcomes");
    expect(page).not.toContain(">Purchase request</span>");
    inOrder(page, [
      'href="/email/s/evidence/e1"',
      ">PDF, 240 KB</span>",
      ">Budget review</h3>",
      ">Justification</span>",
      ">Word document, 18 KB</span>",
      ">Version 2, replaces version 1</span>",
    ]);
    expect(page.match(/>Budget review</g)).toHaveLength(1);
  });

  it("shows the latest comments after the Evidence and before the forms, rendered and escaped", async () => {
    const page = await text("/landing/outcomes");
    inOrder(page, [
      ">Evidence</h2>",
      ">Comments</h2>",
      "3 earlier comments are not shown.",
      ">Rowan Reviewer</span>",
      '>Please</strong> attach the <a href="https://example.com/q"',
      ">signed quote</a> &lt;b&gt;now&lt;/b&gt;, ",
      ">@Ada Approver</span>",
      "<li>one</li><li>two</li></ul>",
      "<p>quoted</p></blockquote>",
      ">Ada Approver</span>",
      "Done.",
      ">Deleted by Avery Admin</p>",
      ">Deleted</p>",
      'action="/email/s/comment#comment"',
      ">Add a comment</label>",
      'action="/email/s/decide#problems"',
    ]);
    expect(page).not.toContain("<b>now</b>");
    // Rendered as a reader sees it: emphasis, a mention set apart, a list, a quote.
    const shown = screenOf(page);
    expect(shown.getByText("Please").tagName).toBe("STRONG");
    expect(shown.getByText("@Ada Approver")).toHaveClass("text-primary");
    const list = shown.getByText("one").closest("ul");
    expect(
      list &&
        within(list)
          .getAllByRole("listitem")
          .map((li) => li.textContent),
    ).toEqual(["one", "two"]);
    expect(shown.getByText("quoted").closest("blockquote")).not.toBeNull();
    expect(await text("/landing/done")).toContain(">Comments</h2>");
    // Without `project.write`, no form to comment.
    expect(await text("/landing/no-comment")).not.toContain('id="comment"');
  });

  it("asks for a name only when some type makes a new document", async () => {
    expect(await text("/landing/outcomes")).toContain('<label for="upload-name"');
    const replacing = await text("/landing/replacing");
    expect(replacing).toContain("Any budget added becomes a new version of Budget sheet.");
    expect(replacing).not.toContain("upload-name");
  });

  it("draws each alert with its icon, a title, and a description", async () => {
    const done = await text("/landing/done");
    expect(done).toMatch(
      /role="status"><svg[^>]*>[\s\S]*?<\/svg><div data-slot="alert-title"[^>]*>File added<\/div><\/div>/,
    );
    const refused = await text("/landing/refused");
    expect(refused).toMatch(
      /role="alert"><svg[^>]*>[\s\S]*?<\/svg><div data-slot="alert-title"[^>]*>Not recorded<\/div><div data-slot="alert-description"[^>]*>The evidence cited has been replaced\.<\/div>/,
    );
    const ended = await text("/landing/cannot-decide");
    // The engine's sentence is the alert's title; the API adds no words of its own.
    expect(ended).toContain(">This case ended on 3 May 2026 as withdrawn.</div></div>");
    expect(ended).toContain(">You cannot decide now</div>");
  });
});

describe("can't do this", () => {
  it("folds a reason that tells whoever manages the case under the decision, apart from it, before the footer", async () => {
    const page = await text("/landing/outcomes");
    inOrder(page, [
      'role="group" aria-label="Decide"',
      '<details id="cant">',
      "Can't do this?</summary>",
      'action="/email/s/cant#cant"',
      "No one else can decide this now. Tell Rowan Requester why, and they can reassign it. You stay asked until they do.",
      '<label for="cant-reason"',
      ">Tell Rowan Requester</button>",
      "Not Ada Approver? Close this page.",
    ]);
    // Reassigning is not offered from the link to one who may not.
    expect(page).not.toContain("Sign in to reassign");
  });

  it("offers stepping aside while others asked may decide, a reason optional, and says who is asked after (O25)", async () => {
    const page = await text("/landing/cant-aside");
    inOrder(page, [
      "Can't do this?</summary>",
      'action="/email/s/aside#cant"',
      "Avery Admin can also approve this. Step aside, and only they are asked.",
      ">Why? (optional)</label>",
      ">Step aside</button>",
    ]);
    expect(screenOf(page).getByLabelText("Why? (optional)").tagName).toBe("TEXTAREA");
    expect(page).not.toContain('action="/email/s/cant#cant"');
    expect(await text("/landing/cant-aside-done")).toContain(
      "You stepped aside. Avery Admin is asked now.",
    );
  });

  it("offers reassigning only through a sign-in, to one who may reassign", async () => {
    const page = await text("/landing/cant-reassign");
    expect(page).toContain('href="/auth/sign-in?organization=acme&amp;return_to=%2Fp"');
    expect(page).toContain(">Sign in to reassign</a>");
    const only = await text("/landing/cant-reassign-only");
    expect(only).not.toContain('action="/email/s/cant#cant"');
    expect(only).toContain(">Sign in to reassign</a>");
  });

  it("says who was told once it was sent, and keeps a refused reason, escaped, with why at the field", async () => {
    const sent = await text("/landing/cant-sent");
    expect(sent).toContain('<details id="cant" open>');
    expect(sent).toContain("Rowan Requester was told. You are still asked until someone else is.");
    expect(sent).not.toContain('action="/email/s/cant#cant"');
    const refused = await text("/landing/cant-refused");
    inOrder(refused, [
      '<details id="cant" open>',
      '<label for="cant-reason"',
      'id="cant-error"',
      "Say why, so they can ask someone else.",
      'aria-describedby="cant-error" aria-invalid="true"',
      "Away &lt;b&gt;until&lt;/b&gt; Monday</textarea>",
    ]);
  });

  it("shows nothing without anyone to tell or a way to reassign", async () => {
    expect(await text("/landing/no-comment")).not.toContain("Can't do this?");
  });
});

describe("the decision form", () => {
  const formOf = async (path: string) => {
    const page = await text(path);
    const forms = [
      ...page.matchAll(
        /<form method="post" action="\/email\/s\/decide#problems" id="decision"[^>]*>([\s\S]*?)<\/form>/g,
      ),
    ];
    expect(forms).toHaveLength(1);
    // Its buttons sit in the bar at the foot of the page, which posts it by its id.
    const bar =
      page.match(/<div role="group" aria-label="Decide"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
    return `${forms[0]?.[1] ?? ""}${bar}`;
  };
  /** The Outcome buttons in document order, each with its look: the recipe it is drawn with. */
  const buttons = (form: string) =>
    screenOf(form)
      .getAllByRole("button")
      .filter((b) => b.getAttribute("name") === "outcome")
      .map((b) => ({
        value: b.getAttribute("value"),
        look: lookOf(b.getAttribute("class") ?? ""),
        text: b.textContent,
      }));

  it("lists the decision's conditions under what is asked, above the Evidence and the bar, each marked, the met muted, with no script", async () => {
    const form = await text("/landing/conditions");
    const list = screenOf(form).getByRole("list", { name: "Before you decide" });
    const lines = within(list).getAllByRole("listitem");
    // Only what is not met; the met fold into one muted count, as GitHub counts passing checks (O23).
    expect(lines.map((l) => l.textContent)).toEqual([
      "Overdue: It was due 2 days ago.",
      "Not yet: After yours, 1 more approval is needed.",
      "2 other conditions are met.",
    ]);
    expect(lines[2]?.querySelector("svg")).toHaveClass("text-success");
    expect(lines[2]?.querySelector("p")).toHaveClass("text-muted-foreground");
    expect(lines[1]?.querySelector("p")).not.toHaveClass("text-muted-foreground");
    expect(list).toHaveAccessibleDescription("2 things to look at before you decide.");
    inOrder(form, [
      ">Approval</h2>",
      '<div id="conditions"',
      'id="conditions-summary"',
      'aria-label="Before you decide" aria-describedby="conditions-summary"',
      ">Evidence</h2>",
      'id="decision"',
      // The bar repeats the count over its buttons, a link up to the list.
      '<a href="#conditions"',
      ">2 things to look at before you decide.</a>",
      'value="Approve"',
    ]);
    // The checklist says the deadline, so the line under the name does not say it again.
    expect(form.match(/It was due 2 days ago\./g)).toHaveLength(1);
    expect(form).not.toContain("<script");
    expect(await text("/landing/outcomes")).not.toContain("Before you decide");
    expect(await text("/landing/outcomes")).not.toContain('href="#conditions"');
  });

  it("keeps Approve while the page takes the file still missing, and says to add it first", async () => {
    const page = await text("/landing/blocked-here");
    inOrder(page, [
      "The quote is missing.",
      // The file card stands under the Evidence, above the comments, near what is asked.
      ">Evidence</h2>",
      '<div id="upload"',
      ">Comments</h2>",
      'id="decision"',
      // The bar's line leads to it, and describes Approve.
      '<p id="decide-line"',
      '<a href="#upload"',
      ">Add the quote above, then Approve.</a></p>",
      'value="Approve"',
    ]);
    expect(screenOf(page).getByRole("button", { name: "Approve" })).toHaveAccessibleDescription(
      "Add the quote above, then Approve.",
    );
    // The checklist says what is missing; "Still needed" does not say it again.
    expect(page).not.toContain("Still needed:");
    expect(page.match(/The quote is missing\./g)).toHaveLength(1);
    expect(page).not.toMatch(/value="Approve" formnovalidate disabled/);
  });

  it("offers a task an operation completes only through sign-in, with no decision to make (wave 7)", async () => {
    const page = await text("/landing/task");
    inOrder(page, [
      escapeHtml("Dana Reyes's email is held until you set their access code."),
      '<a href="/auth/sign-in?organization=acme&amp;return_to=',
      ">Set the code</a>",
    ]);
    expect(page).not.toMatch(/You cannot decide now|id="decision"|value="Acknowledge"/);
  });

  it("disables Approve while what is missing is not this page's to add, and says why", async () => {
    const page = await text("/landing/blocked");
    expect(page).toMatch(/value="Approve" formnovalidate disabled aria-describedby="decide-line"/);
    expect(page).not.toContain('href="#upload"');
    expect(screenOf(page).getByRole("button", { name: "Approve" })).toHaveAccessibleDescription(
      "The quote is missing.",
    );
    // Return and Reject stay.
    expect(page).not.toMatch(/value="(Return|Reject)" formnovalidate disabled/);
  });

  it("says what a Check found in place of its bare concern line (O23)", async () => {
    const lines = conditions(await text("/landing/conditions-found"));
    // "Concern" is said to a screen reader; the mark says it to the eye.
    expect(lines).toContain(
      "Concern: The check Vendor on quote found a concern. The quote names Kestrel Networks Ltd, the request Kestrel Networks.",
    );
    expect(lines).toContain("1 other condition is met.");
  });

  it("leaves the Checks' line to the submission's own list of its runs, so it is said once", async () => {
    const lines = conditions(await text("/landing/conditions-checks"));
    expect(lines).toContain("The condition is met.");
    expect(lines.join(" ")).not.toContain("The check Vendor on quote found a concern.");
  });

  it("puts the reason first, then the buttons, the satisfying Outcome first, the rest in the Requirement's order", async () => {
    const form = await formOf("/landing/outcomes");
    expect(buttons(form)).toEqual([
      { value: "Approve", look: "primary", text: "Approve" },
      { value: "Reject", look: "destructive", text: "Reject" },
      { value: "Return", look: "outline", text: "Return" },
    ]);
    inOrder(form, ['<label for="reason"', 'value="Approve"', 'value="Reject"']);
    expect(form.match(/<textarea[^>]*name="rationale"/g)).toHaveLength(1);
    expect(form).not.toMatch(/<textarea[^>]*\brequired\b/);
    expect(form).toContain(">Reason</label>");
    expect(form).toContain(">Needed for Reject and Return.</p>");
    expect(form.match(/name="evidence_id"/g)).toHaveLength(3);
  });

  it("holds the buttons in a bar at the foot of the screen, by CSS alone, posting the form by its id", async () => {
    const page = await text("/landing/outcomes");
    expect(screenOf(page).getByRole("group", { name: "Decide" }).parentElement).toHaveClass(
      "sticky",
      "bottom-0",
    );
    // After the form, so it rests above the footer once the page is read to its end; the
    // comment box is with the comments, never between the decision's fields and its buttons.
    inOrder(page, ['id="comment"', 'id="decision"', 'aria-label="Decide"', "<footer"]);
    expect(page.match(/<button type="submit" form="decision" name="outcome"/g)).toHaveLength(3);
    expect(page).not.toContain("<script");
    // Where no decision can be made, there is no bar.
    expect(await text("/landing/cannot-decide")).not.toContain('aria-label="Decide"');
  });

  it("marks a check's concern with a warning and says so, and a deadline passed as overdue", async () => {
    const list = screenOf(await text("/landing/conditions-concern")).getByRole("list", {
      name: "Before you decide",
    });
    const concern = within(list)
      .getAllByRole("listitem")
      .find((l) => l.textContent?.includes("found a concern"));
    expect(concern?.querySelector("svg")).toHaveClass("text-warning");
    expect(concern?.textContent).toBe("Concern: The check Vendor on quote found a concern.");
  });

  it("posts nothing on Enter, and adds a file without deciding, or with the decision", async () => {
    // A browser submits a form with its first button when Enter is pressed in a one-line field:
    // here the hidden one, whose dialog method posts nothing.
    for (const path of ["/landing/outcomes", "/landing/acknowledge", "/landing/no-reason"]) {
      const form = await formOf(path);
      expect(form.match(/<button\b[^>]*>/)?.[0]).toBe(
        '<button type="submit" formmethod="dialog" formnovalidate hidden>',
      );
    }
    const page = await text("/landing/outcomes");
    // One multipart form, the file card's fields tied to it by its id from above the comments:
    // Add file posts it alone, an Outcome with it. The card opens with a button that posts nothing,
    // so Enter in its Name field adds nothing.
    // The comment's, the decision's, and "Can't do this?"'s: the card has none of its own.
    expect(page.match(/<form /g)).toHaveLength(3);
    expect(page).toMatch(/id="decision" enctype="multipart\/form-data"/);
    inOrder(page, [
      '<div id="upload"',
      '<button type="submit" form="decision" formmethod="dialog" formnovalidate hidden></button>',
      '<input type="hidden" name="upload_key" value="',
      'name="document_type_slug" form="decision"',
      'name="file" form="decision" required',
      'name="name" form="decision"',
      '<button type="submit" form="decision" formaction="/email/s/evidence"',
      ">Add file</button>",
      ">Comments</h2>",
      'name="rationale"',
    ]);
    // A page with nothing to add posts a small form.
    expect(await text("/landing/replacing")).toMatch(/id="decision" enctype/);
    expect(await text("/landing/blocked")).not.toMatch(/id="decision" enctype/);
    // Return and Reject never wait on the file field's own check.
    expect(page.match(/name="outcome" value="[^"]+" formnovalidate/g)).toHaveLength(3);
    // With no decision to make, the file is added on a form of its own.
    const alone = await text("/landing/cannot-decide");
    expect(alone).not.toContain('id="decision"');
  });

  it("prints the engine's help for the reason field", async () => {
    const form = await formOf("/landing/acknowledge");
    expect(form).toContain(">Optional.</p>");
    expect(buttons(form).map((b) => b.value)).toEqual(["Acknowledge"]);
  });

  it("puts a missing reason between the label and the field, and marks the field", async () => {
    const page = await text("/landing/no-reason");
    // GOV.UK's pattern (owner, 24 October): the title says there is an error, and the form opens
    // on a summary that links each problem to its field.
    expect(page).toMatch(/<title>Error: [^<]+<\/title>/);
    const form = await formOf("/landing/no-reason");
    inOrder(form, [
      '<div id="problems" role="alert"',
      '<h2 id="problems-title"',
      "There is a problem",
      '<a href="#reason"',
      "Reject on Approval needs a reason.</a>",
    ]);
    inOrder(form, [
      ">Reason</label>",
      '<p id="reason-error"',
      ">Reject on Approval needs a reason.</p>",
      "<textarea",
    ]);
    expect(form).toMatch(
      /<textarea id="reason" name="rationale" rows="3" maxlength="10000" aria-describedby="reason-help reason-error" aria-invalid="true"/,
    );
  });

  it("lists a submission's checks above its buttons, and asks for a reason under each held one", async () => {
    const listed = await formOf("/landing/checks");
    inOrder(listed, [
      ">Before you submit: 1 thing a reviewer may send back.</p>",
      "<li>The check Vendor on quote found a concern.</li>",
      'value="Approve"',
    ]);
    expect(listed).not.toContain("<fieldset");
    const held = await formOf("/landing/held");
    inOrder(held, [
      ">Vendor on quote</legend>",
      "The check Vendor on quote found a concern.",
      "Fix this, or give a reason to submit anyway. The reviewer will see your reason.",
      `name="reason_kind_${runId}" value="check_wrong"`,
      ">The check is wrong</label>",
      ">Fixing it later</label>",
      `value="other" checked`,
      ">Other</label>",
      `<p id="check-reason-${runId}-error"`,
      ">Enter a reason.</p>",
      `<textarea id="check-reason-${runId}" name="reason_${runId}" rows="2" maxlength="2000" aria-describedby="check-reason-${runId}-error" aria-invalid="true"`,
      'value="Approve"',
    ]);
    expect(held.match(/<fieldset/g)).toHaveLength(1);
    expect(screenOf(held).getByLabelText(CHECK_REASON_FIELD_LABEL)).toHaveAccessibleDescription(
      "Enter a reason.",
    );
    // Nothing is required but the file, which Add file alone checks.
    expect(held.replace(/name="file" required/, "")).not.toMatch(/\brequired\b/);
  });

  it("names a held ask of a return by its sentence, said once", async () => {
    const held = await formOf("/landing/held-ask");
    inOrder(held, [
      ">Still to do: Replace the quote.</legend>",
      "Fix this, or give a reason to submit anyway. The reviewer will see your reason.",
      `name="reason_kind_${askRunId}" value="check_wrong"`,
    ]);
    expect(held.match(/Still to do: Replace the quote\./g)).toHaveLength(1);
    expect(held).not.toContain("ask:document:quote");
  });

  it("asks what a return must fix above the reason, a box per candidate by its sentence, the reason last before the buttons (O24)", async () => {
    const form = await formOf("/landing/asks");
    inOrder(form, [
      '<button type="submit" formmethod="dialog" formnovalidate hidden></button>',
      '<details id="asks">',
      ">If you send it back: what must they fix?</summary>",
      ">Asks</legend>",
      '<p id="asks-help"',
      // The first box takes the id the summary of problems links to (GOV.UK).
      `<input type="checkbox" name="asks" value="${escapeHtml(quoteAsk)}" id="asks-first"`,
      ">Replace the quote.</label>",
      // The fields' asks folded again, under their count.
      "<details><summary",
      ">Change a field (1)</summary>",
      ">Change Vendor.</label>",
      'name="rationale"',
      'name="outcome" value="Approve"',
      'name="outcome" value="Reject"',
      'name="outcome" value="Return"',
    ]);
    expect(screenOf(form).getByRole("group", { name: "Asks" })).toHaveAccessibleDescription(
      "Tick what the requester must fix if you send this back.",
    );
    expect(form).not.toContain("checked");
    expect(form).not.toContain(" open");
    expect(await formOf("/landing/outcomes")).not.toContain('name="asks"');
  });

  it("shows a refusal of the asks at their group, the ticks kept", async () => {
    const form = await formOf("/landing/asks-refused");
    inOrder(form, [
      '<details id="asks" open>',
      'aria-describedby="asks-help asks-error">',
      "<legend",
      '<p id="asks-help"',
      '<p id="asks-error"',
      ">That is not something this return can ask for.</p>",
      `value="${escapeHtml(quoteAsk)}" checked`,
    ]);
    expect(form.match(/ checked/g)).toHaveLength(1);
    expect(screenOf(form).getByRole("group", { name: "Asks" })).toHaveAccessibleDescription(
      "Tick what the requester must fix if you send this back. That is not something this return can ask for.",
    );
  });

  it("shows a refusal of the asks above the form when the page has no group for them", async () => {
    const page = await text("/landing/asks-stray");
    inOrder(page, [
      'role="alert"',
      "That is not something this return can ask for.",
      'id="decision"',
    ]);
    expect(await formOf("/landing/asks-stray")).not.toContain("<fieldset");
  });

  it("keeps the typed reason, escaped, under any other refusal", async () => {
    const page = await text("/landing/refused");
    const form = await formOf("/landing/refused");
    expect(form).toMatch(
      /name="rationale"[^>]*>Over &lt;b&gt;&quot;budget&quot;&lt;\/b&gt; &amp; late\.<\/textarea>/,
    );
    // Only the file, which was refused, is marked, at its card above the comments.
    expect(form).not.toContain('aria-invalid="true"');
    expect(page.match(/aria-invalid="true"/g)).toHaveLength(1);
    inOrder(page, ["The evidence cited has been replaced.", 'action="/email/s/decide#problems"']);
  });
});

describe("the page after a decision", () => {
  it("shows the Case, the Decision to its reader, what happens next, the reason, and the facts", async () => {
    const page = await text("/decided");
    inOrder(page, [
      ">Acme</p>",
      "For Ada Approver",
      ">Northwind Traders</h1>",
      "Purchase request, Case 12.",
      ">Decision recorded</div>",
      "You chose Approve on 27 September 2026.",
      "This case ended on 27 September 2026 as approved.",
      ">Reason</dt>",
      "Within budget.",
      ">30,000.00 USD</dd>",
      "Thank you. You can close this page.",
    ]);
    expect(page).not.toContain("<form");
  });
});

describe("a link that does not open", () => {
  it("leads, for a used link, with what its recipient decided, and which request it was", async () => {
    const used = await text("/used");
    inOrder(used, [
      "<title>Your decision was recorded</title>",
      ">Acme</p>",
      "For Ada Approver",
      ">Northwind Traders</h1>",
      ">Your decision was recorded</div>",
      "You chose Approve on 27 September 2026.",
      "Thank you. You can close this page.",
    ]);
    expect(used).not.toContain('action="/email/s/resend"');
    // A used link whose Decision cannot be named says only that it was used, with a new link.
    inOrder(await text("/used/unnamed"), [
      "<title>This link was already used</title>",
      ">This link was already used</h1>",
      'action="/email/s/resend"',
    ]);
  });

  it("says, for a participant's used link, the case by their title and its process and number", async () => {
    const page = await text("/used/participant");
    inOrder(page, [
      "For Dana Reyes",
      ">Ferncliff Housing Alliance</h1>",
      ">Subaward monitoring, Case 4</p>",
      // What she did in her words, where it stands, and what she sent (outside O21, O22).
      ">You sent Quarter 2 reports on 27 September 2026.</div>",
      "is looking at it. If it needs more, you will get a new email.",
      ">q2-financial.pdf</li>",
      "Thank you. You can close this page.",
    ]);
    expect(page).not.toContain("Case 4. ");
    // No new link while nothing needs her; one once it does.
    expect(page).not.toContain('action="/email/s/resend"');
    // Behind an access code, only that it was used, and a new link to the address (review S4).
    const held = await text("/used/participant/held");
    expect(held).not.toMatch(/Subaward monitoring|You sent|looking at it/);
    inOrder(held, [">This link was already used</h1>", 'action="/email/s/resend"']);
    const again = await text("/used/participant/again");
    inOrder(again, ["sent it back, so it needs you again.", 'action="/email/s/resend"']);
  });

  it("names only the Organization for an expired link, and nothing for an unknown one", async () => {
    const expired = await text("/expired");
    inOrder(expired, [">Acme</p>", ">This link has expired</h1>"]);
    expect(expired).not.toContain("For ");
    expect(await text("/unknown")).not.toContain("<header");
  });
});

/** The controls a page offers: its selects, inputs not hidden, textareas, buttons not hidden, and links. */
const controls = (page: string) =>
  [
    ...page.matchAll(
      /<(select|textarea|a) [^>]*>|<input (?![^>]*type="hidden")[^>]*>|<button (?![^>]*hidden)[^>]*>/g,
    ),
  ].map((m) => m[0]);

describe("the access code's page", () => {
  it("asks for the code given another way, one field and Continue, and nothing of the case", async () => {
    const page = await text("/participant/code");
    inOrder(page, [
      "For Dana Reyes · Not you? Close this page.",
      ">Enter your access code</h1>",
      // Who gives the code and what to do without it, naming no Member before the code (O17, N3).
      "Kettle Basin Community Action Agency gives you this code by phone or in person, never by email. Don&#39;t have it? Reply to the email to ask for it.",
      'action="/email/s/access-code"',
      '<label for="access-code"',
      'name="code" required autofocus maxlength="64" autocomplete="off"',
      ">Continue</button>",
    ]);
    expect(page).not.toContain("Case");
    expect(page).not.toContain("Avery Admin");
  });

  it("says a wrong code at the field with the tries left and keeps nothing typed", async () => {
    const page = await text("/participant/code-wrong");
    inOrder(page, [
      '<label for="access-code"',
      'id="access-code-error"',
      "That code is not right. 4 tries left.",
      'aria-describedby="access-code-error" aria-invalid="true"',
    ]);
    expect(page).not.toMatch(/name="code"[^>]*value=/);
  });

  it("says who to ask while none is set, and that the organization was told once it is locked", async () => {
    expect(await text("/participant/code-unset")).toContain(
      "Kettle Basin Community Action Agency has not set your access code yet. Ask them for it.",
    );
    const locked = await text("/participant/code-locked");
    expect(locked).toContain(">This is held</h1>");
    expect(locked).toContain(
      "Too many wrong codes, so this is held. Kettle Basin Community Action Agency was told and will give you a new code.",
    );
    expect(locked).not.toContain('name="code"');
  });
});

describe("an External Participant's page", () => {
  it("reads from who it is for, with the way out, to the ask, the case, the hint, what is needed, the upload, the decision, and who added them", async () => {
    const page = await text("/participant");
    inOrder(page, [
      org,
      "For Dana Reyes · Not you? Close this page.",
      `>${escapeHtml(participant.ask)}</h1>`,
      "Subaward monitoring, Case 4",
      escapeHtml("Add the quarter's financial report and performance report, then submit."),
      "Due on 30 October 2026.",
      'id="decision" enctype="multipart/form-data"',
      "Asked for",
      '<label for="file-financial-report"',
      '<input id="file-financial-report" type="file" name="file[financial-report]"',
      '<label for="file-performance-report"',
      '<input id="file-performance-report" type="file" name="file[performance-report]"',
      "Each file up to 10 MB.",
      "Add the financial report and performance report above, then Submit.",
      ">Note</label>",
      `Anything ${org} should know.`,
      ">Submit</span></button>",
      "Avery Admin at",
      "This link works once",
    ]);
    const shown = screenOf(page);
    expect(shown.getByRole("heading", { level: 1 })).toHaveTextContent(participant.ask);
    for (const [name, slug] of [
      ["Financial report", "financial-report"],
      ["Performance report", "performance-report"],
    ])
      expect(shown.getByLabelText(`${name}, still needed`)).toHaveAttribute(
        "name",
        `file[${slug}]`,
      );
    // One file field per asked document, the note, Submit, and the line over Note, a link to the
    // fields (outside slice B): no "What is it?", and no Add file.
    expect(controls(page)).toHaveLength(5);
    expect(page).not.toMatch(
      />Name<|Evidence|Comments|Reason|Everything asked for|<select|>Add file</,
    );
    expect(page.match(/, still needed</g)).toHaveLength(2);
  });

  it("asks no type while one is missing, ticks the type a file is here for, and lists its files", async () => {
    const page = await text("/participant/one-missing");
    expect(page).not.toContain("<select");
    // Each row its own file: the one missing to add, the one here to replace.
    expect(page).toContain('name="file[financial-report]"');
    expect(page).toContain('name="file[performance-report]"');
    inOrder(page, [
      '<label for="file-performance-report"',
      "performance.pdf",
      `Added by ${org}.`,
      'name="file[performance-report]"',
    ]);
    expect(page).toContain("File added");
    expect(screenOf(page).getByLabelText("Performance report, added")).toHaveAttribute(
      "name",
      "file[performance-report]",
    );
  });

  it("says everything is here above Submit once nothing is missing, the form folded, and links only their own files", async () => {
    const page = await text("/participant/ready");
    inOrder(page, [
      "Q2 financial report",
      'name="file[financial-report]"',
      ready.ready as string,
      ">Note</label>",
      ">Submit</span></button>",
    ]);
    expect(page).not.toContain("<details><summary");
    expect(page).toContain('href="/email/s/evidence/e1"');
    expect(page).not.toContain('href="/email/s/evidence/e2"');
    expect(page.match(/, added</g)).toHaveLength(2);
  });

  it("shows a return's reason and its asks under the ask", async () => {
    inOrder(await text("/participant/returned"), [
      "Subaward monitoring, Case 4",
      "Rowan Reviewer sent this back and asked for 1 thing.",
      "The performance report covers July only.",
      "Send a performance report for the whole quarter",
      "Asked for",
    ]);
  });

  it("leaves the author's description out under a Return, whose reason and asks say what to do (O10)", async () => {
    const page = await text("/participant/returned");
    expect(page).not.toContain(
      "Add the quarter&#39;s financial report and performance report, then submit.",
    );
    expect(await text("/participant")).toContain(
      "Add the quarter&#39;s financial report and performance report, then submit.",
    );
  });

  it("strikes the file sent back, says when, and asks to replace it (ET-10)", async () => {
    const page = await text("/participant/returned-file");
    inOrder(page, [
      ">Replace the performance report",
      "<del><span>performance.pdf</span></del>",
      ">Sent back 14 October 2026</p></li>",
      '<input id="file-performance-report"',
    ]);
    const shown = screenOf(page);
    expect(shown.getByLabelText(/^Replace the performance report/)).toHaveAttribute(
      "name",
      "file[performance-report]",
    );
    expect(shown.getByText("performance.pdf").closest("del")).not.toBeNull();
  });

  it("says a file a decision asks for under Not recorded where the page takes no file (minor 11)", async () => {
    for (const [path, ask] of [
      ["/landing/missing-no-upload", "Add the quote."],
      ["/participant/missing-no-upload", "Add the financial report."],
    ] as const) {
      const page = await text(path);
      expect(page, path).not.toContain("Not added");
      inOrder(page, ["Not recorded", ask]);
      expect(page, path).not.toContain(`href="#upload-file"`);
    }
  });

  it("says why a file was not added at the file, and why nothing was recorded above the form", async () => {
    const page = await text("/participant/refused");
    expect(page).not.toContain("Not added");
    inOrder(page, [
      "Not recorded",
      "The financial report is missing.",
      '<p id="upload-error"',
      ">Choose a file to add.</p>",
      // Focus lands on the first row still missing, with why beside it (outside O12).
      '<input id="file-financial-report" type="file" name="file[financial-report]" autofocus aria-describedby="upload-error" aria-invalid="true"',
      ">Submit</span></button>",
    ]);
    expect(screenOf(page).getByLabelText(/^Financial report/)).toHaveAccessibleDescription(
      "Choose a file to add.",
    );
  });

  it("disables Submit while nothing on the page can add what is missing, and says why", async () => {
    const page = await text("/participant/stuck");
    expect(page).toMatch(/value="Submit" formnovalidate disabled aria-describedby="decide-line"/);
    expect(screenOf(page).getByRole("button", { name: "Submit" })).toHaveAccessibleDescription(
      "The financial report is missing.",
    );
  });

  it("asks a condition's type of each its process asks for, and lists no type as needed", async () => {
    const page = await text("/participant/condition");
    inOrder(page, [
      // A short heading, the condition's own words quoted under it (ET-10).
      "meet a condition.</h1>",
      ">Send the general ledger detail.</blockquote>",
      '<select id="upload-type" name="document_type_slug" required',
      '<option value="" selected disabled>Choose one</option>',
      '<option value="financial-report">Financial report</option>',
      '<option value="performance-report">Performance report</option>',
      '<input id="upload-file" type="file" name="file"',
      ">Submit</span></button>",
    ]);
    expect(page).not.toMatch(/Asked for|still needed|>Add file</);
  });

  it("chooses the one type a condition's page offers, so nothing asks what only one answers (ET-10)", async () => {
    const page = await text("/participant/condition-one-type");
    inOrder(page, [
      '<p id="upload-type" aria-labelledby="upload-type-label">Financial report</p>',
      '<input type="hidden" name="document_type_slug" value="financial-report"',
    ]);
    expect(page).not.toMatch(/Choose one|<select id="upload-type"/);
  });

  it("offers an acknowledgement's button and no upload", async () => {
    const page = await text("/participant/acknowledge");
    expect(page).toContain(">Acknowledge</span></button>");
    expect(page).not.toMatch(/Asked for|Add file|type="file"/);
  });

  it("is titled Sent after a submission, with the files sent and what happens next", async () => {
    const page = await text("/participant/sent");
    inOrder(page, [
      "<title>Sent</title>",
      "For Dana Reyes · Not you? Close this page.",
      ">Sent</h1>",
      "Q2 financial report",
      "performance.pdf",
      escapeHtml(participant.next),
      "Thank you. You can close this page.",
    ]);
    expect(page).not.toMatch(/Decision recorded|You chose|<form/);
  });

  it("says when a file chosen with an outcome that takes none was not added", async () => {
    expect(await text("/participant/sent-without-file")).toContain(
      ">The file you chose was not added</div>",
    );
    expect(await text("/participant/sent")).not.toContain("was not added");
  });

  it("is titled Acknowledged after an acknowledgement, which the organization has", async () => {
    inOrder(await text("/participant/acknowledged"), [
      "<title>Acknowledged</title>",
      ">Acknowledged</h1>",
      `${org} has your acknowledgement.`,
    ]);
  });
});

describe("the sign-up form", () => {
  it("asks for the name, focused, an optional web address with its help, and the person's name, then offers another address under the button", async () => {
    const page = await text("/sign-up");
    inOrder(page, [
      "Organization name",
      "Web address (optional)",
      "Your sign-in link ends with it",
      "Your name",
      "Create organization</button>",
      "? <a",
      "Use another address",
    ]);
    expect(page).toContain("<title>Create your organization</title>");
    expect(page).toMatch(/<input id="organization_name"[^>]* autofocus/);
    expect(page.match(/autofocus/g)).toHaveLength(1);
    expect(page).not.toContain('role="alert"');
  });

  it("refused, is titled Error: first, sums up each problem as a link to its field, and focuses the first", async () => {
    const page = await text("/sign-up/problems");
    expect(page).toContain("<title>Error: Create your organization</title>");
    expect(page).toMatch(
      /role="alert"[^>]*>.*Fix this to create the organization\..*<a href="#organization_name"[^>]*>Enter a name for the organization\.<\/a>/s,
    );
    expect(page).toMatch(/<input id="organization_name"[^>]*aria-invalid="true"[^>]* autofocus/);
    expect(page).not.toMatch(/<input id="display_name"[^>]*autofocus/);
  });
});
