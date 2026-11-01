import type { unassignedNoticeKinds } from "@ofrecord/db/schema";
import {
  accessCode,
  caseLabel,
  caseLine,
  commentNotice,
  count,
  deliveryFailure,
  formatDate,
  formatDateTime,
  formatInstant,
  inboxReason,
  jobFailure,
  meetingInvitation,
  memberSubject,
  noticeAction,
  noticeConcerns,
  noticeFooter,
  noticeLead,
  type ParticipantAsk,
  participantNotice,
  stepAside,
} from "@ofrecord/engine";
import type { ChecksCeiling, RequirementKind } from "@ofrecord/schemas";
import { type LinkAct, linkLife } from "../auth/magic-links.ts";
import { type CaseHeading, startedSentence } from "../cases/summary.ts";
import { palette, radius, type Token } from "../palette.ts";
import { escapeHtml } from "../text.ts";
import type { NoticeKind } from "./index.ts";

// The emailed notices (docs/api-surface.md, Notices): `noticeParts` writes every sentence once, and
// `noticeText` and `noticeHtml` lay the same parts out in the same order; the HTML alone adds the
// prompt to copy the link, since its link sits behind a button (DECISIONS.md, notices).

/** The Case as a notice names it: the emailed page's heading and the summary's facts. */
export type NoticeCase = CaseHeading & { facts: { label: string; value: string }[] };

/**
 * A Case as a notice that quotes no facts names it, with the value of its first key fact as the
 * recipient may read it, which the subject carries (DECISIONS.md, a member's subject names the item).
 */
type SubjectCase = CaseHeading & { fact?: string | undefined };

export interface Addressed {
  recipientName: string;
  organizationName: string;
  /**
   * Where a Member changes what they are emailed, through sign-in, on the kinds that have a setting
   * (wave 7, ET-7); the footer says it.
   */
  settingsUrl?: string | undefined;
}

/** A notice of an open Assignment, which always names its Case, its Requirement, and a fresh link. */
export interface AssignmentNotice extends Addressed {
  /**
   * The kinds that name an Assignment, but a participant's receipt and result, which ask nothing
   * (wave 7, outside O21).
   */
  kind: Exclude<NoticeKind, (typeof unassignedNoticeKinds)[number] | "received" | "accepted">;
  case: NoticeCase;
  requirement: {
    name: string;
    /** What it asks of the reader, and how many Outcomes it has, which its button says: "Review and decide". */
    kind: RequirementKind;
    outcomes?: number;
    /** The document types still missing, by name, when files are; the button then asks for them. */
    missing?: { types: string[] };
    /**
     * Why OfRecord added this acknowledgement, for one raised because a job failed (raise.ts): the
     * failure's sentence its addition recorded.
     */
    raised?: string;
    /**
     * For an acknowledgement raised because a notice did not reach its person (delivery.ts): the
     * engine's sentence its addition recorded and what the recipient can do, "Rowan Reviewer's
     * notice bounced. Check the address with them, or reassign Approval."
     */
    undelivered?: string;
    /** For a Requirement of a Condition (2), its `whyRequired`: who set it, and to the owner the hint. */
    condition?: string;
    /** The Checks that found a concern on the case, by name, for a notice that asks to decide. */
    concerns?: string[];
    /** Escalated from a Party with no one invited, the engine's sentence saying so (2). */
    uninvited?: string;
    /** Its deadline as the Case page says it (`dueSentence`). */
    due?: string;
    overdue?: boolean;
    /**
     * A task an operation completes (wave 7): its name, which the subject leads with, the lead,
     * and the button, whose link goes through sign-in to the task on the case page.
     */
    task?: {
      name: string;
      lead: string;
      action: string;
      /** Where its button opens on the case, other than the task itself: a reassignment (wave 7, O25). */
      opens?: { requirementId: string; act: "reassign" };
    };
  };
  /** A task's link, through sign-in, has no expiry of its own. */
  link: { url: string; expiresAt?: Date };
  returned?: { byName: string; fromName?: string | undefined; rationale?: string };
  /** Opened by the Requirement's escalation, which the lead says. */
  escalated?: boolean;
  /** Opened by the Requirement's fallback, since separation of duties left no one else (wave 5). */
  fallback?: boolean;
  /** A reminder a person sent by hand: their name, which the lead says (wave 7, CL-3). */
  remindedBy?: string;
  /** Opened because this person stepped aside, which the lead says (wave 7, outside O25). */
  asideBy?: string;
}

/**
 * A notice to an External Participant of what a Case asks of them (2; docs/api-surface.md,
 * Notices), under their page's allowlist: the Organization, the Case by its name and number, what is
 * asked, which documents it still needs, and by when, a Return's reason and what it asks, and the
 * link; no Member's name but the one who invited them, no other Requirement, no requester, and no
 * fact. Their first notice introduces who added them.
 */
