/**
 * Who wrote which characters of a text (ADR 0013, section 6; ADR 0016, section 2): the spans the
 * server keeps, and how an edit moves them. Plain functions with no zod, for the browser, the
 * engine and the service alike, so the page's labels and the stored record read one rule. Offsets
 * are UTF-16 code units, as `String.length` and an editor's selection count them.
 */

/** Who wrote a part of a Draft's text: the model or the person. */
export const draftSpanAuthors = ["model", "person"] as const;

export interface Span {
  start: number;
  end: number;
  by: (typeof draftSpanAuthors)[number];
}

/** The common prefix and suffix of two strings, the suffix never overlapping the prefix. */
function sharedEnds(a: string, b: string): { prefix: number; suffix: number } {
  const most = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < most && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < most - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  return { prefix, suffix };
}

/**
 * What an edit from `before` to `after` keeps of the spans over `before`: the part of each in the
 * unchanged head stays, and the part in the unchanged tail moves by the change in length. The
 * changed middle, `edited`, is the editor's.
 */
export function keptSpans<T extends { start: number; end: number }>(
  spans: readonly T[],
  before: string,
  after: string,
): { kept: T[]; edited: { start: number; end: number } } {
  const { prefix, suffix } = sharedEnds(before, after);
  const shift = after.length - before.length;
  const tail = before.length - suffix;
  const kept: T[] = [];
  for (const span of spans) {
    if (span.start < prefix) kept.push({ ...span, end: Math.min(span.end, prefix) });
    if (span.end > tail)
      kept.push({ ...span, start: Math.max(span.start, tail) + shift, end: span.end + shift });
  }
  return { kept, edited: { start: prefix, end: after.length - suffix } };
}

/**
 * Who wrote which characters after an edit, from who wrote them before: the text both versions
 * share at the start and the end keeps its writer, and whatever lies between is the person's, as
 * is any text no span covered. Stored on the server, never worked out from the text again, so an
 * edit the person undoes later still shows as theirs until they send.
 */
export function respan(before: string, after: string, spans: readonly Span[]): Span[] {
  const { kept, edited } = keptSpans(spans, before, after);
  const placed = [...kept, { ...edited, by: "person" as const }].sort((x, y) => x.start - y.start);
  const out: Span[] = [];
  const add = (start: number, end: number, by: Span["by"]) => {
    if (end <= start) return;
    const last = out[out.length - 1];
    if (last && last.by === by && last.end === start) last.end = end;
    else out.push({ start, end, by });
  };
  let at = 0;
  for (const span of placed) {
    const start = Math.max(span.start, at);
    const end = Math.min(span.end, after.length);
    if (end <= start) continue;
    add(at, start, "person");
    add(start, end, span.by);
    at = end;
  }
  add(at, after.length, "person");
  return out;
}
