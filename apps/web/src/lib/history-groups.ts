// History read as acts (wave 7, OR-5): the values one person set together, in one channel and one
// case, within a second of each other, are one act, as Attio's Activity reads "changed 3
// attributes" and Linear's history folds one person's edits. Unlike Attio's, an act keeps every
// value it set, so nothing in between is hidden: the act opens to its values.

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

/**
 * Consecutive values, newest first as the history reads them, folded into acts: a value joins the
 * act before it when the same person set it through the same channel in the same case within
 * `ACT_MS` of that act's latest value.
 */
export function actsOf<V extends SetValue>(values: readonly V[]): Act<V>[] {
  const acts: Act<V>[] = [];
  for (const v of values) {
    const last = acts.at(-1);
    const near =
      last !== undefined && Math.abs(Date.parse(last.at) - Date.parse(v.active_from)) <= ACT_MS;
    if (
      last &&
      near &&
      last.actor === v.created_by_actor_id &&
      last.channel === v.channel &&
      last.caseId === v.case_id
    ) {
      last.values.push(v);
      if (!last.attributes.includes(v.attribute_name)) last.attributes.push(v.attribute_name);
    } else
      acts.push({
        key: v.id,
        actor: v.created_by_actor_id,
        channel: v.channel,
        caseId: v.case_id,
        at: v.active_from,
        values: [v],
        attributes: [v.attribute_name],
      });
  }
  return acts;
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