export interface ParticipantNotice extends Addressed {
  kind: AssignmentNotice["kind"];
  participant: { party: string | null; inviter: string | null; introduce: boolean };
  /** The Record's name only where it is the Party's, else the Process and number alone. */
  case: { title: string | null; processName: string; number: number };
  requirement: {
    /** A Condition's is the text its decider wrote, which only its page shows. */
    name: string;
    asked: ParticipantAsk;
    /** `plainDue`'s sentence, and the subject's "due 10 Nov". */
    due?: string;
    dueShort?: string;
    overdue?: boolean;
    /** Its page asks for a code the Organization gives them another way (wave 7). */
    accessCode?: true;
    /** The documents it asks for, each still needed or received (wave 7, outside O3). */
    documents?: { name: string; missing: boolean }[];
  };
  /** The Return in force: its reason and the asks they can answer (wave 7, outside O2). */
  returned?: { reason: string | null; asks: string[] };
  link: { url: string; expiresAt: Date };
}

/**
 * What a participant is told once they sent what was asked (`received`), with the files and the
 * note they sent and when, and once it was accepted (`accepted`) (wave 7, outside O21). No link.
 */
export interface ParticipantResultNotice extends Addressed {
  kind: "received" | "accepted";
  participant: { party: string | null; inviter: string | null };
  case: ParticipantNotice["case"];
  requirement: { name: string; asked: ParticipantAsk };
  sent?: { files: string[]; note?: string | undefined; at: string };
  /** Accepted with a condition, its text, which the result says (review S3). */
  condition?: string;
}

/** A failed job with no acknowledgement raised for it: what failed, as a verb phrase or said whole. */
export interface FailureNotice extends Addressed {
  kind: "job_failed";
  case?: NoticeCase;
  failure: { what: string; attempts: number } | { said: string };
}

/**
 * An invitation to the Organization, from the person who sent it, or from no one when its operator
 * created it, with a link to its sign-in.
 */
export interface InvitationNotice extends Addressed {
  kind: "invited";
  inviterName: string | null;
  link: { url: string };
}

/**
 * An export the recipient asked for is ready (wave 7, SET-X6), as GitHub emails a link to an
 * export: what it holds, until when, and a link through sign-in to the exports page, never to
 * the file itself, which only the requester's own session downloads.
 */
export interface ExportNotice extends Addressed {
  kind: "export_ready";
  what: "organization" | "audit_log" | "case_list" | "record_list";
  /** A list export's name and count, as its requester chose the list: "Overdue (12,340 cases)". */
  said?: string | undefined;
  /** When a list export's rows were read, which the email says (re-check R3-S2). */
  readAt?: Date | undefined;
  until: Date;
  /** The recipient's zone and time format, which its dates are said in; UTC without one. */
  zone?: string | undefined;
  timeFormat?: "24h" | "12h" | undefined;
  link: { url: string };
}

/**
 * An import its importer applied in the background is done, or could not be (records-lists
 * R2-S4): what it did or why not, as the Inbox row says it, and its page through sign-in.
 */
export interface ImportNotice extends Addressed {
  kind: "import_done";
  fileName: string;
  /** Whether it was applied, or could not be. */
  applied: boolean;
  /** "parties.csv is done: 300 created · 2 skipped", or why it could not be applied. */
  said: string;
  link: { url: string };
}

/**
 * A delegate told that someone's decisions are theirs while that person is away, or that they are
 * back early (wave 7, daily walkthrough D-5), as ServiceNow tells a delegate: the engine's
 * sentence, as the Inbox row says it, and My work through sign-in, where those asks now show.
 */
export interface DelegationNotice extends Addressed {
  kind: "delegated" | "delegation_ended";
  /** The delegator's name. */
  from: string;
  /** `delegationNotice`'s sentence. */
  sentence: string;
  link: { url: string };
}

/**
 * A mention of the recipient in a comment on a Case, a reply to their comment there, or a comment on
 * a Case they follow: who wrote it, the comment as plain text, a line each, and a link to it through
 * sign-in.
 */
export interface CommentNotice extends Addressed {
  kind: "mentioned" | "replied" | "commented";
  case: SubjectCase;
  byName: string;
  quote: string[];
  link: { url: string };
}

/**
 * A decision on a Case the recipient follows (ADR 0012): who chose which outcome on which
 * Requirement, in the engine's sentence, with a link through sign-in to the Case at the Requirement.
 */
export interface DecisionNotice extends Addressed {
  kind: "decided";
  case: SubjectCase;
  byName: string;
  requirement: string;
  outcome: string;
  link: { url: string };
}

/**
 * A case newly matching a View the recipient subscribes to (wave 6), as Linear's "issue added to
 * view": the engine's sentence under the case, with a link through sign-in to the case.
 */
export interface ViewMatchedNotice extends Addressed {
  kind: "view_matched";
  case: SubjectCase;
  view: string;
  /** How a matching Case's state changed, for a subscriber who asked to hear of it. */
  status?: string | undefined;
  link: { url: string };
}

