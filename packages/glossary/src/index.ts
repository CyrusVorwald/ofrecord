import { readFileSync } from "node:fs";

/**
 * The banned engine words (docs/glossary.md, "Words that never appear on a user-facing surface"),
 * read from the glossary so the document is the only list, and the one definition of a match that
 * the lint script and every vocabulary test share. A compound such as "API token" is allowed and is
 * removed before matching; a CSS class such as `transition-all` does not match because the word
 * must stand alone.
 */
export const glossaryPath = new URL("../../../docs/glossary.md", import.meta.url);

export function bannedWords(text = readFileSync(glossaryPath, "utf8")): string[] {
  const section = text.split("## Words that never appear on a user-facing surface")[1] ?? "";
  const words = [...section.matchAll(/^\| ([^|]+?) \|/gm)]
    .map((m) => (m[1] ?? "").trim())
    .filter((cell) => cell && cell !== "Banned")
    .flatMap((cell) => cell.split(",").map((w) => w.trim()))
    .filter((w) => /^[a-z][a-z -]*$/i.test(w));
  if (words.length < 5) {
    throw new Error(`The glossary's banned-word table was not found (${words.length} words).`);
  }
  return words;
}

/** Compounds that carry a banned word legitimately. */
export const exemptCompounds = /\b(api|access|bearer|refresh|id|csrf|session)\s+tokens?\b/gi;

export const stripExempt = (text: string): string => text.replace(exemptCompounds, " ");

/** Matches a banned word standing alone, in either number; `flags` adds `g` for scanning. */
export function bannedPattern(words = bannedWords(), flags = "i"): RegExp {
  const alternatives = words.map((w) => w.replace(/[-\s]+/g, "[\\s-]+")).join("|");
  return new RegExp(`(?<![\\w:/-])(${alternatives})s?(?![\\w-])`, flags);
}

/** The first banned word in `text`, or null. */
export function findBannedWord(text: string, pattern = bannedPattern()): string | null {
  return stripExempt(text).match(pattern)?.[1] ?? null;
}
