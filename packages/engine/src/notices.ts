import type { InboxNoticeKind, RequirementKind } from "@ofrecord/schemas";
import { NO_ONE_ABLE, SOMEONE, stepSubject } from "./evaluate/names.ts";
import {
  capitalize,
  count,
  formatDate,
  formatInstant,
  groupDigits,
  joinNames,
  lower,
  stop,
} from "./text.ts";

/** A Case by its number, "Case 12": how one whose Record has no title is named. */
export const caseLabel = (n: number): string => `Case ${n}`;

/** A Case by its Process and number: "Purchase request, Case 12". */
export const caseLine = (processName: string, n: number): string =>
  `${processName}, ${caseLabel(n)}`;

/** A Case whose Record has no title, as a subject names it: "Purchase request (Case 12)". */
export const caseSubject = (processName: string, n: number): string =>
  `${processName} (${caseLabel(n)})`;

/** What a Member's subject asks of them first, by the Requirement's kind (DECISIONS.md, a member's subject names the item). */
const subjectVerbs = {
  approval: "Approve",
  review: "Review",
  submission: "Submit",
  acknowledgement: "Acknowledge",
} as const satisfies Record<RequirementKind, string>;

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * One line of text, its whitespace runs one space, cut at a word to `max` characters with "…",
 * counted and cut in whole characters as a reader sees them (grapheme clusters), so a cut never
 * splits an emoji, a combining mark, or a surrogate pair; a text with no space late enough is cut
 * at the character.
 */