/**
 * An open requirement no one is able to act on (wave 7, CL-1), told to who manages assignments in
 * its Project: the engine's sentence of which and why under the case, and a button to it through
 * sign-in, where whoever manages assignments reassigns it or fixes who holds its Role.
 */
export interface UnattendedNotice extends Addressed {
  kind: "no_one_able";
  case: SubjectCase;
  requirement: string;
  cause: string;
  link: { url: string };
}

/**
 * The deployment's check ceiling rose (A; docs/assisted-submission.md, Privacy and data handling):
 * what the Organization allowed before and allows now, with a link to its settings through
 * sign-in, told to each administrator as it takes effect.
 */
export interface CeilingNotice extends Addressed {
  kind: "checks_ceiling_raised";
  from: ChecksCeiling;
  to: ChecksCeiling;
  link: { url: string };
}

/**
 * The daily summary (docs/api-surface.md, Notices): the notices a Member holds for it, each case's
 * under its heading with a line each and a link to the case through sign-in, then those about no
 * case, and one button to My work through sign-in. It carries no emailed link: what asks for a
 * decision is always sent at once.
 */
export interface DigestNotice extends Addressed {
  kind: "digest";
  cases: { case: CaseHeading; lines: string[]; link: { url: string } }[];
  /** What its cases' lines tell of, for the subject: comments, decisions, view matches. */
  news: ("comments" | "decisions" | "view matches")[];
  /** Each raise of the check ceiling it holds, to an administrator, with a link to the settings. */
  ceilings: (Pick<CeilingNotice, "from" | "to"> & { link: { url: string } })[];
  link: { url: string };
}

/**
 * An invitation to a meeting about a Case (ADR 0018, section 6, layer 1): who invited the recipient
 * to what and when, the notice line in force when it was sent, quoted whole, and a link to the
 * meeting through sign-in.
 */
export interface MeetingInvitationNotice extends Addressed {
  kind: "meeting_invited";
  case: SubjectCase;
  byName: string;
  title: string;
  when: string;
  notice: string;
  link: { url: string };
}

export type NoticeContent =
  | MeetingInvitationNotice
  | AssignmentNotice
  | ParticipantNotice
  | ParticipantResultNotice
  | FailureNotice
  | InvitationNotice
  | ExportNotice
  | ImportNotice
  | DelegationNotice
  | CommentNotice
  | DecisionNotice
  | ViewMatchedNotice
  | UnattendedNotice
  | CeilingNotice
  | DigestNotice;

interface RenderedNotice {
  subject: string;
  text: string;
  html: string;
}

/** The comment's lines up to 600 characters, a cut one ending in "…" at a word. */
function quoted(lines: string[]): { lines: string[]; more?: string } {
  const out: string[] = [];
  let left = 600;
  for (const l of lines) {
    if (l.length > left) {
      const cut = l.slice(0, left);
      if (left > 0)
        out.push(
          `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : left).trimEnd()}…`,
        );
      return { lines: out, more: "The comment continues on the case." };
    }
    out.push(l);
    left -= l.length;
  }
  return { lines: out };
}

/** Where the error of a failed job is read, since what a person reads never carries it. */
export const ERROR_IN_AUDIT_LOG = "An administrator can read the error in the audit log.";

/** The description of an acknowledgement raised because a job failed, and its notices' lead. */
export const ACKNOWLEDGE_FAILURE = `${ERROR_IN_AUDIT_LOG} Acknowledge this once it is sorted out.`;

/**
 * The opening sentences: the engine's lead by kind; a raised acknowledgement's notices, but for a
 * new link, open with the failure and the acknowledgement's description.
 */
function leadOf(c: AssignmentNotice | FailureNotice): string[] {
  if (c.kind === "job_failed") {
    const f = c.failure;
    return "said" in f ? [f.said] : [jobFailure.sentence(f.what, f.attempts), ERROR_IN_AUDIT_LOG];
  }
  if (c.requirement.raised && c.kind !== "resent")
    return [c.requirement.raised, ACKNOWLEDGE_FAILURE];
  if (c.requirement.task) return [c.requirement.task.lead];
  if (c.asideBy && c.kind === "reassigned") return [stepAside.lead(c.asideBy, c.requirement.name)];
  if (c.requirement.undelivered && c.kind !== "resent")
    return [c.requirement.undelivered, deliveryFailure.acknowledge];
  const lead = noticeLead(c.kind, {
    requirement: c.requirement.name,
    caseNumber: c.case.number,
    returned: c.returned,
    escalated: c.escalated,
    fallback: c.fallback,
    remindedBy: c.remindedBy,
  });
  const { condition, uninvited } = c.requirement;
  return [...lead, ...(condition ? [condition] : []), ...(uninvited ? [uninvited] : [])];
}

