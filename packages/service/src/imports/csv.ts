import { IMPORT_MAX_COLUMNS, IMPORT_MAX_ROWS } from "@ofrecord/schemas/contracts/imports";

/**
 * A spreadsheet's text read as CSV (RFC 4180, wave 7, OR-7): fields split by commas, a field in
 * double quotes holding commas, line breaks, and doubled quotes, rows ended by CRLF or LF; the
 * first row names the columns. Excel's byte order mark is dropped, a cell's outer spaces are
 * trimmed, and rows with no text at all are skipped, as Attio and Airtable read a file. The
 * server alone reads it, so the browser ships no parser and a file reads the same from every client.
 */
export interface Sheet {
  header: string[];
  rows: string[][];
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

/** Where an unquoted field ends: the next comma or line break, or the end of the text. */
const ends = /[,\r\n]/g;

/**
 * The field at `start` and what ends it: a comma, a line break (CRLF, LF, or CR), or the text's
 * end; and where the next field starts.
 */
function nextField(text: string, start: number): [string, "," | "line" | "end", number] {
  let field = "";
  let i = start;
  const lead = /^[ \t]*"/.exec(text.slice(start, start + 64));
  if (lead) [field, i] = quotedField(text, start + lead[0].length - 1);
  ends.lastIndex = i;
  const end = ends.exec(text);
  if (!end) return [field + text.slice(i), "end", text.length];
  field += text.slice(i, end.index);
  if (end[0] === ",") return [field, ",", end.index + 1];
  const crlf = end[0] === "\r" && text[end.index + 1] === "\n";
  return [field, "line", end.index + (crlf ? 2 : 1)];
}

/** The fields of every line of `text`, quotes undone. */
function fieldsOf(text: string): string[][] {
  const lines: string[][] = [];
  let line: string[] = [];
  let i = 0;
  while (i < text.length) {
    const [field, ended, next] = nextField(text, i);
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

/** The header and the rows of a CSV file, or a `SheetProblem` saying why it cannot be imported. */
export function readSheet(text: string): Sheet {
  const all = fieldsOf(text.replace(/^﻿/, ""))
    .map((row) => row.map((cell) => cell.trim()))
    .filter((row) => !blank(row));
  const [header, ...rows] = all;
  if (!header) throw new SheetProblem("The file is empty.");
  if (header.length > IMPORT_MAX_COLUMNS)
    throw new SheetProblem(`A file to import has at most ${IMPORT_MAX_COLUMNS} columns.`);
  const named = header.map((name, n) => name || `Column ${n + 1}`);
  if (rows.length === 0) throw new SheetProblem("The file has a header row and no rows under it.");
  if (rows.length > IMPORT_MAX_ROWS)
    throw new SheetProblem(
      `A file to import has at most ${IMPORT_MAX_ROWS.toLocaleString("en-GB")} rows. This one has ${rows.length.toLocaleString("en-GB")}. Split it and import each part.`,
    );
  // A row shorter than the header has blanks at its end; one longer keeps its extra cells, which
  // the plan skips it for, so nothing in the file is dropped unsaid.
  const width = named.length;
  return {
    header: named,
    rows: rows.map((row) =>
      row.length >= width ? row : [...row, ...Array<string>(width - row.length).fill("")],
    ),
  };
}