function clipped(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(graphemes.segment(one), (g) => g.segment);
  if (chars.length <= max) return one;
  const cut = chars.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max / 2 ? cut.slice(0, at) : cut).join("").trimEnd()}…`;
}

/**
 * A Member's subject for a notice about a Case (DECISIONS.md, a member's subject names the item;
 * docs/api-surface.md, Notices), as Ramp's and Brex's approval emails name the request: what it
 * asks, the Record's title, and its first key fact, "Approve: Pinecrest Furniture, 11,240.00 USD".
 * A Record with no title is named by its Process and number. A Return or a passed deadline says so
 * in place of the ask, and a notice that asks nothing has none. The title is cut at a word to 60
 * characters and the fact to 40, each on one line; no comment, reason, or reply reaches it.
 */
export function memberSubject(input: {
  ask?: RequirementKind | "returned" | "overdue" | undefined;
  /** A task OfRecord raised leads with its own name: "Set Dana Reyes's access code" (wave 7). */
  task?: string | undefined;
  title: string | null;
  processName: string;
  caseNumber: number;
  fact?: string | undefined;
}): string {
  const { ask } = input;
  const verb =
    input.task ??
    (ask === "returned" ? "Returned" : ask === "overdue" ? "Overdue" : ask && subjectVerbs[ask]);
  const name = input.title?.trim()
    ? clipped(input.title, 60)
    : caseSubject(input.processName, input.caseNumber);
  const fact = input.fact?.trim() ? `, ${clipped(input.fact, 40)}` : "";
  return `${verb ? `${verb}: ` : ""}${name}${fact}`;
}

/** A Case as a notice heads it: "Purchase request, Case 12. Started by Riley Requester on 1 June 2026." */
export const caseStarted = (processName: string, n: number, started: string): string =>
  `${caseLine(processName, n)}. ${started}`;

const commentActs = {
  mentioned: "mentioned you",
  replied: "replied to your comment",
  commented: "commented",
} as const;

/**
 * What a notice about a comment says first, "Rowan Reviewer mentioned you on Case 12.", and its
 * line in the daily summary, "Rowan Reviewer mentioned you: can you check the quote?"
 */
export const commentNotice = {
  lead: (kind: keyof typeof commentActs, by: string, n: number): string =>
    `${by} ${commentActs[kind]} on ${caseLabel(n)}.`,
  summaryLine: (kind: keyof typeof commentActs, by: string, words: string): string =>
    `${by} ${commentActs[kind]}: ${words}`,
};

/**
 * What an emailed page says under the latest comments it shows, of the rest: "1 earlier comment is
 * not shown.", "1,204 earlier comments are not shown." (quality service D-19).
 */
export const earlierComments = (n: number): string =>
  n === 1
    ? "1 earlier comment is not shown."
    : `${groupDigits(String(n))} earlier comments are not shown.`;

/**
 * What an emailed page asks a person to add, by the document type names still missing: "Add what
 * is still needed: Quote and Justification." (quality engine R-3).
 */
export const stillNeeded = (types: string[]): string =>
  `Add what is still needed: ${joinNames(types)}.`;

/**
 * A meeting's invitation (ADR 0018, section 6, layer 1): "Rowan Reviewer invited you to Risk review
 * with Ferncliff on 16 October 2026, 2:00 pm EDT, about Case 35.", on the invitee's clock.
 */
export const meetingInvitation = (by: string, title: string, when: string, n: number): string =>
  `${by} invited you to ${title} on ${when}, about ${caseLabel(n)}.`;

/**
 * What a job that failed for good says, never its error: what OfRecord could not do, "OfRecord
 * could not track the deadline for Approval", with how often it tried; and the name of what it
 * raises, "Deadline tracking failed: Approval", or "Source watch failed".
 */
export const jobFailure = {
  couldNot: (what: string): string => `OfRecord could not ${what}`,
  sentence: (what: string, attempts: number): string =>
    `${jobFailure.couldNot(what)} after ${attempts === 1 ? "1 try" : `${attempts} tries`}.`,
  name: (work: string, subject?: string): string =>
    subject ? `${work} failed: ${subject}` : `${work} failed`,
};

/** A package asked for as of before a Case it covers started: "Choose a time after Case 4 started on ...". */
export const asOfBeforeStart = (startedAt: Date, caseNumber?: number): string =>
  `Choose a time after ${caseNumber === undefined ? "the case" : caseLabel(caseNumber)} started on ${formatInstant(startedAt)}.`;

export { stepSubject };

/** A sentence that ends on quoted words cut short keeps their ellipsis and takes no full stop. */
const line = (text: string): string => (text.endsWith("…") ? text : stop(text));

/**
 * "Approval is waiting on you"; for an Assignment an escalation opened, "Approval is overdue and was
 * escalated to you"; for one a fallback opened, "Approval is waiting on you, since no one else may
 * decide it".
 */
const waitingOnYou = (name: string, escalated?: boolean, fallback?: boolean): string =>
  `${name} is ${escalated ? "overdue and was escalated to you" : fallback ? "waiting on you, since no one else may decide it" : "waiting on you"}`;

/** "Ana Ruiz returned Case 12 to you from Legal review: The quote is old": a Return, with what was said. */
const returnedToYou = (by: string, what: string, from?: string, said?: string): string =>
  `${by} returned ${what} to you${from ? ` from ${from}` : ""}${said ? `: ${said}` : ""}`;

/** "Here is a new link for Approval." */
const newLink = (what: string): string => `Here is a new link for ${what}.`;

/** "Nora Vance at Kettle Basin", or the Organization alone: who added a participant. */
const addedBy = (inviter: string | null, organization: string): string =>
  inviter ? `${inviter} at ${organization}` : organization;

/** The kinds of notice that ask the reader to work an open Assignment. */
export type AssignmentNoticeKind =
  | "assigned"
  | "reassigned"
  | "returned"
  | "overdue"
  | "resent"
  | "reminder"
  | "due_soon";

/**
 * What a notice of an open Assignment says first, by its kind (docs/api-surface.md, Notices):
 * "Approval is waiting on you.", "Approval is overdue.", a reminder's "Approval is still waiting on
 * you." and the warning before its deadline, "Approval is due soon."; one a person sent by hand,
 * "Riley Requester asked you to look at Approval on Case 9."; and for a Return, who returned the Case
 * and from where, with the reason they gave, then that the Requirement is open again. An
 * Assignment an escalation opened says so: "Approval is overdue and was escalated to you."
 */
export function noticeLead(
  kind: AssignmentNoticeKind,
  input: {
    requirement: string;
    caseNumber: number;
    /** Who returned it, and from where: a Requirement the Case no longer has has no name. */
    returned?: { byName: string; fromName?: string | undefined; rationale?: string } | undefined;
    escalated?: boolean | undefined;
    fallback?: boolean | undefined;
    /** A reminder a person sent by hand names them (wave 7, CL-3). */
    remindedBy?: string | undefined;
  },
): string[] {
  const name = input.requirement;
  const r = input.returned;
  const leads: Record<AssignmentNoticeKind, string[]> = {
    assigned: [`${waitingOnYou(name, input.escalated, input.fallback)}.`],
    reassigned: [`${name} was reassigned to you.`],
    returned: [
      ...(r
        ? [
            line(
              returnedToYou(
                r.byName,
                caseLabel(input.caseNumber),
                r.fromName ?? "a step no longer on the case",
                r.rationale,
              ),
            ),
          ]
        : []),
      `${name} is open again.`,
    ],
    overdue: [`${name} is overdue.`],
    resent: [newLink(name)],
    reminder: [
      input.remindedBy
        ? `${input.remindedBy} asked you to look at ${name} on ${caseLabel(input.caseNumber)}.`
        : `${name} is still waiting on you.`,
    ],
    due_soon: [`${name} is due soon.`],
  };
  return leads[kind];
}

/**
 * Above the Checks that found a concern, on a notice that asks someone to decide, so no one
 * approves from it unaware (clarity critique, decider): "The checks found 2 concerns:".
 */
export const noticeConcerns = (n: number): string => `The checks found ${count(n, "concern")}:`;

/**
 * What a Member's notice of an open Assignment offers as its one button, by what the Requirement
 * asks of them, as DocuSign's "Review document": the Requirement's name is in the lead already.
 * While files are missing the job is to add them: "Add the single audit reporting package", or
 * "Add what is asked" when no type is named. An acknowledgement that may also be sent back, as a
 * Condition's verification may, is a decision.
 */
export function noticeAction(
  kind: RequirementKind,
  outcomes = 1,
  missing?: { types: string[] },
): string {
  if (missing)
    return missing.types.length
      ? `Add the ${joinNames(missing.types.map(lower))}`
      : "Add what is asked";
  if (kind === "submission") return "Add what is asked";
  return kind === "acknowledgement" && outcomes === 1
    ? "Review and acknowledge"
    : "Review and decide";
}

/**
 * The line in an emailed page's decision bar while files are missing (docs/api-surface.md, Emailed
 * pages): where the page itself takes them, "Add the single audit reporting package above, then
 * Accept.", so one press adds the file chosen and decides; nothing chosen, the press is refused.
 */
export const addThenDecide = (types: string[], outcome: string): string =>
  `Add ${types.length ? `the ${joinNames(types.map(lower))}` : "what is missing"} above, then ${outcome}.`;

/** What a participant is asked, by the Requirement: a submission, a Condition to meet, or an acknowledgement. */
export type ParticipantAsk = "submission" | "condition" | "acknowledgement";

/**
 * What a notice to an External Participant says (2; docs/api-surface.md, Notices), naming only the
 * Organization, their Party, and what is asked of them, never a Member or another Requirement: the
 * subject, which leads with the act and names the ask, their Party, and the day it is due, as
 * DocuSign's "Complete with Docusign: <document>" (wave 7, outside O1): "Submit: Quarter 2 reports
 * for Ferncliff Housing Alliance, due 10 Nov", or for a Condition, "Meet a condition for Ferncliff
 * Housing Alliance", whose text only its page shows; later notices of the ask reply to it. Then the
 * lead by kind and the button, each naming a Condition "the condition"; a Return's reason and what
 * it asks; what the ask still needs; the line a mail client previews; the introduction their first
 * notice carries; and where replies go.
 */
export const participantNotice = {
  subject(input: {
    asked: ParticipantAsk;
    requirement: string;
    party: string | null;
    /** "due 10 Nov" */
    due?: string | undefined;
  }): string {
    const what = {
      submission: `Submit: ${input.requirement}`,
      condition: "Meet a condition",
      acknowledgement: `Acknowledge: ${input.requirement}`,
    }[input.asked];
    return `${what}${input.party ? ` for ${input.party}` : ""}${input.due ? `, ${input.due}` : ""}`;
  },
  lead(
    kind: AssignmentNoticeKind,
    input: { organization: string; party: string | null; requirement: string; condition?: boolean },
  ): string {
    const { organization } = input;
    const what = input.condition ? "the condition" : input.requirement;
    const asks = input.condition
      ? `${organization} asks you to meet a condition.`
      : `${organization} asks ${input.party ?? "you"} for ${what}.`;
    const leads: Record<AssignmentNoticeKind, string> = {
      assigned: asks,
      reassigned: asks,
      returned: `${organization} sent ${what} back.`,
      overdue: `${input.condition ? "The condition" : what} for ${organization} is overdue.`,
      resent: newLink(what),
      reminder: input.condition
        ? `${organization} still asks you to meet a condition.`
        : `${organization} still asks ${input.party ?? "you"} for ${what}.`,
      due_soon: `${input.condition ? "The condition" : what} for ${organization} is due soon.`,
    };
    return leads[kind];
  },
  /** Above a Return's asks: "What to fix:". */
  fix: "What to fix:",
  /**
   * The documents an ask names, by whether each is still needed (wave 7, outside O3): "Still
   * needed: financial report. Received: performance report."
   */
  asked(items: { name: string; missing: boolean }[]): string {
    const of = (missing: boolean) =>
      items.filter((t) => t.missing === missing).map((t) => lower(t.name));
    const needed = of(true);
    const received = of(false);
    return [
      needed.length ? `Still needed: ${joinNames(needed)}.` : "",
      received.length ? `Received: ${joinNames(received)}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  },
  /**
   * The line a mail client shows beside the subject (wave 7, outside O1): a Return's reason, or what
   * is still needed and that no account is needed: "Sent back: The performance report covers July
   * only.", "Still needed: financial report and performance report. No account needed."
   */
  preview(input: {
    returned?: string | undefined;
    missing: string[];
    /** The deadline as it stands now, since a thread keeps its first subject (review S5). */
    due?: string | undefined;
  }): string {
    if (input.returned) return `Sent back: ${clipped(input.returned, 90)}`;
    const due = input.due ? ` ${input.due}` : "";
    return input.missing.length
      ? `Still needed: ${joinNames(input.missing.map(lower))}.${due} No account needed.`
      : `${input.due ? `${input.due} ` : ""}No account needed.`;
  },
  /** "Open Quarter 2 reports", or "Open the condition". */
  action: (requirement: string, condition = false): string =>
    `Open ${condition ? "the condition" : requirement}`,
  introduction: (inviter: string | null, organization: string, party: string | null): string[] => [
    `${addedBy(inviter, organization)} added you as a contact${party ? ` for ${party}` : ""}.`,
    "You never sign in: each email brings a link to what is asked of you.",
  ],
  replies: (inviter: string | null, organization: string): string =>
    inviter
      ? `Replies go to ${inviter} at ${organization}.`
      : "Do not reply to this email; use the link.",
  /**
   * What a participant is told once they have sent what was asked, and once it was accepted (wave 7,
   * outside O21), as DocuSign emails each signer when an envelope completes: no link, since nothing
   * waits on them.
   */
  received: (organization: string, requirement: string, condition = false): string =>
    `${organization} received ${condition ? "what you sent for the condition" : `your ${requirement}`}.`,
  accepted: (organization: string, requirement: string, condition = false): string =>
    `${organization} accepted ${condition ? "what you sent for the condition" : `your ${requirement}`}.`,
  /** Accepted with a condition, its text quoted in the decider's words (review S3). */
  acceptedWithCondition: (
    organization: string,
    requirement: string,
    text: string,
    condition = false,
  ): string =>
    line(
      `${organization} accepted ${condition ? "what you sent for the condition" : `your ${requirement}`}, with a condition: ${text}`,
    ),
  /** "Sent: 22 October 2026, 14:05 UTC." and "Your note: …". */
  sentAt: (at: string): string => `Sent ${at}.`,
  note: (note: string): string => `Your note: ${note}`,
  nothingMore: "Nothing more is needed from you now. If anything is, you will get a new email.",
};