/** A notice's parts in reading order, each plain text. */
interface NoticeParts {
  subject: string;
  /** The line a mail client shows beside the subject, hidden in the body (wave 7, outside O1). */
  preheader?: string | undefined;
  lead: string[];
  /** Listed under the lead, as a Return's asks are. */
  list?: { title: string; items: string[] } | undefined;
  quote?: { lines: string[]; more?: string } | undefined;
  due?: { sentence: string; overdue: boolean } | undefined;
  heading?: { title: string; started: string } | undefined;
  facts: { label: string; value: string }[];
  /** The summary's sections: a case's, or one about no case, each with its own link. */
  groups?: NoticeGroup[] | undefined;
  action?: { label: string; url: string; life?: string } | undefined;
  footer: string[];
}

interface NoticeGroup {
  title?: string | undefined;
  meta?: string | undefined;
  lines: string[];
  link: { label: string; url: string };
}

/** A record with no title is headed by its case line, which the started sentence then leaves out. */
const headingOf = (k: CaseHeading) => ({
  title: k.untitled ? caseLine(k.processName, k.number) : k.title,
  started: k.untitled ? k.started : startedSentence(k),
});

/**
 * A Member's subject: what the notice asks, the Record's title, and its first key fact
 * ("Approve: Northwind Traders, 30,000.00 USD"); no text a comment, a reason, or a reply carries.
 */
const subjectOf = (k: SubjectCase | NoticeCase, ask?: SubjectAsk, task?: string) =>
  memberSubject({
    ask,
    task,
    title: k.untitled ? null : k.title,
    processName: k.processName,
    caseNumber: k.number,
    fact: "facts" in k ? k.facts[0]?.value : k.fact,
  });

type SubjectAsk = Parameters<typeof memberSubject>[0]["ask"];

/** What an Assignment's notice asks, for its subject: a Return or a passed deadline, else the Requirement's kind. */
const askOf = (c: AssignmentNotice): SubjectAsk =>
  c.kind === "returned" || c.kind === "overdue" ? c.kind : c.requirement.kind;

/**
 * The summary's parts: its subject says what it holds, so the inbox reads it without opening it
 * ("Your OfRecord summary: 3 cases with new comments"); each case's section is headed by the case
 * as a notice names it, with its line beneath when the Record has a title.
 */
function digestParts(c: DigestNotice, footer: string[]): NoticeParts {
  const said = [
    ...(c.cases.length
      ? [`${count(c.cases.length, "case")} with new ${c.news.join(" and ")}`]
      : []),
    ...(c.ceilings.length ? ["checks can do more"] : []),
  ];
  return {
    // "3 cases with new comments and decisions, and checks can do more": one "and" a clause.
    subject: `Your OfRecord summary: ${said.join(c.news.length > 1 ? ", and " : " and ")}`,
    lead: [`Here is what happened in ${c.organizationName} since your last summary.`],
    facts: [],
    groups: [
      ...c.cases.map(({ case: k, lines, link }) => ({
        title: headingOf(k).title,
        meta: k.untitled ? undefined : caseLine(k.processName, k.number),
        lines,
        link: { label: `Open ${caseLabel(k.number)}`, url: link.url },
      })),
      ...c.ceilings.map(({ from, to, link }) => ({
        lines: ceilingLead({ ...c, kind: "checks_ceiling_raised", from, to, link }).slice(0, 1),
        link: { label: "Open settings", url: link.url },
      })),
    ],
    action: { label: "Open my work", url: c.link.url },
    footer,
  };
}

/** The raised ceiling's lead: what the deployment allows now and before, and what you can do. */
const ceilingLead = ({ from, to, organizationName }: CeilingNotice) => {
  const now = `This deployment now allows checks up to ${to} in ${organizationName}`;
  return [
    from === "off" ? `${now}. Before, checks were off.` : `${now}; before, ${from}.`,
    "You can set a lower ceiling for the organization in Settings.",
  ];
};

/** What a participant's link is for, as its life says it. */
const actOf = (asked: ParticipantAsk): LinkAct =>
  asked === "acknowledgement" ? "acknowledge" : "send";

/**
 * A participant's parts (2): the act, the ask, their Party and the due day as the subject, every
 * word an authored name; a line for the mail client's preview; the introduction on their first
 * notice, then the ask, a Return's reason quoted and its asks listed, and what is still needed; the
 * Case by its name and number; the link; and where a reply goes.
 */
