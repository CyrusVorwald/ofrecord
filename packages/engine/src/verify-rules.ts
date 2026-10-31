import type { Finding, Literal, RuleTable, UnaryTests } from "@ofrecord/schemas";
import {
  booleanAttributeTypes,
  dateAttributeTypes,
  numericAttributeTypes,
} from "@ofrecord/schemas/lists";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { addCalendar, DAY_MS, dayOf, isDateLiteral, parseDay } from "./dates.ts";
import { leaves, type NormalizedRequirement } from "./definition.ts";
import { holds, literalsOf, matchesEntry, matchesTests } from "./evaluate/applicability.ts";
import { findings } from "./findings.ts";
import type { Fact, References, Scalar } from "./state.ts";
import { canonical, describeTests } from "./text.ts";

const numericTypes = new Set<string>(numericAttributeTypes);
const booleanTypes = new Set<string>(booleanAttributeTypes);
const dateTypes = new Set<string>(dateAttributeTypes);

export function literalMatchesType(literal: Literal, type: string): boolean {
  if (literal === null) return true;
  if (typeof literal === "number") return numericTypes.has(type);
  if (typeof literal === "boolean") return booleanTypes.has(type);
  if (isDateLiteral(literal)) return dateTypes.has(type);
  return !numericTypes.has(type) && !booleanTypes.has(type);
}

type Attribute = References["attributes"][number];

/** The Attribute `references` know by `slug`. */
export const attributeOf = (references: References, slug: string): Attribute | undefined =>
  references.attributes.find((a) => a.slug === slug);

/** The most combinations the rule checks try for one table or one Requirement; past it, a check is taken to pass. */
const SWEEP_LIMIT = 100_000;

/**
 * Each number bound, one below the least and one above the greatest, and between two their
 * midpoint, in order; for whole numbers, the number either side of each bound instead. A currency
 * or a rating holds nothing below 0, so none is tried.
 */
function numberLine(literals: Literal[], type: string): number[] {
  const bounds = literals.filter((l): l is number => typeof l === "number").sort((a, b) => a - b);
  const whole = type === "rating";
  const line = bounds.flatMap((n, i) =>
    whole ? [n - 1, n, n + 1] : [i === 0 ? n - 1 : (n + (bounds[i - 1] as number)) / 2, n],
  );
  return [...new Set([...line, (bounds.at(-1) ?? 0) + 1])].filter(
    (n) => type === "number" || n >= 0,
  );
}

/**
 * Each day bound and the day either side of it, in order; with no bound, one day, so a condition
 * that only asks whether a day is set can hold (authoring review B1), as a number line always has
 * a number.
 */
function dayLine(literals: Literal[]): string[] {
  const days = literals.filter(isDateLiteral).flatMap((l) => {
    const day = parseDay(l.date);
    return day ? [-1, 0, 1].map((d) => addCalendar(day, 0, d).toISOString().slice(0, 10)) : [];
  });
  return days.length ? [...new Set(days)].sort(byCodeUnit) : ["2000-01-01"];
}

const texts = (literals: Literal[]): string[] => [
  ...new Set([...literals.filter((l): l is string => typeof l === "string"), "(any other text)"]),
];

/**
 * The values the rule checks try for an input (docs/process-definition.md, Verification), one from
 * each stretch between the bounds its literals name, of the Attribute's type, in order, after not
 * set; then, for an input that holds several, each pair of them, all of them, and all but each
 * literal.
 */
function sweep(literals: Literal[], attribute?: Attribute): Fact[] {
  const type = attribute?.type ?? "";
  const scalars: Scalar[] = numericTypes.has(type)
    ? numberLine(literals, type)
    : dateTypes.has(type)
      ? dayLine(literals)
      : booleanTypes.has(type)
        ? [false, true]
        : texts(literals);
  const lists = attribute?.multiValue
    ? [
        ...scalars.flatMap((a) => scalars.map((b) => [a, b])),
        scalars,
        ...literals.map((l) => scalars.filter((s) => s !== (isDateLiteral(l) ? l.date : l))),
      ]
    : [];
  return [null, ...scalars, ...lists];
}

/** Tests by the Attribute each reads. */
type Cell = [attribute: string, tests: UnaryTests];

/** A table's declared values and rule entries, by the Attribute of their input. */
const tableCells = (t: RuleTable): Cell[] =>
  t.inputs.flatMap((input, j): Cell[] => [
    [input.attribute, input.values ?? []],
    ...t.rules.map((rule): Cell => [input.attribute, rule.when[j] ?? "-"]),
  ]);

/** The values the sweep tries for each Attribute the cells read, by slug. */
function sweepBySlug(cells: Cell[], references: References): Map<string, Fact[]> {
  const literals = new Map<string, Literal[]>();
  for (const [slug, tests] of cells)
    literals.set(slug, [...(literals.get(slug) ?? []), ...literalsOf(tests)]);
  return new Map(
    [...literals].map(([slug, named]) => [slug, sweep(named, attributeOf(references, slug))]),
  );
}