/**
 * What an External Participant's emailed page says (2; docs/api-surface.md, Emailed pages), naming
 * only the Organization, their Party, and what is asked: the ask as the page's heading, by what is
 * asked, a submission, a Condition to meet (its text the decider's), or an acknowledgement; the line
 * above Submit once nothing is missing; what happens after; who added them; and the note's help.
 */
export const participantPage = {
  ask(input: {
    organization: string;
    party: string | null;
    requirement: string;
    asked: "submission" | "condition" | "acknowledgement";
  }): string {
    const { organization, requirement } = input;
    const whom = input.party ?? "you";
    // The condition's text follows the heading in a quote, so the heading stays short (ET-10).
    if (input.asked === "condition") return `${organization} asks ${whom} to meet a condition.`;
    if (input.asked === "acknowledgement")
      return `${organization} asks ${whom} to acknowledge ${requirement}.`;
    return participantNotice.lead("assigned", input);
  },
  ready: (organization: string, outcome: string): string =>
    `Everything asked for is here. ${outcome} sends it to ${organization}.`,
  next: (organization: string, acknowledged: boolean): string =>
    acknowledged
      ? `${organization} has your acknowledgement.`
      : `${organization} looks at it next. If it needs more, you will get a new email.`,
  addedYou: (inviter: string | null, organization: string, party: string | null): string =>
    `${addedBy(inviter, organization)} added you${party ? ` for ${party}` : ""}.`,
  noteHelp: (organization: string): string => `Anything ${organization} should know.`,
  /** The label of a document a Return asks for again: "Replace the performance report" (wave 7, ET-10). */
  replace: (type: string): string => `Replace the ${lower(type)}`,
  /**
   * A used link's page (wave 7, outside O21, O22): what they did, in their words, "You sent Quarter
   * 2 reports on 22 October 2026.", and where it stands: being looked at, accepted, or sent back so
   * it needs them again.
   */
  did: (requirement: string, acknowledged: boolean, on: string): string =>
    acknowledged
      ? `You acknowledged ${requirement} on ${on}.`
      : `You sent ${requirement} on ${on}.`,
  standing(organization: string, state: "reviewing" | "accepted" | "again"): string {
    const said = {
      reviewing: `${organization} is looking at it. If it needs more, you will get a new email.`,
      accepted: `${organization} accepted it. Nothing more is needed from you.`,
      again: `${organization} sent it back, so it needs you again. Ask for a new link below.`,
    };
    return said[state];
  },
};