function participantParts(c: ParticipantNotice, footer: string[]): NoticeParts {
  const { party, inviter, introduce } = c.participant;
  const org = c.organizationName;
  const { name, due, overdue, asked, documents = [] } = c.requirement;
  const condition = asked === "condition";
  const line = caseLine(c.case.processName, c.case.number);
  const returned = c.kind === "returned" ? c.returned : undefined;
  const status = documents.length ? participantNotice.asked(documents) : undefined;
  return {
    subject: participantNotice.subject({
      asked,
      requirement: name,
      party,
      due: c.requirement.dueShort,
    }),
    preheader: participantNotice.preview({
      returned: returned?.reason ?? undefined,
      missing: documents.filter((d) => d.missing).map((d) => d.name),
      due,
    }),
    lead: [
      ...(introduce ? participantNotice.introduction(inviter, org, party) : []),
      participantNotice.lead(c.kind, { organization: org, party, requirement: name, condition }),
      ...(c.requirement.accessCode ? [accessCode.notice(org, inviter)] : []),
    ],
    quote: returned?.reason ? { lines: returned.reason.split("\n") } : undefined,
    list: returned?.asks.length
      ? { title: participantNotice.fix, items: returned.asks }
      : undefined,
    due:
      due || status
        ? { sentence: [status, due].filter(Boolean).join(" "), overdue: overdue === true }
        : undefined,
    heading: { title: c.case.title ?? line, started: c.case.title ? line : "" },
    facts: [],
    action: {
      label: participantNotice.action(name, condition),
      url: c.link.url,
      life: linkLife(c.link.expiresAt, actOf(asked)),
    },
    footer: footer.toSpliced(1, 0, participantNotice.replies(inviter, org)),
  };
}

/** A participant's receipt or result: what was received or accepted, what they sent, and no link. */
function participantResultParts(c: ParticipantResultNotice, footer: string[]): NoticeParts {
  const { party, inviter } = c.participant;
  const org = c.organizationName;
  const { name, asked } = c.requirement;
  const condition = asked === "condition";
  const line = caseLine(c.case.processName, c.case.number);
  const said =
    c.kind === "accepted" && c.condition
      ? participantNotice.acceptedWithCondition(org, name, c.condition, condition)
      : participantNotice[c.kind](org, name, condition);
  return {
    subject: participantNotice.subject({ asked, requirement: name, party }),
    preheader: said,
    lead: [said, ...(c.kind === "received" ? [participantNotice.nothingMore] : [])],
    // What they sent, then their note, as a receipt lists them.
    list: c.sent
      ? {
          title: participantNotice.sentAt(c.sent.at),
          items: [...c.sent.files, ...(c.sent.note ? [participantNotice.note(c.sent.note)] : [])],
        }
      : undefined,
    heading: { title: c.case.title ?? line, started: c.case.title ? line : "" },
    facts: [],
    footer: footer.toSpliced(1, 0, participantNotice.replies(inviter, org)),
  };
}

/** An invitation's parts: from its inviter, or to the administrator an operator's Organization invites. */
function invitationParts(c: InvitationNotice, footer: string[]): NoticeParts {
  const invited = `${c.inviterName} invited you to ${c.organizationName}`;
  return {
    subject: c.inviterName ? invited : `Join ${c.organizationName} on OfRecord`,
    lead: c.inviterName
      ? [`${invited} on OfRecord.`, "Sign in with this email address to join."]
      : [
          `You are the administrator of ${c.organizationName} on OfRecord.`,
          "Sign in with this email address to set it up.",
        ],
    facts: [],
    action: { label: "Sign in", url: c.link.url },
    footer,
  };
}

/** An export's parts: what is ready, until when, and the way to it through sign-in. */
function exportParts(c: ExportNotice, footer: string[]): NoticeParts {
  // On the recipient's clock, as the app shows it: the same day in the email and on the page.
  const until = `Sign in to download it until ${formatDate(c.until, c.zone)}. Then its file is removed.`;
  // A list's export names the list and its count, never a case's or a record's own words (RL-1).
  if (c.what === "case_list" || c.what === "record_list")
    return {
      subject: `Your export of ${c.said ?? "a list"} is ready`,
      lead: [
        `The list you exported, ${c.said ?? "as you asked"}, is ready as CSV${c.readAt ? `, the list as it stood at ${c.zone ? formatDateTime(c.readAt, c.zone, c.timeFormat) : formatInstant(c.readAt)}` : ""}.`,
        until,
      ],
      facts: [],
      action: { label: "Download", url: c.link.url },
      footer,
    };
  return {
    subject:
      c.what === "organization"
        ? `Your export of ${c.organizationName} is ready`
        : `Your audit log export of ${c.organizationName} is ready`,
    lead: [
      c.what === "organization"
        ? `Your export of everything ${c.organizationName} holds is ready.`
        : "The audit log you asked for is ready as CSV.",
      until,
    ],
    facts: [],
    action: { label: "Open exports", url: c.link.url },
    footer,
  };
}

const isDelegation = (c: { kind: string }): c is DelegationNotice =>
  c.kind === "delegated" || c.kind === "delegation_ended";

/** A delegation's parts: who, the engine's sentence, and the way to My work through sign-in. */
const delegationParts = (c: DelegationNotice, footer: string[]): NoticeParts => ({
  subject:
    c.kind === "delegated" ? `You decide for ${c.from} while they are away` : `${c.from} is back`,
  lead: [c.sentence],
  facts: [],
  action: { label: "Open My work", url: c.link.url },
  footer,
});

/**
 * A decision's parts: the engine's sentence for it, as the inbox words its row ("Rowan Reviewer
 * chose Approve on Legal review."), under the case, and a button to the Requirement on it.
 */
