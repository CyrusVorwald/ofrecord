import { uuidv7 } from "@ofrecord/db/ids";
import { canonical, type Fact } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { invalidFields } from "../errors.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import {
  type AttributeDef,
  checkNamed,
  foreignRecordIssues,
  lockedUniqueness,
  toLiteral,
  uniqueClash,
  type ValueScope,
  valuesBySlug,
} from "./values.ts";

/**
 * `setValues` for many Records at once (records-lists R3-S1, R3-S3): the same rules, written in a
 * few statements whatever the count, so an import of thousands of rows holds its transaction for
 * seconds, not one round trip a value. One statement closes every changed value, then the new
 * values go in, each unique Attribute's in statements of its own, so a clash names its Attribute.
 */

/** The most rows one statement carries: its one jsonb parameter stays a few megabytes. */
const ROWS_A_STATEMENT = 5_000;

const inChunks = <T>(list: readonly T[]) =>
  Array.from({ length: Math.ceil(list.length / ROWS_A_STATEMENT) }, (_, i) =>
    list.slice(i * ROWS_A_STATEMENT, (i + 1) * ROWS_A_STATEMENT),
  );

/** One Record's values to write, with what it holds now: none for a Record made in this transaction. */
export interface RecordWrite {
  record_id: string;
  values: Readonly<Record<string, unknown>>;
  current: Readonly<Record<string, unknown>> | null;
}

/** What `setValues` answers of each Record, in the writes' order. */
export interface RecordWritten {
  changed: string[];
  previous: Record<string, Fact>;
}

interface ValueRow {
  id: string;
  attribute_id: string;
  record_id: string;
  value: unknown;
  ordinal: number;
}

/** How many Records are checked before the event loop is let run, so a large write never stalls it. */
const RECORDS_A_TURN = 250;

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Each Record's changed Attributes and the rows of their new values, every value checked first,
 * yielding between turns: the worker shares the process with the API, and checking 30,000 values
 * at once held every request behind it (records-lists R3-S1, measured).
 */
async function diffed(attributes: readonly AttributeDef[], writes: readonly RecordWrite[]) {
  const bySlug = new Map(attributes.map((a) => [a.slug, a]));
  const none = valuesBySlug(attributes, [], "value");
  const inserts: ValueRow[] = [];
  const closes: { record_id: string; attribute_id: string }[] = [];
  const written: RecordWritten[] = [];
  for (const [i, w] of writes.entries()) {
    if (i > 0 && i % RECORDS_A_TURN === 0) await turn();
    written.push(diffOne(bySlug, w, w.current ?? none, { inserts, closes }));
  }
  return { inserts, closes, written };
}

/**
 * What `writes` cost `setManyValues`: each value it inserts, every element of a multi-value one
 * included, and each value it closes because another replaces it or it is cleared. A value written
 * as it stands costs nothing, as it writes nothing (eow-b review R2-S2, N1).
 */
export async function writeWeight(
  attributes: readonly AttributeDef[],
  writes: readonly RecordWrite[],
): Promise<{ added: number; replaced: number }> {
  const { inserts, closes } = await diffed(attributes, writes);
  const slugOf = new Map(attributes.map((a) => [a.id, a.slug]));
  const held = new Map(writes.map((w) => [w.record_id, w.current]));
  const replaced = closes.filter((c) => {
    const was = held.get(c.record_id)?.[slugOf.get(c.attribute_id) ?? ""];
    return was !== null && was !== undefined && !(Array.isArray(was) && was.length === 0);
  }).length;
  return { added: inserts.length, replaced };
}

/** One Record's changes against `current`, its rows to close and to insert pushed onto `into`. */
function diffOne(
  bySlug: ReadonlyMap<string, AttributeDef>,
  w: RecordWrite,
  current: Readonly<Record<string, unknown>>,
  into: { inserts: ValueRow[]; closes: { record_id: string; attribute_id: string }[] },
): RecordWritten {
  const out: RecordWritten = { changed: [], previous: {} };
  for (const [slug, raw] of Object.entries(w.values)) {
    const [a, elements] = checkNamed(bySlug, slug, raw);
    const after = a.is_multi_value ? elements : (elements[0] ?? null);
    if (canonical(current[a.slug]) === canonical(after)) continue;
    out.changed.push(a.slug);
    out.previous[a.slug] = toLiteral(a, current[a.slug]);
    if (w.current) into.closes.push({ record_id: w.record_id, attribute_id: a.id });
    for (const [ordinal, value] of elements.entries())
      into.inserts.push({
        id: uuidv7(),
        attribute_id: a.id,
        record_id: w.record_id,
        value,
        ordinal,
      });
  }
  return out;
}

