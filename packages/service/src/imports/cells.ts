import { splitValues } from "@ofrecord/schemas/csv-split";
import { checkElement } from "@ofrecord/schemas/value-checks";
import { optionsOf } from "../records/values.ts";

/**
 * A spreadsheet's cell as the value an Attribute takes (wave 7, OR-7): the shape `create-record`
 * reads, which the same checks then judge, so an import accepts nothing a person could not type.
 * The cell is text; each type reads the forms people write in a spreadsheet. A blank cell is no
 * value, and on a record the import updates it leaves the value as it is, as Attio and HubSpot do.
 */
export interface ImportAttribute {
  name: string;
  type: string;
  is_multi_value: boolean;
  config: Record<string, unknown>;
}

/** What the plan read beforehand: the Records named in reference columns, and Members by email. */
export interface CellLookups {
  /** Each referenced Object's Records by lowercase name: their ids. */
  records(objectId: string, name: string): string[];
  /**
   * The Members a person's cell names, by lowercase email, or by name where no email matches
   * (eow-c C9: an export writes a person by name): their Actors.
   */
  actors(said: string): string[];
}

/**
 * A cell read: its value, a problem, or blank. `unknown` marks a value the attribute does not know,
 * as an option it has not, which an optional attribute's row imports left empty (clarity critique).
 * `leftOut` says which of a cell of several values were left out, its known ones kept (minor 12).
 */
export type Cell =
  | { value: unknown; leftOut?: string }
  | { problem: string; unknown?: true }
  | { blank: true };

/** A person's choice for a value in the review (Attio's override): a value, or the cell left blank. */
export type Override = { value: unknown } | { skip: true };

/**
 * Why a column cannot fill an Attribute whole, or null where it can: an address is filled a part a
 * column, such as City (records-lists 6.6), since one cell cannot say which part is which.
 */
export function notImportable(a: { name: string; type: string }): string | null {
  return a.type === "location" ? `Choose a part of ${a.name}, such as City.` : null;
}

/** A whole or decimal number as a spreadsheet writes one, its thousands grouped or not. */
const numeric = /^-?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/;
const yes = new Set(["yes", "y", "true", "1", "x"]);
const no = new Set(["no", "n", "false", "0"]);
const months = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

const two = (n: string) => n.padStart(2, "0");

type Reader = (a: ImportAttribute, text: string, lookups: CellLookups) => Cell;

const fail = (problem: string): Cell => ({ problem });

const number: Reader = (a, text) =>
  numeric.test(text)
    ? { value: Number(text.replaceAll(",", "")) }
    : fail(`${a.name} must be a number, such as 1,250.`);

/** "Its options are Gold, Silver.": what a cell naming another option is told. */
const optionsSaid = (a: ImportAttribute) =>
  `Its options are ${optionsOf(a.config)
    .map((o) => o.label)
    .join(", ")}.`;

const choice: Reader = (a, text) => {
  const option = optionsOf(a.config).find((o) => o.label.toLowerCase() === text.toLowerCase());
  return option
    ? { value: { option_id: option.id } }
    : { ...fail(`${a.name} has no option ${text}. ${optionsSaid(a)}`), unknown: true };
};

/**
 * A cell of several values some of which name no option: the known ones kept, and what it is set
 * to said with what was left out, so a row creating or updating its record says exactly what it
 * writes (clarity review, minor 12).
 */
function someKnown(a: ImportAttribute, values: unknown[], unknown: string[]): Cell {
  const set = readsAs(a, values, "");
  const missing = `${unknown.length === 1 ? "option" : "options"} ${unknown.join(", ")}`;
  return {
    value: values,
    leftOut: `${a.name} is set to ${set}: it has no ${missing}. ${optionsSaid(a)}`,
  };
}

/**
 * An address or a number judged as a record's edit judges it (records-lists 5.2), so a bad one is
 * listed for review, where it may be skipped, and its row is skipped with the same sentence.
 */
const judged: Reader = (a, text) => {
  const checked = checkElement(a, text);
  return checked.ok ? { value: checked.value } : fail(checked.message);
};