/**
 * Whether some facts make a Requirement apply: its applicability evaluated on every combination
 * the sweep tries for the Attributes it reads, its tables' inputs included, up to `SWEEP_LIMIT`;
 * an Attribute in `unset` held at not set, as a case starts without what nothing fills.
 */
export function satisfiable(
  r: NormalizedRequirement,
  references: References,
  unset: ReadonlySet<string> = new Set(),
): boolean {
  const a = r.appliesWhen;
  if (!a) return true;
  const cells = [
    ...leaves(a).flatMap((x): Cell[] => ("attribute" in x ? [[x.attribute, x.is]] : [])),
    ...r.tables.flatMap(tableCells),
  ];
  // Values every test of an Attribute treats alike are one value to the applicability.
  const inputs = [...sweepBySlug(cells, references)].map(([slug, swept]) => {
    const values = unset.has(slug) ? [null] : swept;
    const tests = cells.flatMap(([s, is]) => (s === slug ? [is] : []));
    const alike = (v: Fact) => tests.map((is) => Number(matchesTests(v, is))).join("");
    return [slug, [...new Map(values.map((v) => [alike(v), v])).values()]] as const;
  });
  if (inputs.reduce((n, [, values]) => n * values.length, 1) > SWEEP_LIMIT) return true;
  const some = (i: number, facts: Record<string, Fact>): boolean => {
    if (i === inputs.length) return holds(a, facts, r.tables) === true;
    const [slug, values] = inputs[i] as (typeof inputs)[number];
    return values.some((v) => some(i + 1, { ...facts, [slug]: v }));
  };
  return some(0, {});
}

/**
 * The pairs of a table's rules that can match one case and so break its hit policy: under
 * `unique` any two, under `any` two with different results (docs/process-definition.md, Rule tables).
 */
function ruleFindings(t: RuleTable, references: References): Finding[] {
  const hit = t.hit ?? "unique";
  const inputs = t.inputs.map((i) => attributeOf(references, i.attribute));
  return t.rules.flatMap((p, i) =>
    t.rules.slice(i + 1).flatMap((q, k) => {
      const differ = canonical([p.result]) !== canonical([q.result]);
      // Each input has one value that passes both entries.
      const meet = p.when.every((e, j) => {
        const sets = [e, q.when[j] ?? "-"].filter((x) => x !== "-");
        return sweep(sets.flatMap(literalsOf), inputs[j]).some((v) =>
          sets.every((t) => matchesTests(v, t)),
        );
      });
      return meet && (hit === "unique" || (hit === "any" && differ))
        ? [findings.ruleOverlap(t.name, i + 1, i + k + 2, hit === "any")]
        : [];
    }),
  );
}

/** Where a number or a day lies on its line, as a number to compare. */
const keyOf = (v: Literal, days: boolean): number | undefined =>
  days ? dayOf(isDateLiteral(v) ? v.date : v) : (v as number);

/**
 * The stretch from the value at `lo` to the value at `hi`, between the bounds at `keys`: from the
 * bound at or below `lo` to the one at or above `hi`, an end left out when no value tried lies on
 * it; days are whole, so an end left out between two bounds is the day beside it.
 */
function stretch(lo: number, hi: number, keys: number[], days: boolean): UnaryTests {
  const bound = (k: number) => (days ? { date: new Date(k).toISOString().slice(0, 10) } : k);
  const from = Math.max(...keys.filter((k) => k <= lo));
  const to = Math.min(...keys.filter((k) => k >= hi));
  const [fromOut, toOut] = [from < lo, to > hi];
  if (from === -Infinity) return [{ op: toOut ? "<" : "<=", value: bound(to) }];
  if (to === Infinity) return [{ op: fromOut ? ">" : ">=", value: bound(from) }];
  if (days) {
    const [a, b] = [from + Number(fromOut) * DAY_MS, to - Number(toOut) * DAY_MS];
    return a === b ? [bound(a)] : [{ from: bound(a), to: bound(b) }];
  }
  const open = (["from", "to"] as const).filter((_, i) => [fromOut, toOut][i]);
  return from === to ? [from] : [{ from, to, open }];
}

/**
 * How a gap reads, by the values each input the sweep fixed before it holds: "Amount is from 25,000
 * (not included) to 50,000 (not included) and Vendor is new", an input left out when every value it can
 * hold is there; undefined when an input holds only not set, several, or values outside its
 * declared values. Undefined for a table with `otherwise`, a rule that is `-` in every input, or an
 * input with no line and no declared values, which have no gap the check can name.
 */
