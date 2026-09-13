import type { Requirement, Test, UnaryTest, UnaryTests } from "@ofrecord/schemas";
import type { Fact, Scalar } from "../state.ts";

/** Unary tests over facts (docs/process-definition.md, Applicability). */
function compare(fact: Scalar, op: "<" | "<=" | ">" | ">=", value: number): boolean {
  if (typeof fact !== "number") return false;
  switch (op) {
    case "<":
      return fact < value;
    case "<=":
      return fact <= value;
    case ">":
      return fact > value;
    default:
      return fact >= value;
  }
}

export function matchesUnary(fact: Fact, test: UnaryTest): boolean {
  if (test !== null && typeof test === "object") {
    if (typeof test.value !== "number" || fact === null) return false;
    const value = test.value;
    return Array.isArray(fact)
      ? fact.some((f) => compare(f, test.op, value))
      : compare(fact, test.op, value);
  }
  if (test === null) return fact === null || (Array.isArray(fact) && fact.length === 0);
  if (fact === null) return false;
  return Array.isArray(fact) ? fact.some((f) => f === test) : fact === test;
}

export function matchesTests(fact: Fact, tests: UnaryTests): boolean {
  if (tests === "-") return fact !== null && !(Array.isArray(fact) && fact.length === 0);
  if (Array.isArray(tests)) return tests.some((t) => matchesUnary(fact, t));
  return !tests.not.some((t) => matchesUnary(fact, t));
}

export const factOf = (facts: Record<string, Fact>, attribute: string): Fact =>
  facts[attribute] ?? null;

/** Whether a Requirement applies, with the tests it matched. Absent `appliesWhen` always applies. */
export function applies(
  requirement: Pick<Requirement, "appliesWhen">,
  facts: Record<string, Fact>,
): { applies: boolean; tests: Test[] } {
  const tests = requirement.appliesWhen?.all ?? [];
  return { applies: tests.every((t) => matchesTests(factOf(facts, t.attribute), t.is)), tests };
}

/** Literals a test set mentions, for structural satisfiability in verification. */
export function literalsOf(tests: UnaryTests): (Scalar | null)[] {
  if (tests === "-") return [];
  const list = Array.isArray(tests) ? tests : tests.not;
  return list.map((t) => (t !== null && typeof t === "object" ? t.value : t));
}