/** How each type reads one element of a cell; a type not named takes the text as it is. */
const readers: Record<string, Reader> = {
  email: judged,
  phone: judged,
  number,
  rating: number,
  // "$1,250.00", "1250 USD", "USD 1,250": the amount, and the code where the cell has one.
  currency: (a, text) => {
    const code = /\b([A-Z]{3})\b/.exec(text)?.[1];
    const amount = text
      .replace(/\b[A-Z]{3}\b/, "")
      .trim()
      .replace(/^[$£€]\s*/, "");
    return { value: { amount, currency: code ?? (a.config.currency as string | undefined) } };
  },
  date: (a, text) => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return { value: text };
    // A day as the United States writes it, month first: 10/21/2026.
    const us = months.exec(text);
    if (us) return { value: `${us[3]}-${two(us[1] as string)}-${two(us[2] as string)}` };
    return fail(`${a.name} must be a date, such as 2026-10-21 or 10/21/2026.`);
  },
  checkbox: (a, text) => {
    const said = text.toLowerCase();
    if (yes.has(said)) return { value: true };
    if (no.has(said)) return { value: false };
    return fail(`${a.name} must be yes or no.`);
  },
  select: choice,
  multi_select: choice,
  record_reference: (a, text, lookups) => {
    const found = lookups.records(String(a.config.object_id), text.toLowerCase());
    if (found.length === 1) return { value: { record_id: found[0] } };
    return fail(
      found.length === 0
        ? `No record named ${text} was found for ${a.name}.`
        : `More than one record is named ${text}, so ${a.name} cannot tell which.`,
    );
  },
  // A person by their email, or by a name one Member alone has, as an export writes them (C9).
  actor_reference: (a, text, lookups) => {
    const found = lookups.actors(text.toLowerCase());
    if (found.length === 1) return { value: { actor_id: found[0] } };
    return fail(
      found.length === 0
        ? `No member has the email or name ${text}, for ${a.name}.`
        : `More than one member is named ${text}, so ${a.name} cannot tell which.`,
    );
  },
};

/** One element of a cell, by type; a problem where it is not one. */
const element: Reader = (a, text, lookups) =>
  (readers[a.type] ?? ((_, t) => ({ value: t })))(a, text, lookups);

/**
 * A cell as the Attribute's value: one element, or for an Attribute of several values (Choices
 * among them) the cell split at semicolons outside quotes, as an export writes them (C9). Each element is read by its type; the first
 * that cannot be is the cell's problem.
 */
export function cellValue(
  a: ImportAttribute,
  cell: string,
  lookups: CellLookups,
  override?: Override,
): Cell {
  // A choice made in the review wins over the reading, for every row holding the cell.
  if (override) return "skip" in override ? { blank: true } : { value: override.value };
  const text = cell.trim();
  if (text === "") return { blank: true };
  const why = notImportable(a);
  if (why) return { problem: why };
  const several = a.is_multi_value;
  return several ? severalValues(a, splitValues(text), lookups) : element(a, text, lookups);
}

/**
 * A cell of several values, each element read by its type: an option the attribute has not is
 * left out and the rest kept (`someKnown`); none known, the cell's first such problem stands, as
 * one value's does; any other problem is the cell's.
 */
function severalValues(a: ImportAttribute, parts: string[], lookups: CellLookups): Cell {
  const values: unknown[] = [];
  const unknown: { part: string; read: Cell }[] = [];
  for (const part of parts) {
    const read = element(a, part, lookups);
    if ("value" in read) values.push(read.value);
    else if ("unknown" in read) unknown.push({ part, read });
    else return read;
  }
  if (!unknown.length) return { value: values };
  if (!values.length) return unknown[0]?.read as Cell;
  return someKnown(
    a,
    values,
    unknown.map((u) => u.part),
  );
}

/** Whether the review lists a column's values: those a lookup reads, or whose cells it cannot read. */
export const reviewed = (type: string) =>
  ["select", "multi_select", "record_reference", "actor_reference", "date", "checkbox"].includes(
    type,
  );

/** What a read value imports as, in words, beside its cell in the review. */
export function readsAs(a: ImportAttribute, value: unknown, raw: string): string {
  const one = (v: unknown): string => {
    if (v && typeof v === "object" && "option_id" in v)
      return (
        optionsOf(a.config).find((o) => o.id === (v as { option_id: string }).option_id)?.label ??
        raw
      );
    if (typeof v === "boolean") return v ? "Yes" : "No";
    if (v && typeof v === "object") return raw;
    return String(v);
  };
  return Array.isArray(value) ? value.map(one).join(", ") : one(value);
}
