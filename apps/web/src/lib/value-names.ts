import type { QueryCondition } from "@ofrecord/schemas/query";
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import type { ListField } from "@/lib/query-fields";
import { actorDirectory, type RecordRow, recordName, recordsByIds } from "@/lib/tables";

/** A chosen record's name when its read failed; "Another record" means the read found none. */
export const NAME_NOT_LOADED = "Name not loaded";

/** How many ids `get-records-by-ids` takes at once. */
const IDS_AT_ONCE = 200;
/** One non-id refuses the whole read (`z.array(rowId)`), so only a row's id goes to it. */
const ROW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A record's name in a sentence: its title, its first fact, or else the noun. */
const nameOfRecord = (record: RecordRow) =>
  recordName(record, record.facts[0]?.text ?? "Record").name;

/** A value's name where the list knows it itself, which reads nothing. */
const knownName = (field: ListField, value: string) =>
  field.options?.find((o) => o.id === value)?.label;

/**
 * What `conditions`' values are called (F-02), for a chip, a draft's name, and a drill's label: a
 * reference's by its record (`get-records-by-ids`), "Another record" where the reader cannot see
 * one, a person's from the directory, anything else by its option. `nameOf` answers "" while it is
 * being read, so an id never shows.
 */
export function useValueNames(
  conditions: readonly QueryCondition[],
  fieldOf: (key: string) => ListField | undefined,
) {
  const ids = new Set<string>();
  let anyPerson = false;
  for (const condition of conditions) {
    const field = fieldOf(condition.field);
    if (field?.kind === "person") anyPerson = true;
    if (field?.kind !== "reference") continue;
    for (const value of [condition.value].flat())
      if (typeof value === "string" && !knownName(field, value) && ROW_ID.test(value))
        ids.add(value);
  }
  const sorted = [...ids].sort();
  const chunks = Array.from({ length: Math.ceil(sorted.length / IDS_AT_ONCE) }, (_, i) =>
    sorted.slice(i * IDS_AT_ONCE, (i + 1) * IDS_AT_ONCE),
  );
  // The last names stay while one more is read, so a chip already named does not blink.
  const reads = useQueries({
    queries: chunks.map((chunk) => ({
      ...recordsByIds(chunk),
      placeholderData: keepPreviousData,
    })),
  });
  const reading = reads.some((r) => r.isPending || r.isPlaceholderData);
  const records = new Map(reads.flatMap((r) => r.data?.items ?? []).map((row) => [row.id, row]));
  const actors = useQuery({ ...actorDirectory, enabled: anyPerson }).data?.items;
  const nameOfReference = (value: string) => {
    const record = records.get(value);
    if (record) return nameOfRecord(record);
    if (reads.some((r) => r.isError)) return NAME_NOT_LOADED;
    return reading && ROW_ID.test(value) ? "" : "Another record";
  };
  const nameOfPerson = (value: string) =>
    actors?.find((a) => a.id === value)?.display_name ?? (actors ? "Someone" : "");
  return (field: ListField, value: string): string => {
    const known = knownName(field, value);
    if (known !== undefined) return known;
    if (field.kind === "person") return nameOfPerson(value);
    return field.kind === "reference" ? nameOfReference(value) : value;
  };
}
