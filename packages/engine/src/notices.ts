import { stop } from "./text.ts";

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
    returned?: { byName: string; fromName: string; rationale?: string } | undefined;
    escalated?: boolean | undefined;
  },
): string[] {
  const name = input.requirement;
  const r = input.returned;
  const leads: Record<AssignmentNoticeKind, string[]> = {
    assigned: [
      input.escalated
        ? `${name} is overdue and was escalated to you.`
        : `${name} is waiting on you.`,
    ],
    reassigned: [`${name} was reassigned to you.`],
    returned: [
      ...(r
        ? [
            `${r.byName} returned Case ${input.caseNumber} to you from ${r.fromName}${r.rationale ? `: ${stop(r.rationale)}` : "."}`,
          ]
        : []),
      `${name} is open again.`,
    ],
    overdue: [`${name} is overdue.`],
    resent: [`Here is a new link for ${name}.`],
  };
  return leads[kind];
}
