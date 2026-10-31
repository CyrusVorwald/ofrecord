import { uuidv7 } from "@ofrecord/db/ids";
import { type RecordWrite, writeWeight } from "../records/many-values.ts";
import { type AttributeDef, readRecordValues, withDefaults } from "../records/values.ts";
import type { Tx } from "../session/index.ts";
import { valueCheckOptions } from "../value-era.ts";
import type { PlannedRow } from "./plan.ts";

/**
 * A row's values with each address it fills a part of laid over the address the record holds
 * (records-lists 6.6), so a column of City alone keeps the street.
 */
function overAddresses(
  attributes: readonly AttributeDef[],
  values: Readonly<Record<string, unknown>>,
  before: Readonly<Record<string, unknown>>,
) {
  const addresses = new Set(attributes.filter((a) => a.type === "location").map((a) => a.slug));
  return Object.fromEntries(
    Object.entries(values).map(([slug, value]) => [
      slug,
      addresses.has(slug) && before[slug] && typeof before[slug] === "object"
        ? { ...(before[slug] as object), ...(value as object) }
        : value,
    ]),
  );
}

/**
 * What a plan writes, as `setManyValues` takes it: each created row's values with its attributes'
 * defaults, under the id `idOf` gives it, then each updated Record's values, one row alone updating
 * a Record (review B1), over the values it holds now, which one read gives.
 */
export async function plannedWrites(
  tx: Tx,
  attributes: AttributeDef[],
  rows: readonly PlannedRow[],
  idOf: (row: PlannedRow) => string,
) {
  const updated = new Map<string, Record<string, unknown>>();
  for (const row of rows)
    if (row.outcome === "update") {
      const id = row.record_id as string;
      updated.set(id, { ...updated.get(id), ...row.values });
    }
  const ids = [...updated.keys()];
  const current = await readRecordValues(
    tx,
    ids.map((id) => ({ id, attributes })),
    null,
  );
  const created = rows.filter((r) => r.outcome === "create");
  const writes: RecordWrite[] = [
    ...created.map((row) => ({
      record_id: idOf(row),
      values: withDefaults(attributes, row.values, valueCheckOptions()),
      current: null,
    })),
    ...ids.map((id, i) => ({
      record_id: id,
      values: overAddresses(attributes, updated.get(id) ?? {}, current[i] ?? {}),
      current: current[i] ?? {},
    })),
  ];
  return { created, ids, current, writes };
}

/**
 * What a plan weighs against `IMPORT_MAX_CELLS` (eow-b review R2-S2): the values its apply would
 * insert and close, read against the Records as they are, so a value it leaves as it is weighs
 * nothing, a blank cell of a created row nothing, and each element of a multi-value cell one.
 */
export async function planWeight(tx: Tx, attributes: AttributeDef[], rows: readonly PlannedRow[]) {
  const { writes } = await plannedWrites(tx, attributes, rows, () => uuidv7());
  return writeWeight(attributes, writes);
}