/** A chat platform as a person reads its name. */
export const chatPlatformNames: Record<"teams" | "slack", string> = {
  teams: "Teams",
  slack: "Slack",
};

/**
 * A pasted case link's preview in Teams or Slack (wave 7, CMP-7), which everyone in the
 * conversation reads: by default the case's process and number alone; where the case stands and
 * whom it waits on only once its poster chose to show it, dated; never its title or facts; and
 * the private offers to its poster, to show more or to connect an account.
 */
export const linkPreview = {
  /** "In Review.", "In Review and Decision.", or nothing while no stage is active. */
  stages: (names: string[]): string | null => (names.length ? `In ${joinNames(names)}.` : null),
  /** "It ended as approved." */
  ended: (state: "approved" | "rejected" | "closed"): string => `It ended as ${state}.`,
  /** "Purchase request, Case 12. In Review. Waiting on Rowan Reviewer for Legal review." */
  summary: (processName: string, n: number, lines: (string | null)[]): string =>
    [`${caseLine(processName, n)}.`, ...lines.filter((l): l is string => l !== null)].join(" "),
  connect: (platform: "teams" | "slack"): string =>
    `Connect your ${chatPlatformNames[platform]} account to OfRecord to see previews of case links.`,
  /** "As of 24 October 2026, 10:15:07 UTC.": when a detailed preview was read, since it is not redrawn. */
  asOf: (at: Date): string => `As of ${formatInstant(at)}.`,
  /** The private question to the poster alone (review B1, as GitHub's Slack app asks). */
  offer: (n: number): string =>
    `Show where ${caseLabel(n)} stands to everyone here? Only its process and number show now.`,
  show: "Show",
  notNow: "Not now",
  shown: (n: number): string => `Where ${caseLabel(n)} stands now shows to everyone here.`,
  notShown: (n: number): string => `Only ${caseLabel(n)} and its process show here.`,
  /** A Show pressed for a case its presser can no longer read, or by someone it was not asked of. */
  unavailable: "Only the case's process and number show here.",
};

/**
 * What an approval card in Teams or Slack says beside the emailed page's content (ADR 0014,
 * section 4): the line while a press is recorded, never an outcome before the server confirms it;
 * why the card sends the person to OfRecord instead of deciding; and the card that offers to
 * connect an account.
 */
