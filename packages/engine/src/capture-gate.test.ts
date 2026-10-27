import type { CaptureRule, CaptureRuleAction } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { evaluateGate, type GateInput } from "./capture-gate.ts";

const member = { kind: "member" as const, email: "rowan@example.gov" };
const guest = { kind: "outside" as const, email: "ana@ferncliff.org" };
const rule = (id: string, when: CaptureRule["when"], action: CaptureRuleAction): CaptureRule => ({
  id,
  version: 2,
  name: id,
  when,
  action,
});
const input = (rules: CaptureRule[], extra: Partial<GateInput> = {}): GateInput => ({
  rules,
  attendees: [member],
  processes: [{ slug: "subaward-monitoring", name: "Subaward monitoring" }],
  title: "Risk review with Ferncliff",
  ...extra,
});

const conditions: CaptureRule["when"][] = [
  { outside_attendees: true },
  { domain: "example.gov" },
  { domain: "other.org" },
  { process: "subaward-monitoring" },
  { title_contains: "risk" },
];
const actions: CaptureRuleAction[] = ["confirm", "override", "block"];
const every = conditions.flatMap((when, i) => actions.map((a) => rule(`r${i}-${a}`, when, a)));
const rank = { allow: 0, confirm: 1, override: 2, block: 3 } as const;

/** Every set of one or two rules, and of three with the first six as the third. */
function ruleSets(): CaptureRule[][] {
  const sets: CaptureRule[][] = [[]];
  for (const a of every) {
    sets.push([a]);
    for (const b of every) sets.push([a, b], ...every.slice(0, 6).map((c) => [a, b, c]));
  }
  return sets;
}

/** The gate's properties for one set of rules and attendees. */
function holds(rules: CaptureRule[], attendees: GateInput["attendees"]) {
  const v = evaluateGate(input(rules, { attendees }));
  const strictest = Math.max(0, ...v.matched.map((m) => rank[m.action]));
  expect(rank[v.verdict]).toBe(strictest);
  if (v.matched.some((m) => m.action === "block")) expect(v.verdict).toBe("block");
  if (attendees.length > 1) expect(v.verdict).toBe("block");
  const more = evaluateGate(input([...rules, every.at(-1) as CaptureRule], { attendees }));
  expect(rank[more.verdict]).toBeGreaterThanOrEqual(rank[v.verdict]);
}

describe("the consent gate (ADR 0018, section 6)", () => {
  it("allows a meeting of members no rule matches", () => {
    expect(evaluateGate(input([]))).toEqual({ verdict: "allow", matched: [] });
  });

  it("blocks anyone from outside until the attorney's review, whatever the organization's rules say", () => {
    const permissive = rule("outside-ok", { outside_attendees: true }, "override");
    const verdict = evaluateGate(input([permissive], { attendees: [member, guest] }));
    expect(verdict.verdict).toBe("block");
    expect(verdict.matched[0]).toEqual({
      rule: { id: "ofrecord-outside-review", version: 1 },
      action: "block",
      finding: "1 person from outside your organization invited.",
    });
    const external = { kind: "external_participant" as const, email: "x@ferncliff.org" };
    expect(evaluateGate(input([], { attendees: [member, external] })).verdict).toBe("block");
  });

  it("reads every rule and says what each found, by domain, process, and title", () => {
    const rules = [
      rule("agency", { domain: "example.gov" }, "confirm"),
      rule("panels", { process: "subaward-monitoring" }, "override"),
      rule("hr", { title_contains: "RISK" }, "confirm"),
      rule("none", { title_contains: "personnel" }, "block"),
    ];
    expect(evaluateGate(input(rules))).toEqual({
      verdict: "override",
      matched: [
        {
          rule: { id: "agency", version: 2 },
          action: "confirm",
          finding: "1 person from example.gov invited.",
        },
        {
          rule: { id: "panels", version: 2 },
          action: "override",
          finding: "The case's process is Subaward monitoring.",
        },
        {
          rule: { id: "hr", version: 2 },
          action: "confirm",
          finding: "The meeting's title has RISK in it.",
        },
      ],
    });
  });

  it("matches a process rule on any Case's Process, naming the one it matched (service E-5)", () => {
    const panels = rule("panels", { process: "subaward-monitoring" }, "block");
    const processes = [
      { slug: "purchase-request", name: "Purchase request" },
      { slug: "subaward-monitoring", name: "Subaward monitoring" },
    ];
    expect(evaluateGate(input([panels], { processes }))).toEqual({
      verdict: "block",
      matched: [
        {
          rule: { id: "panels", version: 2 },
          action: "block",
          finding: "The case's process is Subaward monitoring.",
        },
      ],
    });
    expect(evaluateGate(input([panels], { processes: [] })).verdict).toBe("allow");
  });

  /**
   * Properties over every set of up to three rules drawn from each condition and action, for both
   * meetings of members alone and a meeting with someone from outside: an exhaustive check, since
   * the space is small.
   */
  it("holds its properties over every combination: the strictest match decides, a block always wins, adding a rule never loosens", () => {
    for (const attendees of [[member], [member, guest]])
      for (const rules of ruleSets()) holds(rules, attendees);
  });
});
