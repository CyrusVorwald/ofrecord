// A history entry's sentence as the case's activity shows it (wave 7, CMP-4): the engine's sentence
// carries the reason given ("Avery Admin waived Legal review: Covered by the master agreement."),
// which the row says once, under the sentence, with its citations drawn. The API's and the audit
// package's sentences keep it.

/** As the engine ends a reason inside a sentence: with a full stop unless it has one. */
const stopped = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/**
 * `sentence` without the reason the engine wrote into it, its first sentence ending where the
 * reason began; the sentence as it is when the reason is not found in it whole, so nothing is
 * lost: "Avery Admin waived Legal review." for "Avery Admin waived Legal review: Covered.", and
 * after a condition's text, "… on Legal review: Provide the certificate." for "… on Legal review:
 * Provide the certificate. Looks fine."
 */
export function withoutReason(sentence: string, reason: string | null | undefined): string {
  const said = reason?.trim();
  if (!said) return sentence;
  const tail = stopped(said);
  const ends = (at: number) =>
    at + tail.length === sentence.length || sentence[at + tail.length] === " ";
  const alone = sentence.lastIndexOf(`: ${tail}`);
  if (alone >= 0 && ends(alone + 2))
    return `${sentence.slice(0, alone)}.${sentence.slice(alone + 2 + tail.length)}`;
  const after = sentence.lastIndexOf(`. ${tail}`);
  if (after >= 0 && ends(after + 2))
    return `${sentence.slice(0, after + 1)}${sentence.slice(after + 2 + tail.length)}`;
  return sentence;
}