export const approvalCard = {
  recording: "Recording your decision…",
  failed: "OfRecord could not record your decision. Open in OfRecord.",
  /** The Outcomes a card leaves to OfRecord, such as those that need a reason. */
  elsewhere: (outcomes: string[]): string =>
    `To choose ${joinNames(outcomes, "or")}, open it in OfRecord.`,
  signIn: "This decision needs you to sign in. Open it in OfRecord to decide.",
  needsFile: "This still needs a file. Open it in OfRecord to add it.",
  held: "A check holds this decision. Open it in OfRecord to decide.",
  openToDecide: "Open it in OfRecord to decide.",
  /**
   * The checks found concerns, so the card decides nothing in one press: they are said, and the
   * decision is made in OfRecord beside them (clarity critique, decider).
   */
  concerns: (n: number): string =>
    `The checks found ${count(n, "concern")}. Review ${n === 1 ? "it" : "them"} in OfRecord before you decide.`,
  /** The concerns a card leaves out for length. */
  moreConcerns: (n: number): string =>
    `${count(n, "more concern")} ${n === 1 ? "is" : "are"} in OfRecord.`,

  /** The decision's conditions a card leaves out for length. */
  moreConditions: (n: number): string =>
    `${count(n, "more condition")} ${n === 1 ? "is" : "are"} in OfRecord.`,
  changed: "The case changed since this card was sent. Look again before you decide.",
  noLongerNeeded: "This no longer needs you.",
  connect:
    "Approvals that need you come here once your OfRecord account is connected. Connect it once, and sign in to OfRecord to confirm.",
  connectLink: "The Connect button works once, for 10 minutes.",
  notConnected: (platform: "teams" | "slack"): string =>
    `This ${chatPlatformNames[platform]} account is not connected to the person this card was sent to.`,
  connected: (platform: "teams" | "slack", name: string): string =>
    `This ${chatPlatformNames[platform]} account is connected to OfRecord as ${name}.`,
  /**
   * A press another person's decision beat, said before what was recorded: "Your Approve was not
   * recorded. Avery Admin chose Reject on 11 October 2026."
   */
  notRecorded: (outcome: string, recorded: string): string =>
    `Your ${outcome} was not recorded. ${recorded}`,
  /** A copy whose account no longer acts for its person: disconnected, or removed with its workspace. */
  disconnected: (platform: "teams" | "slack"): string =>
    `This ${chatPlatformNames[platform]} account is no longer connected. Open it in OfRecord to decide.`,
  /** The title of the card that offers to connect an account. */
  connectTitle: (platform: "teams" | "slack"): string =>
    `Connect your ${chatPlatformNames[platform]} account`,
  /**
   * The message with the code that proves a Teams account is the person's own, which the page that
   * asked for it takes back (static review C-2): "Your OfRecord code is 123 456.".
   */
  connectCode: (code: string, member: string) => {
    const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
    return {
      summary: `Your OfRecord code is ${spaced}.`,
      title: `Your OfRecord code is ${spaced}`,
      lines: [
        `Enter it on the page that asked for it to connect this account to OfRecord as ${member}. It works for 10 minutes.`,
        "If you did not ask to connect, ignore this. Never give this code to anyone.",
      ],
    };
  },
};

/**
 * An inbox row's reason line (ADR 0012): one sentence saying why the notice reached the reader,
 * as an event, past tense, as GitHub's "Review requested" and Linear's "assigned you" name what
 * happened, so it stays true once the ask has moved on; the row says the ask's state beside it.
 * It quotes what was said where there is something to quote: "Ana Ruiz mentioned you: can you
 * check the quote?", "Budget review was assigned to you.", "Reminder: Approval was waiting on
 * you.", "Rowan Reviewer chose Approve on Legal review.". `by` is who acted, absent when the reader
 * may not read them; `excerpt` the words quoted, a comment's first words or a Return's reason.
 */
