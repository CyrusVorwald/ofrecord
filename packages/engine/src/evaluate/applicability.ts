import type {
  Applicability,
  Literal,
  RuleTable,
  Test,
  UnaryTest,
  UnaryTests,
} from "@ofrecord/schemas";
import { dayOf, isDateLiteral } from "../dates.ts";
import type { NormalizedRequirement, TableTest } from "../definition.ts";
import type { Fact, Scalar } from "../state.ts";

type Comparison = "<" | "<=" | ">" | ">=";

/** A fact and a literal as two numbers to compare: numbers as they are, days by their midnight UTC; undefined when they do not compare. */
function ordered(fact: Scalar, value: Literal): [number, number] | undefined {
  if (typeof value === "number") return typeof fact === "number" ? [fact, value] : undefined;
  if (!isDateLiteral(value)) return undefined;
  const [day, bound] = [dayOf(fact), dayOf(value.date)];
  return day === undefined || bound === undefined ? undefined : [day, bound];
}

function compare(pair: [number, number] | undefined, op: Comparison): boolean {
  if (!pair) return false;
  const [fact, value] = pair;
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

/** One fact value against one test: equality, an ordered comparison, or a range whose `open` ends are left out. */
function matchesOne(fact: Scalar, test: Exclude<UnaryTest, null>): boolean {
  if (typeof test !== "object") return fact === test;
  if ("op" in test) return compare(ordered(fact, test.value), test.op);
  if ("from" in test) {
    const open = test.open ?? [];
    return (
      compare(ordered(fact, test.from), open.includes("from") ? ">" : ">=") &&
      compare(ordered(fact, test.to), open.includes("to") ? "<" : "<=")
    );
  }
  const pair = ordered(fact, test);
  return pair !== undefined && pair[0] === pair[1];
}

function matchesUnary(fact: Fact, test: UnaryTest): boolean {
  if (test === null) return fact === null || (Array.isArray(fact) && fact.length === 0);
  if (fact === null) return false;
  return Array.isArray(fact) ? fact.some((f) => matchesOne(f, test)) : matchesOne(fact, test);
}

/** Unary tests over facts (docs/process-definition.md, Applicability), and a rule table's cells. */
export function matchesTests(fact: Fact, tests: UnaryTests): boolean {
  if (tests === "-") return fact !== null && !(Array.isArray(fact) && fact.length === 0);
  if (Array.isArray(tests)) return tests.some((t) => matchesUnary(fact, t));
  return !tests.not.some((t) => matchesUnary(fact, t));
}

/** A rule's entry against its input: a test, or `-`, which matches whatever the input holds, set or not. */
export const matchesEntry = (fact: Fact, tests: UnaryTests): boolean =>
  tests === "-" || matchesTests(fact, tests);

export const factOf = (facts: Record<string, Fact>, attribute: string): Fact =>
  facts[attribute] ?? null;

/** A literal as a fact holds it: a day as its `YYYY-MM-DD` text. */
const asFact = (literal: Literal): Scalar | null =>
  isDateLiteral(literal) ? literal.date : literal;

/** What a rule table gives on some facts, with the rules that gave it or broke its hit policy, by index. */
export interface TableResult {
  /** Undefined when the matching rules break the hit policy: no result, as DMN gives null. */
  result?: Fact;
  rules: number[];
}

/** A rule table under its hit policy (docs/process-definition.md, Rule tables); `-` matches any input, set or not. */
export function tableResult(table: RuleTable, facts: Record<string, Fact>): TableResult {
  const inputs = table.inputs.map((input) => factOf(facts, input.attribute));
  const matched = table.rules.flatMap((rule, i) =>
    rule.when.every((tests, j) => matchesEntry(inputs[j] ?? null, tests))
      ? [{ i, result: asFact(rule.result) }]
      : [],
  );
  const rules = matched.map((m) => m.i);
  const results = matched.map((m) => m.result);
  const first = results[0] ?? null;
  if (rules.length === 0) return { result: asFact(table.output.otherwise ?? null), rules };
  switch (table.hit ?? "unique") {
    case "first":
      return { result: first, rules: rules.slice(0, 1) };
    case "collect":
      return { result: results.filter((r): r is Scalar => r !== null), rules };
    case "any":
      return results.every((r) => r === first) ? { result: first, rules } : { rules };
    default:
      return rules.length === 1 ? { result: first, rules } : { rules };
  }
}

/**
 * Whether a test or an applicability holds; undefined when it has no answer, as a table with no
 * result leaves it, and as `not`, `any`, and `all` carry it on, so DMN's null is kept.
 */
export function holds(
  a: Applicability | Test,
  facts: Record<string, Fact>,
  tables: RuleTable[],
): boolean | undefined {
  if ("attribute" in a) return matchesTests(factOf(facts, a.attribute), a.is);
  if ("not" in a) {
    const part = holds(a.not, facts, tables);
    return part === undefined ? undefined : !part;
  }
  if ("table" in a) {
    const table = tables.find((t) => t.id === a.table);
    const result = table && tableResult(table, facts).result;
    return result === undefined ? undefined : matchesTests(result, a.is);
  }
  // `any` is settled by a part that holds, `all` by one that fails.
  const settles = "any" in a;
  const parts = ("any" in a ? a.any : a.all).map((x) => holds(x, facts, tables));
  return parts.includes(settles) ? settles : parts.includes(undefined) ? undefined : !settles;
}

/** Whether a Requirement applies. Absent `appliesWhen` always applies; one with no answer does not. */
export const applies = (
  r: Pick<NormalizedRequirement, "appliesWhen" | "tables">,
  facts: Record<string, Fact>,
): boolean => !r.appliesWhen || holds(r.appliesWhen, facts, r.tables) === true;

/**
 * The tests that settle an applicability, which "why this is required" names: of an `all`, the
 * parts that fail, or every part when none does; of an `any`, the parts that hold, or every part
 * when none does.
 */
export function settling(
  a: Applicability | Test,
  facts: Record<string, Fact>,
  tables: RuleTable[],
): (Test | TableTest)[] {
  if ("attribute" in a || "table" in a) return [a];
  if ("not" in a) return settling(a.not, facts, tables);
  const settles = "any" in a;
  const parts = "any" in a ? a.any : a.all;
  const deciding = parts.filter((x) => holds(x, facts, tables) === settles);
  return (deciding.length ? deciding : parts).flatMap((x) => settling(x, facts, tables));
}

/** Literals a test set mentions, a range's bounds included, for verification. */
export function literalsOf(tests: UnaryTests): Literal[] {
  if (tests === "-") return [];
  return (Array.isArray(tests) ? tests : tests.not).flatMap((t) =>
    t === null || typeof t !== "object" || isDateLiteral(t)
      ? [t]
      : "op" in t
        ? [t.value]
        : [t.from, t.to],
  );
}
