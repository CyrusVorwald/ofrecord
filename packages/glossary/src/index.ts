import { readFileSync } from "node:fs";

/**
 * The banned words (docs/glossary.md, "Words that never appear on a user-facing surface"), read from
 * the glossary so the document is the only list, and the one definition of a match that the lint
 * script and every vocabulary test share. A word matches standing alone, in either number, or joined
 * by hyphens to other words (`multi-step`, `step-by-step`), so a CSS class or an identifier that
 * contains it (`step-2`, `stepper`) does not.
 */
const glossaryPath = new URL("../../../docs/glossary.md", import.meta.url);
const SECTION = "## Words that never appear on a user-facing surface";

export function bannedWords(text = readFileSync(glossaryPath, "utf8")): string[] {
  const section = text.split(SECTION)[1]?.split(/^## /m)[0] ?? "";
  const words = [...section.matchAll(/^\| ([^|]+?) \|/gm)]
    .map((m) => (m[1] ?? "").trim())
    .filter((cell) => cell && cell !== "Banned")
    .flatMap((cell) => cell.split(",").map((w) => w.trim()))
    .filter((w) => /^[a-z][a-z -]*$/i.test(w));
  if (words.length === 0) {
    throw new Error("The glossary's banned-word table was not found.");
  }
  return words;
}

/**
 * Matches a banned word standing alone or hyphenated to letters, in either number. Joined by a
 * hyphen to a digit it is a class name, and after a colon or a slash a class variant or a path, so
 * neither matches. `flags` adds `g` for scanning.
 */
export function bannedPattern(words = bannedWords(), flags = "i"): RegExp {
  const alternatives = words.map((w) => w.replace(/[-\s]+/g, "[\\s-]+")).join("|");
  return new RegExp(
    `(?<![\\w:/])(?<!(?:^|[^a-z])-)(${alternatives})s?(?!\\w)(?!-(?![a-z]))`,
    flags,
  );
}

/** The first banned word in `text`, or null. */
export function findBannedWord(text: string, pattern = bannedPattern()): string | null {
  return text.match(pattern)?.[1] ?? null;
}