export function inboxReason(
  kind: InboxNoticeKind,
  input: {
    by?: string | undefined;
    requirement?: string | undefined;
    excerpt?: string | undefined;
    outcome?: string | undefined;
    fromName?: string | undefined;
    escalated?: boolean | undefined;
    fallback?: boolean | undefined;
    what?: string | undefined;
    ceiling?: string | undefined;
    /** For `view_matched`, how a matching Case's state changed (`caseStateChange`). */
    status?: string | undefined;
    /** For a `reminder` a person sent by hand: `by` sent it (wave 7, CL-3). */
    manual?: boolean | undefined;
    /** For a list's `export_ready`, when its rows were read (re-check R3-S2). */
    readAt?: Date | undefined;
  },
): string {
  const by = input.by ?? SOMEONE;
  const requirement = input.requirement ?? "A step";
  const quoting = (said: string) => (input.excerpt ? `${said}: ${input.excerpt}` : said);
  const reasons: Record<InboxNoticeKind, () => string> = {
    assigned: () =>
      input.escalated
        ? `${requirement} was escalated to you after its deadline`
        : `${requirement} was assigned to you${input.fallback ? ", since no one else may decide it" : ""}`,
    reassigned: () => `${by} reassigned ${input.requirement ?? "a step"} to you`,
    returned: () => returnedToYou(by, "it", input.fromName, input.excerpt),
    overdue: () => `${requirement} passed its deadline`,
    reminder: () =>
      input.manual
        ? `${by} asked you to look at ${input.requirement ?? "a step"}`
        : `Reminder: ${requirement} was waiting on you`,
    due_soon: () => `Reminder: ${requirement}'s deadline was near`,
    mentioned: () => quoting(`${by} mentioned you`),
    replied: () => quoting(`${by} replied to your comment`),
    commented: () => quoting(`${by} commented`),
    decided: () =>
      `${by} chose ${input.outcome ?? "an outcome"} on ${input.requirement ?? "a step"}`,
    job_failed: () => jobFailure.couldNot(input.what ?? "finish a job"),
    // `what` names what was exported: a list's name and how many it holds, or the organization.
    export_ready: () =>
      `Your export of ${input.what ?? "a list"} is ready${input.readAt ? `, the list as it stood at ${formatInstant(input.readAt)}` : ""}`,
    // An import applied in the background (records-lists R2-S4): `what` is what it did, or why it
    // could not be, as the service words it ("parties.csv: 300 created · 2 skipped").
    import_done: () => `Your import of ${input.what ?? "a file"}`,
    checks_ceiling_raised: () =>
      `Checks are now allowed up to ${input.ceiling ?? "a higher setting"}`,
    // A case that newly matches a View the reader subscribes to (wave 6), as Linear's
    // "issue added to view": `what` is the View's name.
    // With `status`, a matching Case's state changed (Linear's "issue status changed").
    view_matched: () =>
      input.status
        ? `${input.status} in ${input.what ?? "a view you subscribe to"}`
        : `Now matches ${input.what ?? "a view you subscribe to"}`,
    // An open requirement no one is able to act on (wave 7), to who manages assignments, with
    // why as `what`, in the Case page's words: "No one is currently able to act on Site visit. No
    // one holds the Program officer role."
    no_one_able: () =>
      `${capitalize(NO_ONE_ABLE)} ${input.requirement ?? "a step"}${input.what ? `. ${input.what.replace(/\.$/, "")}` : ""}`,
    // A reminder the reader set about a case came due (wave 7, IW-7), as Linear's issueReminder.
    self_reminder: () => "You asked to be reminded about this case",
    // Someone's decisions are the reader's while they are away (wave 7, D-5): `what` is the
    // notice's own sentence (`delegationNotice`), as it was when it was sent.
    delegated: () => input.what ?? `${by} is away. You decide for them`,
    delegation_ended: () => input.what ?? `${by} is back. Their decisions return to them`,
  };
  return line(reasons[kind]());
}

/**
 * What the single audit watch tells a Project's managers when it did not start a subrecipient's
 * year (2): no subaward of theirs in the Project covers it, or `start-case` refused it, the refusal
 * given as the cause. A subrecipient without a name is "a subrecipient".
 */
export function yearNotStarted(named: string | null, fiscalYearEnd: Date, cause?: string): string {
  const subrecipient = named ?? "a subrecipient";
  const year = formatDate(fiscalYearEnd);
  return cause
    ? `The audit year of ${subrecipient} ending ${year} was not started: ${cause}`
    : `No subaward of ${subrecipient} in this project covers the year ending ${year}, so its audit year was not started.`;
}

/**
 * What the managers of a Project are told when the process its audit watch starts is archived
 * (wave 7, review S4): no audit year starts until it is brought back.
 */
export const watchStopped = (process: string): string =>
  `${process} was archived, so the audit watch starts no audit year until it is restored. Restore it, or turn the watch's starts off.`;

/** What the watch says of an Object it reads that lacks a fixed slug (2); an Object not there is the Subaward. */
export const slugLacked = (object: string | undefined, slug: string): string =>
  `${object ?? "Subaward"} needs an attribute with the slug ${slug}.`;

/** How a notice failed to reach its person (docs/api-surface.md, Notices, Delivery failures). */
export type DeliveryFailureKind = "bounced" | "blocked" | "complained" | "unopened";

/**
 * A delivery failure as DocuSign names it. The acknowledgement it raises is named by `title`, with
 * whose notice it was, so a case with several reads "Notice not opened: Approval, Rowan Reviewer"
 * beside "Notice not opened: Approval, Ana Ruiz", never the same words twice; its
 * reason and history entry record `sentence`, what happened: "Rowan Reviewer's notice bounced.",
 * with the address the notice went to for a reader who may see it. What to do is `next`, worded for
 * the reader, since only those who manage the Project's Assignments may reassign: "Check the
 * address with them, or reassign Approval." to them, and to the requester "Check the address with
 * them, or ask an admin to reassign Approval.". A complaint is the person's own act, so it asks the
 * reader to reach them another way rather than check an address.
 */
