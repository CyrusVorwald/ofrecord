/**
 * The one CSV writer (wave 7, eow-c C11, I5): the Audit package's files, a list's export, the
 * members export, the organization export's tables and an Insight's file, on the server and in the
 * browser, so every file guards formulas alike. RFC 4180 with CRLF line ends, a UTF-8 byte
 * order mark so spreadsheet programs read the encoding, and a header row. Text a spreadsheet would
 * run as a formula is prefixed with an apostrophe (OWASP, CSV injection); numbers are written as they
 * are. Arrays are joined with semicolons, null is an empty cell, booleans are `true` and `false`.
 */
export type CsvValue = string | number | boolean | null | undefined | readonly string[];

export const CSV_BOM = String.fromCharCode(0xfeff);

/**
 * What separates several values in one cell, written and read back: an Attribute of several values
 * exported is imported again by the same mark (eow-c C9), as HubSpot's multiple checkboxes are.
 */
export const MULTI_VALUE_SEPARATOR = ";";

/**
 * Several values as one cell's text, separated by `MULTI_VALUE_SEPARATOR`: a value that holds the
 * mark, a quote, or space at either end is quoted, its quotes doubled, as Airtable and Notion
 * quote a choice that holds their comma, so `splitValues` reads every value back as it was (eow-c
 * review). Values with none of those are written bare, so a plain list reads `Roads;Parks`.
 */
export function joinValues(values: readonly string[]): string {
  return values
    .map((v) => (/[;"]|^\s|\s$/.test(v) ? `"${v.replaceAll('"', '""')}"` : v))
    .join(MULTI_VALUE_SEPARATOR);
}

/**
 * The values `joinValues` wrote, or a person typed, in one cell: split at the mark outside quotes,
 * a quoted value as written, its doubled quotes single, and any other trimmed; empty ones dropped.
 */
export function splitValues(cell: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i <= cell.length) {
    while (cell[i] === " " || cell[i] === "\t") i++;
    const quoted = cell[i] === '"' ? quotedAt(cell, i) : { value: "", next: i };
    const end = cell.indexOf(MULTI_VALUE_SEPARATOR, quoted.next);
    const rest = end === -1 ? cell.slice(quoted.next) : cell.slice(quoted.next, end);
    out.push(cell[i] === '"' ? quoted.value + rest.trimEnd() : rest.trim());
    i = end === -1 ? cell.length + 1 : end + 1;
  }
  return out.filter((v) => v !== "");
}

/** The quoted value that opens at `start`, its doubled quotes single, and where it ends. */
function quotedAt(cell: string, start: number): { value: string; next: number } {
  let value = "";
  let i = start + 1;
  while (i < cell.length) {
    if (cell[i] !== '"') value += cell[i++];
    else if (cell[i + 1] === '"') {
      value += '"';
      i += 2;
    } else return { value, next: i + 1 };
  }
  return { value, next: i };
}

/**
 * Text a spreadsheet would run: a first character that starts a formula, with its full-width forms,
 * or the same after apostrophes, so that a value already led by one keeps it and stripping one
 * apostrophe (`unguarded`, the import's) gives back exactly the value written (review S3).
 */
const formulaStart = /^'*[=+\-@\t\r＝＋－＠]/;

/** A guarded cell as read back: less the one apostrophe `csvCell` put before it. */
export const unguarded = (cell: string) =>
  cell.startsWith("'") && formulaStart.test(cell.slice(1)) ? cell.slice(1) : cell;
const needsQuotes = /[",\r\n]/;

function text(value: string): string {
  const safe = formulaStart.test(value) ? `'${value}` : value;
  return needsQuotes.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`A CSV cell cannot hold ${value}.`);
    return String(value);
  }
  if (typeof value === "string") return text(value);
  return text(joinValues(value));
}

/** One column of a CSV file: its header and how a row's cell is read. */
export interface CsvColumn<T> {
  name: string;
  value: (row: T) => CsvValue;
}

/** A file's start: the BOM and the header row, CRLF-terminated. */
export const csvHead = <T>(columns: readonly CsvColumn<T>[]) =>
  `${CSV_BOM}${columns.map((c) => text(c.name)).join(",")}\r\n`;

/** Rows of a file after its head, each CRLF-terminated, in column order. */
export const csvLines = <T>(columns: readonly CsvColumn<T>[], rows: readonly T[]) =>
  rows.map((row) => `${columns.map((c) => csvCell(c.value(row))).join(",")}\r\n`).join("");

/** A whole file: the BOM, the header row, then one CRLF-terminated row per record, in column order. */
export function csvFile<T>(columns: readonly CsvColumn<T>[], rows: readonly T[]): string {
  return csvHead(columns) + csvLines(columns, rows);
}