const decisionParts = (c: DecisionNotice, footer: string[]): NoticeParts => ({
  subject: subjectOf(c.case),
  lead: [inboxReason("decided", { by: c.byName, outcome: c.outcome, requirement: c.requirement })],
  heading: headingOf(c.case),
  facts: [],
  action: { label: `Open ${c.requirement}`, url: c.link.url },
  footer,
});

/** A view match's parts: the engine's sentence under the case, and a button to the case. */
const viewMatchedParts = (c: ViewMatchedNotice, footer: string[]): NoticeParts => ({
  subject: subjectOf(c.case),
  lead: [inboxReason("view_matched", { what: c.view, status: c.status })],
  heading: headingOf(c.case),
  facts: [],
  action: { label: `Open ${caseLabel(c.case.number)}`, url: c.link.url },
  footer,
});

/** What no one can act on, and why, under the case, and a button to the requirement. */
const unattendedParts = (c: UnattendedNotice, footer: string[]): NoticeParts => ({
  subject: subjectOf(c.case),
  lead: [inboxReason("no_one_able", { requirement: c.requirement, what: c.cause })],
  heading: headingOf(c.case),
  facts: [],
  action: { label: `Open ${c.requirement}`, url: c.link.url },
  footer,
});

/**
 * A meeting's invitation: under the case, the engine's sentence, then the notice quoted as it will
 * be spoken, and a button to the meeting.
 */
const meetingParts = (c: MeetingInvitationNotice, footer: string[]): NoticeParts => ({
  subject: subjectOf(c.case),
  lead: [meetingInvitation(c.byName, c.title, c.when, c.case.number)],
  quote: { lines: [c.notice] },
  heading: headingOf(c.case),
  facts: [],
  action: { label: "Open the meeting", url: c.link.url },
  footer,
});

/**
 * Every sentence of a notice. A Member's notice about a Case names the item in its subject, its
 * thread kept by the `References` header; no comment, reason, or reply reaches a header.
 */
function noticeParts(c: NoticeContent): NoticeParts {
  const footer = [
    `Not ${c.recipientName}? Please ignore this email.`,
    `Sent by OfRecord for ${c.organizationName}.`,
  ];
  if ("participant" in c)
    return "link" in c ? participantParts(c, footer) : participantResultParts(c, footer);
  return { ...memberParts(c, footer), footer: [...memberFooter(c), ...footer] };
}

/**
 * What a Member's footer adds above who it is for (wave 7, ET-7), as GitHub's emails end: why they
 * got it, that a reply goes nowhere, and where a kind has a setting, where to change it.
 */
function memberFooter(
  c: Exclude<NoticeContent, ParticipantNotice | ParticipantResultNotice>,
): string[] {
  const requirement =
    "requirement" in c
      ? typeof c.requirement === "string"
        ? c.requirement
        : c.requirement.name
      : undefined;
  const why = noticeFooter.why(c.kind, {
    requirement,
    by: "byName" in c ? c.byName : isDelegation(c) ? c.from : undefined,
    view: c.kind === "view_matched" ? c.view : undefined,
    caseNumber: "case" in c && c.case ? c.case.number : undefined,
  });
  return [
    ...(why ? [why] : []),
    noticeFooter.noReply,
    ...(c.settingsUrl ? [noticeFooter.settings(c.settingsUrl)] : []),
  ];
}

/** Every sentence of a Member's notice but its footer's own lines. */
function memberParts(
  c: Exclude<NoticeContent, ParticipantNotice | ParticipantResultNotice>,
  footer: string[],
): NoticeParts {
  switch (c.kind) {
    case "digest":
      return digestParts(c, footer);
    case "invited":
      return invitationParts(c, footer);
    case "export_ready":
      return exportParts(c, footer);
    case "import_done":
      return {
        subject: c.applied
          ? `Your import of ${c.fileName} is done`
          : `Your import of ${c.fileName} could not be applied`,
        lead: [`Your import of ${c.said.replace(/\.$/, "")}.`],
        facts: [],
        action: { label: "Open the import", url: c.link.url },
        footer,
      };
    case "delegated":
    case "delegation_ended":
      return delegationParts(c, footer);
    case "checks_ceiling_raised":
      return {
        subject: `Checks can do more in ${c.organizationName}`,
        lead: ceilingLead(c),
        facts: [],
        action: { label: "Open settings", url: c.link.url },
        footer,
      };
    case "decided":
      return decisionParts(c, footer);
    case "meeting_invited":
      return meetingParts(c, footer);
    case "view_matched":
      return viewMatchedParts(c, footer);
    case "no_one_able":
      return unattendedParts(c, footer);
    case "mentioned":
    case "replied":
    case "commented":
      return {
        subject: subjectOf(c.case),
        lead: [commentNotice.lead(c.kind, c.byName, c.case.number)],
        quote: quoted(c.quote),
        heading: headingOf(c.case),
        facts: [],
        action: { label: "Open the comment", url: c.link.url },
        footer,
      };
    case "job_failed": {
      const k = c.case;
      const f = c.failure;
      const own = "said" in f ? f.said.slice(0, -1) : jobFailure.couldNot(f.what);
      const heading = k && headingOf(k);
      return { subject: k ? subjectOf(k) : own, lead: leadOf(c), heading, facts: [], footer };
    }
    case "assigned":
    case "reassigned":
    case "returned":
    case "overdue":
    case "resent":
    case "reminder":
    case "due_soon":
      return assignmentParts(c, headingOf(c.case), footer);
    default:
      return c satisfies never;
  }
}