export const deliveryFailure = {
  /** The acknowledgement's description, after the sentence its reason gives. */
  acknowledge: "Acknowledge this once it is sorted out.",
  title: (failure: DeliveryFailureKind, requirement: string, person: string): string =>
    `${failure === "unopened" ? "Notice not opened" : "Delivery failed"}: ${requirement}, ${person}`,
  /** `permanent` false is a soft bounce or a refusal of the message, which the address may yet take. */
  sentence(
    failure: DeliveryFailureKind,
    person: string,
    address?: string,
    permanent = true,
  ): string {
    const to = address ? ` to ${address}` : "";
    if (!permanent && (failure === "bounced" || failure === "blocked"))
      return `${person}'s notice${to} could not be delivered for now.`;
    const said: Record<DeliveryFailureKind, string> = {
      bounced: `${person}'s notice${to} bounced.`,
      blocked: `${person}'s notice${to} was blocked.`,
      complained: `${person} marked their notice${to} as spam.`,
      unopened: `${person} has not opened their notice${to}, and its link expired.`,
    };
    return said[failure];
  },
  /**
   * What to do: check the address and send it again (wave 5, as DocuSign corrects and resends),
   * remind them another way, or ask another way after a complaint, then reassign; one who may not
   * reassign asks an admin, who may do both. `resend` says how a bounce or block may go again: as it
   * is (`again`), only to a corrected address, a party's (`correct`), or not at all until a member
   * is invited at the right one (`invite`), since an address that bounces for good is not sent to
   * unchanged; or later, unchanged, after a soft bounce (`later`) (wave 5 fix phase).
   */
  next(
    failure: DeliveryFailureKind,
    requirement: string,
    mayReassign: boolean,
    resend: "again" | "correct" | "invite" | "later" = "again",
  ): string {
    const address = failure === "bounced" || failure === "blocked";
    const how = address ? resend : "again";
    if (how === "later")
      return mayReassign
        ? `Send it again later, or reassign ${requirement}.`
        : `Remind them another way, or ask an admin to send it again later or reassign ${requirement}.`;
    if (!mayReassign) {
      const ask: Record<DeliveryFailureKind, string> = {
        bounced: "Check the address with them",
        blocked: "Check the address with them",
        complained: "Ask them another way",
        unopened: "Remind them another way",
      };
      const again =
        failure === "complained" || how === "invite"
          ? ""
          : how === "correct"
            ? "correct it and send it again or "
            : "send it again or ";
      return `${ask[failure]}, or ask an admin to ${again}reassign ${requirement}.`;
    }
    const checked = {
      again: "Check the address with them and send it again",
      correct: "Check the address with them, correct it, and send it again",
      invite: "Check the address with them and invite them at the right one",
    }[how];
    const act: Record<DeliveryFailureKind, string> = {
      bounced: checked,
      blocked: checked,
      complained: "Ask them another way",
      unopened: "Remind them another way, send it again",
    };
    return `${act[failure]}, or reassign ${requirement}.`;
  },
};

/**
 * How a Case's state changed, as a subscriber to a View it matches hears of it: "Ended as
 * approved", "Reopened"; null for a change that leaves the state as it was.
 */
export function caseStateChange(change: { kind: string; state?: string }): string | null {
  if (change.kind === "case_reopened") return "Reopened";
  if (change.kind === "ended" && change.state) return `Ended as ${change.state}`;
  return null;
}

/**
 * The met conditions an emailed page folds into one line under those still to look at (wave 7,
 * outside O23), as GitHub's merge box counts its passing checks: "2 other conditions are met.", or
 * with none left to look at, "All 3 conditions are met."
 */
export const conditionsMet = (met: number, others: boolean): string =>
  others
    ? `${count(met, "other condition")} ${met === 1 ? "is" : "are"} met.`
    : met === 1
      ? "The condition is met."
      : `All ${met} conditions are met.`;

/** What a person does to a Requirement of each kind, as the words for one who cannot: "approve". */
const kindVerbs = {
  approval: "approve",
  review: "review",
  submission: "submit",
  acknowledgement: "acknowledge",
} as const satisfies Record<RequirementKind, string>;

/**
 * What a Member's emailed page offers one who cannot act on what is asked while no one else may
 * decide it (DECISIONS.md, from an emailed page a person may say "I can't do this"; wave 7, outside
 * O25): to tell whoever may reassign it why, the person staying asked until they do, as DocuSign's
 * decline carries a reason to the sender who controls the envelope. The comment it posts, after
 * the mentions, is "Approval: I can't do this. I am away until 3 November."; the acknowledgement it
 * raises is named "Ada Approver can't approve Grant writing course", says so once with the reason,
 * and its notice's button is "Reassign Approval".
 */
export const cantDo = {
  offer: (names: string[]): string =>
    `No one else can decide this now. Tell ${joinNames(names)} why, and they can reassign it. You stay asked until they do.`,
  button: (names: string[]): string => (names.length === 1 ? `Tell ${names[0]}` : "Tell them"),
  comment: (requirement: string, reason: string): string =>
    `${requirement}: I can't do this. ${reason}`,
  told: (names: string[]): string =>
    `${joinNames(names)} ${names.length === 1 ? "was" : "were"} told. You are still asked until someone else is.`,
  reasonMissing: "Say why, so they can ask someone else.",
  tooMany: "You told them already. Wait an hour before telling them again.",
  title: (person: string, kind: RequirementKind, item: string): string =>
    `${person} can't ${kindVerbs[kind]} ${item}`,
  /** The acknowledgement's one sentence: its title and the reason. */
  said: (title: string, reason: string): string => line(`${title}: ${reason}`),
  action: (requirement: string): string => `Reassign ${requirement}`,
  acknowledge: "Reassign it, or ask them another way. Acknowledge this once it is sorted out.",
};

/**
 * What a Member's emailed page offers one who cannot act while others asked may decide (wave 7,
 * outside O25): to step aside, so the Requirement waits on the others alone, who are told at once.
 * "Avery Admin can also approve this."; the page after, "You stepped aside. Avery Admin is asked
 * now."; the others' notice, "Ada Approver stepped aside from Approval. It is waiting on you."
 */
