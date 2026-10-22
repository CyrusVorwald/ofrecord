import { IMPORT_MAX_COLUMNS, IMPORT_MAX_ROWS } from "@ofrecord/schemas/contracts/imports";

/**
 * A spreadsheet's text read as CSV (RFC 4180, wave 7, OR-7): fields split by commas, a field in
 * double quotes holding commas, line breaks, and doubled quotes, rows ended by CRLF or LF; the
 * first row names the columns. Excel's byte order mark is dropped, a cell's outer spaces are
 * trimmed, and rows with no text at all are skipped, as Attio and Airtable read a file, each kept
 * row keeping its number in the spreadsheet. A file Excel saved with semicolons, as it does where
 * the comma is the decimal mark, is read by semicolons; a cell an export guarded against formulas
 * with a leading apostrophe ("'=SUM") reads as the text after it. The server alone reads it, so
 * the browser ships no parser and a file reads the same from every client.
 */
export interface Sheet {
  header: string[];
  rows: string[][];
  /** Each row's number in the spreadsheet, the header being 1, blank rows counted. */
  lines: number[];
}

/** What is wrong with a file, as the import's `text` field says it. */
export class SheetProblem extends Error {}

/**
 * A quoted field from its opening quote at `start`: its text, quotes doubled inside it undone, and
 * where reading goes on, after its closing quote; throws on a quote never closed.
 */
function quotedField(text: string, start: number): [string, number] {
  let field = "";
  let i = start + 1;
  for (;;) {
    const close = text.indexOf('"', i);
    if (close === -1)
      throw new SheetProblem("A quoted value is never closed. Check the file's quotes.");
    field += text.slice(i, close);
    if (text[close + 1] !== '"') return [field, close + 1];
    field += '"';
    i = close + 2;
  }
}

/** Where an unquoted field ends: the next delimiter or line break, or the end of the text. */
const endsAt = (delimiter: string) => new RegExp(`[${delimiter}\\r\\n]`, "g");

/**
 * The field at `start` and what ends it: the delimiter, a line break (CRLF, LF, or CR), or the
 * text's end; and where the next field starts.
 */
function nextField(
  text: string,
  start: number,
  ends: RegExp,
): [string, "," | "line" | "end", number] {
  let field = "";
  let i = start;
  const lead = /^[ \t]*"/.exec(text.slice(start, start + 64));
  if (lead) [field, i] = quotedField(text, start + lead[0].length - 1);
  ends.lastIndex = i;
  const end = ends.exec(text);
  if (!end) return [field + text.slice(i), "end", text.length];
  field += text.slice(i, end.index);
  if (end[0] !== "\r" && end[0] !== "\n") return [field, ",", end.index + 1];
  const crlf = end[0] === "\r" && text[end.index + 1] === "\n";
  return [field, "line", end.index + (crlf ? 2 : 1)];
}

/** The fields of every row of `text`, quotes undone. */
function fieldsOf(text: string, delimiter: string): string[][] {
  const ends = endsAt(delimiter);
  const lines: string[][] = [];
  let line: string[] = [];
  let i = 0;
  while (i < text.length) {
    const [field, ended, next] = nextField(text, i, ends);
    line.push(field);
    if (ended !== ",") {
      lines.push(line);
      line = [];
    }
    i = next;
  }
  // A comma at the very end leaves one empty field after it.
  if (line.length) lines.push([...line, ""]);
  return lines;
}

const blank = (row: readonly string[]) => row.every((cell) => cell.trim() === "");

/**
 * The delimiter the header uses: a semicolon where the first line has semicolons and no comma,
 * as Excel saves a CSV where the comma is the decimal mark; else a comma.
 */
function delimiterOf(text: string): string {
  const first = text.slice(0, text.search(/\r|\n|$/));
  return first.includes(";") && !first.includes(",") ? ";" : ",";
}

/** A cell as written, less the apostrophe an export puts before a formula's first character. */
const unguarded = (cell: string) => (/^'[=+\-@]/.test(cell) ? cell.slice(1) : cell);

/** The header and the rows of a CSV file, or a `SheetProblem` saying why it cannot be imported. */
export function readSheet(text: string): Sheet {
  // The browser decodes the file from its own encoding (S6); one it could not still holds U+FFFD.
  if (text.includes("\uFFFD"))
    throw new SheetProblem(
      "Some characters in this file could not be read. In Excel, save it as CSV UTF-8 and import it again.",
    );
  const body = text.replace(/^\uFEFF/, "");
  const all = fieldsOf(body, delimiterOf(body))
    .map((row, n) => ({ cells: row.map((cell) => unguarded(cell.trim())), line: n + 1 }))
    .filter((row) => !blank(row.cells));
  const [header, ...rows] = all;
  if (!header) throw new SheetProblem("The file is empty.");
  if (header.cells.length > IMPORT_MAX_COLUMNS)
    throw new SheetProblem(`A file to import has at most ${IMPORT_MAX_COLUMNS} columns.`);
  const named = header.cells.map((name, n) => name || `Column ${n + 1}`);
  if (rows.length === 0) throw new SheetProblem("The file has a header row and no rows under it.");
  if (rows.length > IMPORT_MAX_ROWS)
    throw new SheetProblem(
      `A file to import has at most ${IMPORT_MAX_ROWS.toLocaleString("en-GB")} rows. This one has ${rows.length.toLocaleString("en-GB")}. Split it and import each part.`,
    );
  // A row shorter than the header has blanks at its end; one longer keeps its extra cells, which
  // the plan skips it for, so nothing in the file is dropped unsaid. Each row keeps the number the
  // spreadsheet gives it, blank rows above it counted.
  const width = named.length;
  return {
    header: named,
    rows: rows.map(({ cells }) =>
      cells.length >= width ? cells : [...cells, ...Array<string>(width - cells.length).fill("")],
    ),
    lines: rows.map((row) => row.line),
  };
}
