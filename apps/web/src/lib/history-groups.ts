// History read as acts (wave 7, OR-5, CMP-4): the values one person set together, in one channel and
// one case, within a second of each other, are one act, as Attio's Activity reads "changed 3
// attributes" and Linear's history folds one person's edits; a case's history folds a person's run
// of entries the same way (`runsOf`). Unlike Attio's, an act keeps every value it set, so nothing in
// between is hidden: the act opens to its values.

/** What a value says about how it was set, as `get-record-history` answers each row. */
export interface SetValue {
  id: string;
  attribute_name: string;
  active_from: string;
  created_by_actor_id: string;
  channel: string;
  case_id: string | null;
}

/** One act: who, how, in which case, from when, and the values it set, newest first. */
export interface Act<V extends SetValue> {
  key: string;
  actor: string;
  channel: string;
  caseId: string | null;
  at: string;
  values: V[];
  /** The attributes it set, each once, in the order the values came. */
  attributes: string[];
}

/** How far apart two values of one act may be set. */
const ACT_MS = 1_000;

/** What says who did a row, how, where, and when, for folding rows into runs. */
export interface RunOf<R> {
  actor: (row: R) => string;
  channel: (row: R) => string;
  /** The case, or whatever else a run stays within; null for none. */
  scope: (row: R) => string | null;
  at: (row: R) => string;
  /** Whether the row may join a run at all; one that may not stands alone. */
  joins?: (row: R) => boolean;
}

/**
 * Consecutive rows in the order given, folded into runs, the one grouping Case history and record
 * history share: a row joins the run before it when the same person did it through the same channel
 * in the same scope within `windowMs` of the run's last row, both may join, and the run holds fewer
 * than `most` rows.
 */
export function runsOf<R>(
  rows: readonly R[],
  of: RunOf<R>,
  windowMs: number,
  most = Number.POSITIVE_INFINITY,
): R[][] {
  const joins = of.joins ?? (() => true);
  const runs: R[][] = [];
  for (const row of rows) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    const near =
      last !== undefined && Math.abs(Date.parse(of.at(last)) - Date.parse(of.at(row))) <= windowMs;
    if (
      run &&
      last !== undefined &&
      run.length < most &&
      near &&
      joins(last) &&
      joins(row) &&
      of.actor(last) === of.actor(row) &&
      of.channel(last) === of.channel(row) &&
      of.scope(last) === of.scope(row)
    )
      run.push(row);
    else runs.push([row]);
  }
  return runs;
}

const valueRun: RunOf<SetValue> = {
  actor: (v) => v.created_by_actor_id,
  channel: (v) => v.channel,
  scope: (v) => v.case_id,
  at: (v) => v.active_from,
};

/**
 * Consecutive values, newest first as the history reads them, folded into acts: a value joins the
 * act before it when the same person set it through the same channel in the same case within
 * `ACT_MS` of that act's last value.
 */
export function actsOf<V extends SetValue>(values: readonly V[]): Act<V>[] {
  return runsOf(values, valueRun, ACT_MS).map((run) => {
    const first = run[0] as V;
    return {
      key: first.id,
      actor: first.created_by_actor_id,
      channel: first.channel,
      caseId: first.case_id,
      at: first.active_from,
      values: run,
      attributes: [...new Set(run.map((v) => v.attribute_name))],
    };
  });
}

/** "Amount", "Amount and Category", "Amount, Category, and Vendor". */
export function listed(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

/** Whether an act made the record: set within `ACT_MS` of when the record was made. */
export const madeIt = (act: Pick<Act<SetValue>, "at" | "caseId">, createdAt: string) =>
  act.caseId === null && Math.abs(Date.parse(act.at) - Date.parse(createdAt)) <= ACT_MS;