export const stepAside = {
  offer: (others: string[], kind: RequirementKind): string =>
    `${joinNames(others, "or")} can also ${kindVerbs[kind]} this. Step aside, and only they are asked.`,
  reasonLabel: "Why? (optional)",
  button: "Step aside",
  done: (others: string[]): string =>
    `You stepped aside. ${joinNames(others)} ${others.length === 1 ? "is" : "are"} asked now.`,
  lead: (person: string, requirement: string): string =>
    `${person} stepped aside from ${requirement}. It is waiting on you.`,
  /** The comment a reason given with it posts: "Approval: I stepped aside. I am away until 3 November." */
  comment: (requirement: string, reason: string): string =>
    `${requirement}: I stepped aside. ${reason}`,
};

/**
 * Why a Member got a notice, and what they can do about hearing less (wave 7, ET-7), as GitHub's
 * emails end with why you were sent one: by kind, "You got this because Approval is waiting on
 * you."; replies go nowhere; and where a kind has a setting, where to change it.
 */
export const noticeFooter = {
  why(
    kind: string,
    input: {
      requirement?: string | undefined;
      by?: string | undefined;
      view?: string | undefined;
      caseNumber?: number | undefined;
    },
  ): string | undefined {
    const req = input.requirement ?? "a step";
    const by = input.by ?? lower(SOMEONE);
    const theCase = input.caseNumber === undefined ? "the case" : caseLabel(input.caseNumber);
    const reasons: Record<string, string> = {
      assigned: `${req} is waiting on you`,
      reassigned: `${req} was reassigned to you`,
      returned: `${req} came back to you`,
      overdue: `${req} is waiting on you`,
      resent: `${req} is waiting on you`,
      reminder: `${req} is waiting on you`,
      due_soon: `${req} is waiting on you`,
      mentioned: `${by} mentioned you`,
      replied: `${by} replied to your comment`,
      commented: `you follow ${theCase}`,
      decided: `you follow ${theCase}`,
      view_matched: `you subscribe to ${input.view ?? "a view"}`,
      digest: "you get a daily summary",
      no_one_able: "you manage assignments in this project",
      checks_ceiling_raised: "you administer the organization",
      meeting_invited: `${by} invited you`,
      delegated: `${by} delegated their decisions to you`,
      delegation_ended: `${by} delegated their decisions to you`,
    };
    const why = reasons[kind];
    return why ? `You got this because ${why}.` : undefined;
  },
  noReply: "Do not reply to this email; use the link.",
  settings: (url: string): string => `Change what OfRecord emails you: ${url}`,
  /** The one-click way out of a kind, in the email's header and on its page (RFC 8058). */
  stop: "Stop these emails",
  stopped: "You will no longer get these emails. Change it any time in your notification settings.",
};

/** How many wrong access codes lock one (wave 7; docs/security.md, the access code). */
export const ACCESS_CODE_TRIES = 5;

/**
 * What the access code's surfaces say (wave 7; DECISIONS.md, outside participants get an
 * access-code level of identity proof), as DocuSign's access code is given outside the email: the
 * participant's notice says one is needed and carries none; their page asks for it, says how many
 * tries are left, and once locked, that the Organization was told; the case page tells the asker
 * how to give it; and a lock raises an acknowledgement on the case named for the Requirement and
 * the person.
 */
export const accessCode = {
  /** Who gives the code, by name where the inviter is known (wave 7, outside O17), as DocuSign's sender provides it. */
  notice: (organization: string, inviter: string | null): string =>
    `You need an access code, which ${addedBy(inviter, organization)} gives you by phone or in person. It is not in this email.`,
  /**
   * The code's page, read by whoever holds the link before the code is entered, so it names the
   * Organization alone, never a Member (review N3): replies reach the one who invited them.
   */
  ask: (organization: string, canReply: boolean): string =>
    `${organization} gives you this code by phone or in person, never by email. ${canReply ? "Don't have it? Reply to the email to ask for it." : `Don't have it? Ask ${organization} for it.`}`,
  unset: (organization: string): string =>
    `${organization} has not set your access code yet. Ask them for it.`,
  wrong: (left: number): string => `That code is not right. ${count(left, "try", "tries")} left.`,
  wait: "Too many tries at once. Wait a minute, then try again.",
  locked: (organization: string): string =>
    `Too many wrong codes, so this is held. ${organization} was told and will give you a new code.`,
  share: (person: string): string =>
    `Give it to ${person} by phone or in person. OfRecord never emails it.`,
  lockedSentence: (person: string): string =>
    `${person} entered a wrong access code ${ACCESS_CODE_TRIES} times, so it is locked.`,
  /**
   * The task OfRecord raises while an ask waits for a code, which setting the code completes and no
   * decision can (wave 7): its name, which a Member's subject leads with, its description, and the
   * reason its addition records; a locked code's names a new one.
   */
  neededTitle: (person: string): string => `Set ${person}'s access code`,
  lockedTitle: (person: string): string => `Set a new access code for ${person}`,
  held: (person: string): string => `${person}'s email is held until you set their access code.`,
  heldAgain: (person: string): string =>
    `${person}'s email is held until you set a new access code.`,
  needed: (person: string): string =>
    `Give ${person} the code by phone or in person. OfRecord sends their email once it is set.`,
  neededSentence: (person: string): string =>
    `${person}'s email waits for an access code, which no one has set.`,
  /** The button of the task's notice, which opens the code's field through sign-in. */
  action: "Set the code",
  setSentence: "The access code was set, so the email went.",
  waiting: (person: string): string => `${person}'s email waits for the code.`,
};
