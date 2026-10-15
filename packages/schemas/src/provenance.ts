/**
 * Who wrote which characters of a Draft's text (ADR 0013, section 6): the spans the server keeps per
 * text field, and how an edit moves them. Plain functions with no zod, for the browser and the
 * service alike, so the page's labels and the stored record read one rule.
 */

export interface Span {
  start: number;
  end: number;
  by: "model" | "person";
}

/**
 * Who wrote which characters after an edit, from who wrote them before: the text both versions
 * share at the start and the end keeps its writer, and whatever lies between is the person's.
 * Stored on the server, never worked out from the text again, so an edit the person undoes later
 * still shows as theirs until they send.
 */
export function respan(before: string, after: string, spans: readonly Span[]): Span[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  const writerAt = (i: number) =>
    spans.find((s) => i >= s.start && i < s.end)?.by ?? ("person" as const);
  const shift = after.length - before.length;
  const by = Array.from(after, (_, i) => {
    if (i < start) return writerAt(i);
    if (i >= after.length - end) return writerAt(i - shift);
    return "person" as const;
  });
  return merged(by);
}

/** Runs of one writer as spans. */
function merged(by: readonly Span["by"][]): Span[] {
  const out: Span[] = [];
  by.forEach((who, i) => {
    const last = out[out.length - 1];
    if (last && last.by === who && last.end === i) last.end = i + 1;
    else out.push({ start: i, end: i + 1, by: who });
  });
  return out;
}
