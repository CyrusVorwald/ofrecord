import type { TypeSource } from "./lists.ts";
import type { ProcessDefinition, Requirement } from "./process-definition.ts";

/**
 * A file's document type as the system can read it (wave 7; docs/interaction-standard.md, EF-5),
 * shared by the service, which answers a new case's form, and the case page, which reads its
 * requirement's `accepts`: pure, so both say the same.
 *
 * - Applied by rule (`only_type`): the requirement takes one type; or exactly one type is still
 *   missing and exactly one file waits for a type, and its name names no other type.
 * - Proposed by its name (`file_name`): the file's name names exactly one of the types, by its name
 *   or slug, as a word.
 * - Otherwise nothing; a Check may propose one, or the person is asked.
 */
export interface AcceptedType {
  slug: string;
  name: string;
  /** Still short of what the requirement asks for. */
  missing: boolean;
}

/** A file in hand: its name, and its type once one is set (by rule, proposal, or the person). */
export interface FileInHand {
  name: string;
  type?: string | undefined;
}

export type ReadType = { slug: string; source: Extract<TypeSource, "only_type" | "file_name"> };

/** The words of a name, lower case: "Northwind_Quote-Q3.pdf" is northwind, quote, q3, pdf. */
const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Whether `name`'s words hold every word of `phrase`, in order and side by side. */
function names(name: string, phrase: string): boolean {
  const words = wordsOf(name);
  const wanted = wordsOf(phrase);
  if (!wanted.length) return false;
  return words.some((_, i) => wanted.every((w, j) => words[i + j] === w));
}

/** The one type a file's name names, by name or slug; none when it names none or several. */
export function typeByName(
  fileName: string,
  accepts: readonly Pick<AcceptedType, "slug" | "name">[],
): string | null {
  const named = accepts.filter((a) => names(fileName, a.name) || names(fileName, a.slug));
  return named.length === 1 ? (named[0]?.slug ?? null) : null;
}

/**
 * Whether a type set by rule (`only_type`) is a guess (EF-5): the one type still missing among
 * several the requirement takes, on a file whose name does not name it, as a memo dropped on a
 * purchase request is taken for its quote. A guess is shown as proposed ("Quote?"), never as known,
 * and the case page adds it only once the person says so (clarity critique, requester). A type the
 * requirement's only type sets, or that the file's own name confirms, is not a guess.
 */
export const guessedByRule = (
  fileName: string,
  slug: string,
  accepts: readonly Pick<AcceptedType, "slug" | "name">[],
): boolean => accepts.length > 1 && typeByName(fileName, accepts) !== slug;

/**
 * Each file's type as read, in order: its own when set, else by rule, else by its name, else null.
 * A file whose type is set is answered null here, since its type is the person's or was answered
 * before.
 */
export function typesForFiles(
  accepts: readonly AcceptedType[],
  files: readonly FileInHand[],
): (ReadType | null)[] {
  const only = accepts.length === 1 ? accepts[0]?.slug : undefined;
  const taken = new Set(files.flatMap((f) => (f.type ? [f.type] : [])));
  const stillMissing = accepts.filter((a) => a.missing && !taken.has(a.slug));
  const waiting = files.filter((f) => !f.type).length;
  const ruled = only ?? (stillMissing.length === 1 && waiting === 1 ? stillMissing[0]?.slug : null);
  return files.map((f) => {
    if (f.type) return null;
    const named = typeByName(f.name, accepts);
    // A name that names another type wins, as a proposal: a justification dropped first is never
    // filed as the quote it is not (review B1).
    if (ruled && (!named || named === ruled)) return { slug: ruled, source: "only_type" };
    return named ? { slug: named, source: "file_name" } : null;
  });
}

/**
 * The submission a new case asks of its starter that takes files: open at the start (no
 * dependency, no condition), asked of a Role, and asking for documents. Null when none is. The
 * service binds a start's files toward it, and the form says Submit and takes files when there is
 * one.
 */
export function intakeSubmission(definition: ProcessDefinition): Requirement | null {
  return (
    definition.requirements.find(
      (r) =>
        r.kind === "submission" &&
        !r.dependsOn?.length &&
        !r.appliesWhen &&
        r.assignment !== undefined &&
        "role" in r.assignment &&
        (r.requires?.documents?.length ?? 0) > 0,
    ) ?? null
  );
}
