import { contracts } from "@ofrecord/schemas";
import { operationTitle } from "@ofrecord/schemas/operation-text";

// The assistant's answer as a person reads it (clarity critique, assistant): the model calls the
// API by its operations' names and reads rows by their ids, and the system text asks it to answer
// in plain words, but an answer may still say "I used `get-rendition` on 0190a000-...". What the
// person reads never names a tool nor an id: each operation's name reads as its title's words, and
// an id goes, with "(id ...)" or "ID:" around it. Citations keep pointing at the words they cite.

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** Each operation's name, the longest first, so "list-case-views" is read before "list-cases". */
const names = contracts.map((c) => c.name).sort((a, b) => b.length - a.length);
/** A hyphenated name anywhere, a one-word name ("decide") only in backticks, as code. */
const hyphenated = names.filter((n) => n.includes("-"));

const pattern = new RegExp(
  [
    // An id in brackets, with its label: " (id 0190...)", " (ID: `0190...`)".
    String.raw`\s*\(\s*(?:id\s*:?\s*)?\x60?${ID}\x60?\s*\)`,
    // An id in the text, with its label: " id 0190...", ", ID: 0190..."; never one in a link's path.
    String.raw`(?:,(?=\s*id\b))?\s*(?:\bid\s*:?\s*)?\x60?(?<![/\w-])${ID}\x60?`,
    // An operation's name in backticks.
    String.raw`\x60(${names.join("|")})\x60`,
    // A hyphenated operation's name, not part of a longer word.
    String.raw`(?<![\w-])(${hyphenated.join("|")})(?![\w-])`,
  ].join("|"),
  "gi",
);

/** An operation's name as words inside a sentence: "get-rendition" reads "get rendition". */
const wordsOf = (name: string) => {
  const title = operationTitle(name);
  return `${title.charAt(0).toLowerCase()}${title.slice(1)}`;
};

interface Edit {
  start: number;
  end: number;
  with: string;
}

/** Where an index of the text falls once the edits before it are made. */
function moved(edits: readonly Edit[], at: number, side: "start" | "end"): number {
  let shift = 0;
  for (const e of edits) {
    if (e.end <= at) shift += e.with.length - (e.end - e.start);
    // Inside an edit: a span's start moves to the edit's own start, its end to the edit's end.
    else if (e.start < at) return e.start + shift + (side === "end" ? e.with.length : 0);
    else break;
  }
  return at + shift;
}

/**
 * The answer's text without a tool's name or an id, and its citations moved with the words they
 * cite; a citation left citing nothing goes.
 */
export function plainAnswer<C extends { start: number; end: number }>(
  text: string,
  citations: readonly C[],
): { text: string; citations: C[] } {
  const edits: Edit[] = [];
  for (const m of text.matchAll(pattern)) {
    const name = m[1] ?? m[2];
    const found = names.find((n) => n.toLowerCase() === name?.toLowerCase());
    edits.push({ start: m.index, end: m.index + m[0].length, with: found ? wordsOf(found) : "" });
  }
  if (!edits.length) return { text, citations: [...citations] };
  let out = "";
  let from = 0;
  for (const e of edits) {
    out += text.slice(from, e.start) + e.with;
    from = e.end;
  }
  out += text.slice(from);
  const kept = citations.flatMap((c) => {
    const start = moved(edits, c.start, "start");
    const end = moved(edits, c.end, "end");
    return end > start ? [{ ...c, start, end }] : [];
  });
  return { text: out, citations: kept };
}