/** An open Assignment's notice: what it asks, of which case, by when, and its one button. */
function assignmentParts(
  c: AssignmentNotice,
  heading: NoticeParts["heading"],
  footer: string[],
): NoticeParts {
  const { kind, outcomes, missing, due, overdue, task } = c.requirement;
  const { expiresAt } = c.link;
  return {
    subject: subjectOf(c.case, askOf(c), task?.name),
    lead: leadOf(c),
    list: c.requirement.concerns?.length
      ? { title: noticeConcerns(c.requirement.concerns.length), items: c.requirement.concerns }
      : undefined,
    due: due ? { sentence: due, overdue: overdue === true } : undefined,
    heading,
    facts: c.case.facts,
    action: {
      // The lead names the Requirement; the button says what to do (DocuSign's "Review document").
      label: task?.action ?? noticeAction(kind, outcomes, missing),
      url: c.link.url,
      ...(expiresAt ? { life: linkLife(expiresAt) } : {}),
    },
    footer,
  };
}

/** The plain text body: the parts in order, a blank line between groups. */
function noticeText(p: NoticeParts): string {
  return [
    [...p.lead, p.due?.sentence],
    [...(p.quote?.lines.map((l) => `> ${l}`) ?? []), p.quote?.more],
    p.list ? [p.list.title, ...p.list.items.map((i) => `- ${i}`)] : [],
    [p.heading?.title, p.heading?.started],
    ...(p.groups ?? []).map((g) => [g.title, g.meta, ...g.lines, g.link.label, g.link.url]),
    p.facts.map((f) => `${f.label}: ${f.value}`),
    p.action ? [p.action.label, p.action.url, p.action.life] : [],
    p.footer,
  ]
    .map((lines) => lines.filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n\n");
}

/** The theme's font stack without Geist, which mail cannot load, and fonts every client has. */
const FONT = "ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/**
 * A class per use of a token, prefixed so a webmail client's own classes are left alone; the
 * light colour goes inline and the dark one in the style block.
 */
const roles = {
  page: ["background-color", "background"],
  text: ["color", "foreground"],
  muted: ["color", "muted-foreground"],
  warning: ["color", "warning"],
  rule: ["border-top-color", "border"],
  quote: ["border-left-color", "border"],
  button: ["background-color", "primary"],
  edge: ["border-color", "primary"],
  "button-text": ["color", "primary-foreground"],
} as const satisfies Record<string, readonly [string, Token]>;
type Role = keyof typeof roles;

/** The attributes giving an element its roles' light colours, after any other style it has. */
const paint = (role: Role[], style = ""): string =>
  `class="${role.map((r) => `n-${r}`).join(" ")}" style="${style}${role.map((r) => `${roles[r][0]}:${palette.light[roles[r][1]]};`).join("")}"`;

/** Honoured where a client reads it; one that strips the block keeps the light colours inline. */
const darkStyle = `:root{color-scheme:light dark;supported-color-schemes:light dark}@media (prefers-color-scheme: dark){${Object.entries(
  roles,
)
  .map(([role, [property, token]]) => `.n-${role}{${property}:${palette.dark[token]} !important}`)
  .join("")}}`;

const type = (size: number, height: number) =>
  `margin:0;font-family:${FONT};font-size:${size}px;line-height:${height}px;`;
const small = type(14, 20);
const body = type(16, 24);

/** Text in its roles; `escapeHtml` is applied here, at the leaf, and nowhere else. */
const line = (role: Role | Role[], style: string, text: string, tag = "p") =>
  `<${tag} ${paint([role].flat(), style)}>${escapeHtml(text)}</${tag}>`;

const section = (content: string, padding: string) =>
  content ? `<tr><td style="padding:${padding}">${content}</td></tr>` : "";

const table = (attributes: string, rows: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" ${attributes}>${rows}</table>`;

/** A fact's label or value: a cell of a two-column table, divided from the row above. */
const fact = (role: Role, style: string, text: string) =>
  line(
    [role, "rule"],
    `${small}padding:8px 0;vertical-align:top;border-top:1px solid;${style}`,
    text,
    "td",
  );

/**
 * A section of the summary: divided from the one above, its title and line, its lines, and its
 * link as text, so the one button stays the summary's own.
 */
const groupHtml = (g: NoticeGroup) =>
  `<tr><td ${paint(["rule"], "padding:16px 0;border-top:1px solid;")}>${[
    g.title ? line("text", `${type(18, 26)}font-weight:600;margin-bottom:2px;`, g.title, "h2") : "",
    g.meta ? line("muted", `${small}margin-bottom:8px;`, g.meta) : "",
    ...g.lines.map((l) => line("text", `${body}margin-bottom:8px;overflow-wrap:anywhere;`, l)),
    `<p style="${small}"><a href="${escapeHtml(g.link.url)}" ${paint(["text"], "text-decoration:underline;font-weight:500;")}>${escapeHtml(g.link.label)}</a></p>`,
  ].join("")}</td></tr>`;

/**
 * The HTML body: Postmark's skeleton (a centred presentation table, the light colours inline)
 * holding the emailed page's order at its width, 576 px, with its 20 px gutter.
 */
function noticeHtml(p: NoticeParts): string {
  const facts = p.facts.length
    ? table(
        'width="100%"',
        p.facts
          .map(
            (f) =>
              `<tr>${fact("muted", "width:40%;padding-right:16px;", f.label)}${fact("text", "overflow-wrap:anywhere;", f.value)}</tr>`,
          )
          .join("\n"),
      )
    : "";
  const href = p.action ? escapeHtml(p.action.url) : "";
  const action = p.action
    ? `${table('style="margin:0 0 20px"', `<tr><td ${paint(["button", "edge"], `border:1px solid;border-radius:${radius};`)} bgcolor="${palette.light.primary}"><a href="${href}" ${paint(["button-text"], `display:inline-block;padding:12px 20px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:500;text-decoration:none;border-radius:${radius};`)}>${escapeHtml(p.action.label)}</a></td></tr>`)}
${line("muted", small, "Or copy this link into your browser:")}
<p style="${small}margin-bottom:12px;word-break:break-all;overflow-wrap:anywhere;"><a href="${href}" ${paint(["muted"], "text-decoration:underline;")}>${href}</a></p>
${p.action.life ? line("muted", small, p.action.life) : ""}`
    : "";
  const paragraph = `${body}margin-bottom:12px;`;
  const rows = [
    section(
      [
        ...p.lead.map((s) => line("text", paragraph, s)),
        p.due ? line(p.due.overdue ? "warning" : "text", paragraph, p.due.sentence) : "",
      ].join("\n"),
      "0 0 20px",
    ),
    ...(p.quote
      ? [
          section(
            `<div ${paint(["quote"], "border-left:2px solid;padding:0 0 0 12px;")}>${p.quote.lines.map((l) => line("text", `${body}white-space:pre-wrap;overflow-wrap:anywhere;`, l)).join("")}</div>${p.quote.more ? line("muted", `${small}margin-top:12px;`, p.quote.more) : ""}`,
            "0 0 24px",
          ),
        ]
      : []),
    ...(p.list
      ? [
          section(
            line("text", `${body}margin-bottom:8px;`, p.list.title) +
              `<ul style="margin:0;padding:0 0 0 20px;">${p.list.items.map((i) => line("text", `${body}margin-bottom:4px;overflow-wrap:anywhere;`, i, "li")).join("")}</ul>`,
            "0 0 24px",
          ),
        ]
      : []),
    section(
      p.heading
        ? line(
            "text",
            `${type(24, 30)}font-weight:600;letter-spacing:-0.01em;margin-bottom:6px;`,
            p.heading.title,
            "h1",
          ) + line("muted", small, p.heading.started)
        : "",
      "0 0 24px",
    ),
    ...(p.groups ?? []).map(groupHtml),
    section(facts, "0 0 32px"),
    section(action, p.groups?.length ? "16px 0 32px" : "0 0 32px"),
    `<tr><td ${paint(["rule"], "padding:24px 0 0;border-top:1px solid;")}>${p.footer.map((l) => line("muted", small, l)).join("")}</td></tr>`,
  ].join("\n");
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escapeHtml(p.subject)}</title><style>${darkStyle}</style>`;
  const page = table(
    `width="100%" bgcolor="${palette.light.background}" ${paint(["page"])}`,
    `<tr><td align="center" style="padding:32px 20px">${table('width="100%" style="max-width:576px"', `\n${rows}\n`)}</td></tr>`,
  );
  return `<!doctype html>
<html lang="en" dir="ltr">
<head>${head}</head>
<body ${paint(["page"], "margin:0;padding:0;-webkit-text-size-adjust:100%;")}>
${preheader(p.preheader)}${page}
</body>
</html>
`;
}

/**
 * The line a mail client previews beside the subject, first in the body and hidden from the reader
 * (wave 7, outside O1), padded so the client does not run the body's first words on after it.
 */
const preheader = (text: string | undefined) =>
  text
    ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;opacity:0;">${escapeHtml(text)}${"\u2007\u200c ".repeat(12)}</div>\n`
    : "";

export function renderNotice(c: NoticeContent): RenderedNotice {
  const parts = noticeParts(c);
  return { subject: parts.subject, text: noticeText(parts), html: noticeHtml(parts) };
}
