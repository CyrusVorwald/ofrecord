import type { requirementKinds } from "@ofrecord/schemas";
import { count, formatDate, formatInstant, joinNames, lower, stop } from "./text.ts";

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
} as const satisfies Record<(typeof requirementKinds)[number], string>;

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
  ask?: (typeof requirementKinds)[number] | "returned" | "overdue" | undefined;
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
 * A meeting's invitation (ADR 0018, section 6, layer 1): "Rowan Reviewer invited you to Risk review
 * with Ferncliff on 16 October 2026, 14:00:00 UTC, about Case 35."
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
                r.fromName ?? "a requirement no longer on the case",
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
 * What a Member's notice of an open Assignment offers as its one button, by what the Requirement
 * asks of them, as DocuSign's "Review document": the Requirement's name is in the lead already.
 * While files are missing the job is to add them: "Add the single audit reporting package", or
 * "Add what is asked" when no type is named. An acknowledgement that may also be sent back, as a
 * Condition's verification may, is a decision.
 */
export function noticeAction(
  kind: (typeof requirementKinds)[number],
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

/**
 * What a notice to an External Participant says (2; docs/api-surface.md, Notices), naming only the
 * Organization, their Party, and what is asked of them, never a Member or another Requirement: the
 * subject, "Kettle Basin Community Action Agency asks for Quarter 2 reports", or for a Condition
 * "... asks you to meet a condition", whose text only its page shows; the lead by kind and the
 * button, each naming a Condition "the condition"; the introduction their first notice carries;
 * and where replies go.
 */
export const participantNotice = {
  subject: (organization: string, requirement: string, condition = false): string =>
    condition
      ? `${organization} asks you to meet a condition`
      : `${organization} asks for ${requirement}`,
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
      returned: `${organization} sent ${what} back and asks for more.`,
      overdue: `${input.condition ? "The condition" : what} for ${organization} is overdue.`,
      resent: newLink(what),
      reminder: `${organization} still asks ${input.party ?? "you"} for ${what}.`,
      due_soon: `${input.condition ? "The condition" : what} for ${organization} is due soon.`,
    };
    return leads[kind];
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
    if (input.asked === "condition")
      return `${organization} asks ${whom} to meet this condition: ${stop(requirement)}`;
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

/** The kinds of notice the inbox lists, as `inboxReason` words them. */
export type InboxReasonKind =
  | "assigned"
  | "reassigned"
  | "returned"
  | "overdue"
  | "reminder"
  | "due_soon"
  | "mentioned"
  | "replied"
  | "commented"
  | "decided"
  | "job_failed"
  | "checks_ceiling_raised"
  | "view_matched"
  | "no_one_able"
  | "self_reminder";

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
  kind: InboxReasonKind,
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
  },
): string {
  const by = input.by ?? "Someone";
  const requirement = input.requirement ?? "A requirement";
  const quoting = (said: string) => (input.excerpt ? `${said}: ${input.excerpt}` : said);
  const reasons: Record<InboxReasonKind, () => string> = {
    assigned: () =>
      input.escalated
        ? `${requirement} was escalated to you after its deadline`
        : `${requirement} was assigned to you${input.fallback ? ", since no one else may decide it" : ""}`,
    reassigned: () => `${by} reassigned ${input.requirement ?? "a requirement"} to you`,
    returned: () => returnedToYou(by, "it", input.fromName, input.excerpt),
    overdue: () => `${requirement} passed its deadline`,
    reminder: () =>
      input.manual
        ? `${by} asked you to look at ${input.requirement ?? "a requirement"}`
        : `Reminder: ${requirement} was waiting on you`,
    due_soon: () => `Reminder: ${requirement}'s deadline was near`,
    mentioned: () => quoting(`${by} mentioned you`),
    replied: () => quoting(`${by} replied to your comment`),
    commented: () => quoting(`${by} commented`),
    decided: () =>
      `${by} chose ${input.outcome ?? "an outcome"} on ${input.requirement ?? "a requirement"}`,
    job_failed: () => jobFailure.couldNot(input.what ?? "finish a job"),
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
    // why as `what`: "No one can act on Site visit. No one holds the Program officer role."
    no_one_able: () =>
      `No one can act on ${input.requirement ?? "a requirement"}${input.what ? `. ${input.what.replace(/\.$/, "")}` : ""}`,
    // A reminder the reader set about a case came due (wave 7, IW-7), as Linear's issueReminder.
    self_reminder: () => "You asked to be reminded about this case",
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
export function caseStateChange(
  change: { kind: "ended"; state: string } | { kind: "case_reopened" } | { kind: string },
): string | null {
  if (change.kind === "case_reopened") return "Reopened";
  if (change.kind === "ended" && "state" in change) return `Ended as ${change.state}`;
  return null;
}

/**
 * What a Member's emailed page offers one who cannot act on what is asked (DECISIONS.md, from an
 * emailed page a person may say "I can't do this"): to tell whoever manages the case why, so they
 * can ask someone else, the person staying asked until they do, as DocuSign's decline carries a
 * reason and leaves the envelope with its sender. The comment it posts, after the mentions, is
 * "I can't do Approval: I am away until 3 November."
 */
export const cantDo = {
  offer: (names: string[]): string =>
    `Tell ${joinNames(names)} why, and they can ask someone else. You stay asked until they do.`,
  button: (names: string[]): string => (names.length === 1 ? `Tell ${names[0]}` : "Tell them"),
  comment: (requirement: string, reason: string): string => `I can't do ${requirement}: ${reason}`,
  told: (names: string[]): string =>
    `${joinNames(names)} ${names.length === 1 ? "was" : "were"} told. You are still asked until someone else is.`,
  reasonMissing: "Say why, so they can ask someone else.",
  tooMany: "You told them already. Wait an hour before telling them again.",
  /** The acknowledgement that tells whoever manages the case at once, beside the comment. */
  title: (person: string, requirement: string): string => `${person} can't do ${requirement}`,
  acknowledge:
    "Ask someone else, by reassigning it, or tell them another way. Acknowledge this once it is sorted out.",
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
  notice: (organization: string): string =>
    `You need the access code ${organization} gives you another way. It is not in this email.`,
  ask: (organization: string): string =>
    `${organization} asks for an access code before you see this. They give it to you another way, never by email.`,
  unset: (organization: string, inviter: string | null): string =>
    `${organization} has not set your access code yet. Ask ${inviter ?? "them"} for it.`,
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