function gapSaying(
  t: RuleTable,
  references: References,
  values: Map<string, Fact[]>,
): ((facts: Record<string, Fact[]>) => string | undefined) | undefined {
  if (t.output.otherwise !== undefined || t.rules.some((rule) => rule.when.every((e) => e === "-")))
    return undefined;
  const cells = tableCells(t);
  const sayers = t.inputs.flatMap((input) => {
    const a = attributeOf(references, input.attribute);
    if (!a) return [];
    const days = dateTypes.has(a.type);
    const ordered = days || numericTypes.has(a.type);
    if (!(ordered || booleanTypes.has(a.type) || input.values)) return [];
    const keys = cells
      .flatMap(([slug, tests]) => (slug === a.slug ? literalsOf(tests) : []))
      .flatMap((l) => keyOf(l, days) ?? []);
    const sayable = (v: Fact): v is Scalar =>
      v !== null && !Array.isArray(v) && (!input.values || matchesTests(v, input.values));
    const every = (values.get(a.slug) as Fact[]).filter(sayable).length;
    const say = (held: Fact[]) => {
      const said = held.filter(sayable);
      if (said.length === 0) return undefined;
      if (said.length === every) return "";
      const key = (v?: Scalar) => keyOf(v as Scalar, days) as number;
      return describeTests(
        a.name,
        ordered ? stretch(key(said[0]), key(said.at(-1)), keys, days) : said,
      );
    };
    return [{ slug: a.slug, say }];
  });
  if (sayers.length < t.inputs.length) return undefined;
  return (facts) => {
    const parts = sayers.flatMap(({ slug, say }) =>
      slug in facts ? [say(facts[slug] as Fact[])] : [],
    );
    return parts.includes(undefined) ? undefined : parts.filter(Boolean).join(" and ");
  };
}

/**
 * What a table's rules break or leave out (docs/process-definition.md, Verification): the pairs that
 * break its hit policy; under `first`, each rule no case reaches; the first ten gaps no rule covers. Input by input, it keeps the rules
 * that still match, one branch for each stretch of neighbouring values that leave the same rules,
 * as Calvanese and colleagues merge them; a stretch none matches is a gap whatever the inputs after
 * it hold, and the first rule left after the last input is reached. Past `limit` values tried,
 * every rule is taken as reached; it is `SWEEP_LIMIT` but in a test, which proves the stop on a
 * table small enough to walk quickly.
 */
export function tableRuleFindings(
  t: RuleTable,
  references: References,
  limit = SWEEP_LIMIT,
): Finding[] {
  const values = sweepBySlug(tableCells(t), references);
  const gap = gapSaying(t, references, values);
  const reached = new Set<number>();
  const gaps = new Set<string>();
  const entry = (k: number, j: number) =>
    (t.rules[k] as RuleTable["rules"][number]).when[j] as UnaryTests;
  const readers = (slug: string) => t.inputs.filter((i) => i.attribute === slug).length;
  const distinct = t.inputs.every((i) => readers(i.attribute) === 1);
  const seen = new Set<string>();
  let tried = 0;
  // With no gap left to name, a branch matters only for a rule not yet reached, and two branches
  // with the same rules left at the same input end alike.
  const settled = (j: number, active: number[]): boolean => {
    if (tried > limit) return true;
    if (gap && gaps.size < 10) return false;
    if (t.hit !== "first" || active.every((k) => reached.has(k))) return true;
    const key = `${j}:${active}`;
    const again = distinct && seen.has(key);
    seen.add(key);
    return again;
  };
  const noteGap = (facts: Record<string, Fact[]>) => {
    const said = gaps.size < 10 ? gap?.(facts) : undefined;
    if (said) gaps.add(said);
  };
  const stretches = (j: number, active: number[], held: Fact[]) => {
    const out: { held: Fact[]; still: number[] }[] = [];
    for (const v of held) {
      tried++;
      const still = active.filter((k) => matchesEntry(v, entry(k, j)));
      const last = out.at(-1);
      if (last && `${last.still}` === `${still}`) last.held.push(v);
      else out.push({ held: [v], still });
    }
    return out;
  };
  const walk = (j: number, active: number[], facts: Record<string, Fact[]>): void => {
    const first = active[0];
    if (first === undefined) noteGap(facts);
    else if (settled(j, active)) return;
    else if (j === t.inputs.length) reached.add(first);
    else {
      // An Attribute two inputs read holds one value for both.
      const slug = (t.inputs[j] as RuleTable["inputs"][number]).attribute;
      const options = facts[slug] ?? (values.get(slug) as Fact[]);
      for (const { held, still } of stretches(j, active, options))
        walk(j + 1, still, { ...facts, [slug]: held });
    }
  };
  walk(0, Object.keys(t.rules).map(Number), {});
  // The lists tried for an input that holds several stand for every list it can hold only while no
  // other input reads it and at most one rule tests it with `not`.
  const sure = t.inputs.every(
    (input, j) =>
      !attributeOf(references, input.attribute)?.multiValue ||
      (readers(input.attribute) === 1 &&
        t.rules.filter((rule) => rule.when[j] !== "-" && !Array.isArray(rule.when[j])).length < 2),
  );
  const unreached =
    t.hit === "first" && sure && tried <= limit
      ? t.rules.flatMap((_, i) => (reached.has(i) ? [] : [findings.ruleUnreachable(t.name, i + 1)]))
      : [];
  return [
    ...ruleFindings(t, references),
    ...unreached,
    ...[...gaps].map((g) => findings.ruleGap(t.name, g)),
  ];
}
