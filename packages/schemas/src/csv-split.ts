import { MULTI_VALUE_SEPARATOR } from "./csv.ts";

// Reading several values back from one cell, for the server's import alone, so the browser's copy
// of the CSV writer carries none of it (the case page's load budget).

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