/** The record ids a reference value names. */
const namedIds = (value: unknown) =>
  [value]
    .flat()
    .map((e) => (e as { record_id?: unknown } | null)?.record_id)
    .filter((id): id is string => typeof id === "string");

/** The first reference, of any write, to no record of its Attribute's Object the caller can see. */
async function refuseForeign(
  tx: Tx,
  attributes: readonly AttributeDef[],
  writes: readonly RecordWrite[],
  written: readonly RecordWritten[],
) {
  const references = attributes.filter((a) => a.type === "record_reference");
  if (!references.length) return;
  const touched = writes.flatMap((w, i) => {
    const changed = references.filter((a) => written[i]?.changed.includes(a.slug));
    return changed.length ? [{ w, changed }] : [];
  });
  if (!touched.length) return;
  // One read of every record named, then each write judged against it.
  const ids = touched.flatMap(({ w, changed }) =>
    changed.flatMap((a) => namedIds(w.values[a.slug])),
  );
  const found = ids.length
    ? await rows<{ id: string; object_id: string }>(
        tx,
        sql`SELECT id, object_id FROM records WHERE id = ANY(${uuidArray([...new Set(ids)])})`,
      )
    : [];
  const seen = new Map(found.map((r) => [r.id, r.object_id]));
  for (const { w, changed } of touched) {
    const missing = changed.find((a) =>
      namedIds(w.values[a.slug]).some((id) => seen.get(id) !== a.config.object_id),
    );
    // The sentence is the one `setValues` composes for the Record alone.
    if (missing) throw invalidFields(await foreignRecordIssues(tx, [missing], w.values));
  }
}

/** Writes `writes`' values as `setValues` writes one Record's; answers each Record's changes. */
export async function setManyValues(
  tx: Tx,
  scope: ValueScope,
  attributes: AttributeDef[],
  writes: readonly RecordWrite[],
): Promise<RecordWritten[]> {
  const { inserts, closes, written } = await diffed(attributes, writes);
  await refuseForeign(tx, attributes, writes, written);
  // Locked before the closes, as setValues locks: a change of uniqueness that took the Attribute
  // between the closes and this lock would wait on the closed rows while this waited on it.
  const uniqueness = await lockedUniqueness(tx, [
    ...inserts.map((r) => r.attribute_id),
    ...closes.map((c) => c.attribute_id),
  ]);
  for (const chunk of inChunks(closes))
    await tx.execute(
      sql`UPDATE attribute_values v SET active_until = ${scope.now}
            FROM jsonb_to_recordset(${jsonb(chunk)}) AS c(record_id uuid, attribute_id uuid)
           WHERE v.record_id = c.record_id AND v.attribute_id = c.attribute_id AND v.active_until IS NULL`,
    );
  const unique = new Map(
    attributes.filter((a) => uniqueness.get(a.id) ?? a.is_unique).map((a) => [a.id, a]),
  );
  // The Attribute's uniqueness written with each value, which the table's check holds to it, so
  // the insert runs no trigger of its own per row (migration 0150).
  const insert = (chunk: readonly ValueRow[]) =>
    tx.execute(
      sql`INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, record_id, value, ordinal, active_from, channel, history_id, enforced_unique, created_by_actor_id)
          SELECT n.id, ${scope.organizationId}, ${scope.projectId}, n.attribute_id, n.record_id, n.value, n.ordinal, ${scope.now}, ${scope.channel}, NULL, n.enforced_unique, ${scope.actorId}
            FROM jsonb_to_recordset(${jsonb(chunk.map((r) => ({ ...r, enforced_unique: unique.has(r.attribute_id) })))}) AS n(id uuid, attribute_id uuid, record_id uuid, value jsonb, ordinal int, enforced_unique boolean)`,
    );
  for (const chunk of inChunks(inserts.filter((r) => !unique.has(r.attribute_id))))
    await insert(chunk);
  for (const a of unique.values())
    for (const chunk of inChunks(inserts.filter((r) => r.attribute_id === a.id)))
      await insert(chunk).catch((error: unknown) => {
        throw uniqueClash(error, a);
      });
  return written;
}
