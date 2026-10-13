import { formatDate, formatInstant, stop } from "./text.ts";

/** A Case by its number, "Case 12": how one whose Record has no title is named. */
export const caseLabel = (n: number): string => `Case ${n}`;

/** A Case by its Process and number: "Purchase request, Case 12". */
export const caseLine = (processName: string, n: number): string =>
  `${processName}, ${caseLabel(n)}`;

/** The one subject of every notice about a Case, so a mail client threads them: "Purchase request (Case 12)". */
export const caseSubject = (processName: string, n: number): string =>
  `${processName} (${caseLabel(n)})`;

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

/** "Approval is waiting on you", or for an Assignment an escalation opened, "Approval is overdue and was escalated to you". */
const waitingOnYou = (name: string, escalated?: boolean): string =>
  `${name} is ${escalated ? "overdue and was escalated to you" : "waiting on you"}`;

/** "Ana Ruiz returned Case 12 to you from Legal review: The quote is old": a Return, with what was said. */
const returnedToYou = (by: string, what: string, from?: string, said?: string): string =>
  `${by} returned ${what} to you${from ? ` from ${from}` : ""}${said ? `: ${said}` : ""}`;

/** "Here is a new link for Approval." */
const newLink = (what: string): string => `Here is a new link for ${what}.`;

/** "Nora Vance at Kettle Basin", or the Organization alone: who added a participant. */
const addedBy = (inviter: string | null, organization: string): string =>
  inviter ? `${inviter} at ${organization}` : organization;

/** The kinds of notice that ask the reader to work an open Assignment. */
export type AssignmentNoticeKind = "assigned" | "reassigned" | "returned" | "overdue" | "resent";

/**
 * What a notice of an open Assignment says first, by its kind (docs/api-surface.md, Notices):
 * "Approval is waiting on you.", "Approval is overdue.", and for a Return, who returned the Case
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
  },
): string[] {
  const name = input.requirement;
  const r = input.returned;
  const leads: Record<AssignmentNoticeKind, string[]> = {
    assigned: [`${waitingOnYou(name, input.escalated)}.`],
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
  };
  return leads[kind];
}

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

/** The kinds of notice the inbox lists, as `inboxReason` words them. */
export type InboxReasonKind =
  | "assigned"
  | "reassigned"
  | "returned"
  | "overdue"
  | "mentioned"
  | "replied"
  | "commented"
  | "decided"
  | "job_failed"
  | "checks_ceiling_raised";

/**
 * An inbox row's reason line (docs/api-surface.md, Inbox): one sentence saying why the notice
 * reached the reader, as Linear's inbox words its rows, quoting what was said where there is
 * something to quote: "Ana Ruiz mentioned you: can you check the quote?",
 * "Budget review is waiting on you.", "Rowan Reviewer chose Approve on Legal review.". `by` is
 * who acted, absent when the reader may not read them; `excerpt` the words quoted, a comment's
 * first words or a Return's reason.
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
    what?: string | undefined;
    ceiling?: string | undefined;
  },
): string {
  const by = input.by ?? "Someone";
  const requirement = input.requirement ?? "A requirement";
  const quoting = (said: string) => (input.excerpt ? `${said}: ${input.excerpt}` : said);
  const reasons: Record<InboxReasonKind, () => string> = {
    assigned: () => waitingOnYou(requirement, input.escalated),
    reassigned: () => `${by} reassigned ${input.requirement ?? "a requirement"} to you`,
    returned: () => returnedToYou(by, "it", input.fromName, input.excerpt),
    overdue: () => `${requirement} is overdue`,
    mentioned: () => quoting(`${by} mentioned you`),
    replied: () => quoting(`${by} replied to your comment`),
    commented: () => quoting(`${by} commented`),
    decided: () =>
      `${by} chose ${input.outcome ?? "an outcome"} on ${input.requirement ?? "a requirement"}`,
    job_failed: () => jobFailure.couldNot(input.what ?? "finish a job"),
    checks_ceiling_raised: () =>
      `Checks are now allowed up to ${input.ceiling ?? "a higher setting"}`,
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

/** What the watch says of an Object it reads that lacks a fixed slug (2); an Object not there is the Subaward. */
export const slugLacked = (object: string | undefined, slug: string): string =>
  `${object ?? "Subaward"} needs an attribute with the slug ${slug}.`;
