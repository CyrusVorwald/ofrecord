// The names a sentence mentions, found so each may be drawn as a link to its page (wave 7, AU-9):
// the engine writes every sentence about a definition, and the client composes none, so a
// requirement's sentence is decorated at the names of the policies it cites and the forms it asks
// for, exactly as the engine wrote them, and nothing else.

/** A piece of a sentence: its text, and the index of the name it is, if it is one. */
export interface Piece {
  text: string;
  name?: number;
}

type Found = { at: number; end: number; name: number };

/** Every whole-word place `name` stands in `sentence` that no place in `taken` overlaps. */
function placesOf(sentence: string, name: string, index: number, taken: readonly Found[]): Found[] {
  const places: Found[] = [];
  for (let at = sentence.indexOf(name); at !== -1; at = sentence.indexOf(name, at + name.length)) {
    const end = at + name.length;
    const whole = !/\w/.test(sentence[at - 1] ?? "") && !/\w/.test(sentence[end] ?? "");
    if (whole && !taken.some((f) => at < f.end && end > f.at))
      places.push({ at, end, name: index });
  }
  return places;
}

/**
 * `sentence` cut at each whole-word occurrence of `names`, the longest first where two overlap, each
 * occurrence a piece naming its index; the rest as it is.
 */
export function namesIn(sentence: string, names: readonly string[]): Piece[] {
  const found: Found[] = [];
  const order = names
    .map((_, i) => i)
    .sort((a, b) => (names[b]?.length ?? 0) - (names[a]?.length ?? 0));
  for (const i of order) if (names[i]) found.push(...placesOf(sentence, names[i], i, found));
  found.sort((a, b) => a.at - b.at);
  const pieces: Piece[] = [];
  let last = 0;
  for (const f of found) {
    if (f.at > last) pieces.push({ text: sentence.slice(last, f.at) });
    pieces.push({ text: sentence.slice(f.at, f.end), name: f.name });
    last = f.end;
  }
  if (last < sentence.length) pieces.push({ text: sentence.slice(last) });
  return pieces;
}
