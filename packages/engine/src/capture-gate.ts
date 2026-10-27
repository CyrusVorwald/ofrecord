import type { CaptureRule, CaptureRuleAction } from "@ofrecord/schemas";
import { count } from "./text.ts";

/**
 * The consent gate before capture (ADR 0018, section 6, layer 2), as Granola's transcription
 * policy evaluates: every rule is read, none stops at the first match, and the strictest that
 * matches decides, a block over an override over a confirm. Pure: what it reads is its input.
 */
export interface GateInput {
  /** The Organization's rules, then the Process's, which only add a block or a confirm. */
  rules: readonly CaptureRule[];
  attendees: readonly {
    kind: "member" | "external_participant" | "outside";
    email: string | null;
  }[];
  /**
   * The Process of each Case the Meeting is about, its slug, which a rule matches, and its name as
   * authored, which a finding says: a rule matches any of them (service E-5).
   */
  processes: readonly { slug: string; name: string }[];
  title: string;
}

export interface Matched {
  rule: { id: string; version: number };
  action: CaptureRuleAction;
  /** What it found, one sentence. */
  finding: string;
}

export type GateVerdict = { verdict: "allow" | CaptureRuleAction; matched: Matched[] };

/**
 * The rule no setting removes: capture of anyone outside the Organization waits for the attorney's
 * review of the consent design (OPEN_QUESTIONS.md, question 41; DECISIONS.md, the entry on The Case
 * as a workspace). When the review is done, this becomes false in the release that says so.
 */
const OUTSIDE_CAPTURE_REVIEW_PENDING = true;
const OUTSIDE_REVIEW_RULE: CaptureRule = {
  id: "ofrecord-outside-review",
  version: 1,
  name: "People outside your organization",
  when: { outside_attendees: true },
  action: "block",
};

const strictness: Record<CaptureRuleAction, number> = { confirm: 1, override: 2, block: 3 };

const outside = (a: GateInput["attendees"][number]) => a.kind !== "member";
const domainOf = (email: string | null) => email?.split("@")[1]?.toLowerCase() ?? null;

/** What `rule` finds in `input`, one sentence; null when it does not match. */
function finding(rule: CaptureRule, input: GateInput): string | null {
  const when = rule.when;
  if ("outside_attendees" in when) {
    const n = input.attendees.filter(outside).length;
    return n ? `${count(n, "person", "people")} from outside your organization invited.` : null;
  }
  if ("domain" in when) {
    const n = input.attendees.filter((a) => domainOf(a.email) === when.domain).length;
    return n ? `${count(n, "person", "people")} from ${when.domain} invited.` : null;
  }
  if ("process" in when) {
    const named = input.processes.find((p) => p.slug === when.process);
    return named ? `The case's process is ${named.name}.` : null;
  }
  const lower = when.title_contains.toLowerCase();
  return input.title.toLowerCase().includes(lower)
    ? `The meeting's title has ${when.title_contains} in it.`
    : null;
}

/**
 * The gate's verdict on `input`: `allow` when no rule matches, else the strictest action among those
 * that matched, with every match and what it found. The outside-review rule is read first, always.
 */
export function evaluateGate(input: GateInput): GateVerdict {
  const rules = OUTSIDE_CAPTURE_REVIEW_PENDING
    ? [OUTSIDE_REVIEW_RULE, ...input.rules]
    : input.rules;
  const matched: Matched[] = [];
  for (const rule of rules) {
    const found = finding(rule, input);
    if (found)
      matched.push({
        rule: { id: rule.id, version: rule.version },
        action: rule.action,
        finding: found,
      });
  }
  if (!matched.length) return { verdict: "allow", matched };
  const verdict = matched.reduce<CaptureRuleAction>(
    (worst, m) => (strictness[m.action] > strictness[worst] ? m.action : worst),
    "confirm",
  );
  return { verdict, matched };
}
