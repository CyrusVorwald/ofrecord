import type { Check, CheckInput, ProcessDefinition as Definition } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { patched, swapped, uniqueId } from "./process-draft";

/**
 * Where a definition holds Checks (docs/assisted-submission.md, The Check): a requirement by id, or
 * a form or a document type by slug, each under its own list.
 */
export interface Place {
  section: "requirements" | "forms" | "documentTypes";
  id: string;
}

/** The key a Checks entry names its form or document type by. */
const entryKey = { forms: "form", documentTypes: "type" } as const;
type Entry = { checks: Check[] } & Record<string, unknown>;
const entriesOf = (def: Definition, section: keyof typeof entryKey) =>
  (def[section] ?? []) as Entry[];

/** The Checks the definition holds at `place`, none when it holds none. */
export function checksAt(def: Definition, { section, id }: Place): Check[] {
  if (section === "requirements") return def.requirements.find((r) => r.id === id)?.checks ?? [];
  return entriesOf(def, section).find((e) => e[entryKey[section]] === id)?.checks ?? [];
}

/**
 * The definition with the Checks at `place` set by `edit`; an emptied list is deleted, as is an
 * emptied form or document type entry, and the list of entries with the last.
 */
function withChecks(def: Definition, place: Place, edit: (checks: Check[]) => Check[]): Definition {
  const checks = edit(checksAt(def, place));
  const { section, id } = place;
  if (section === "requirements")
    return {
      ...def,
      requirements: def.requirements.map((r) => {
        if (r.id !== id) return r;
        const { checks: _old, ...rest } = r;
        return checks.length ? { ...rest, checks } : rest;
      }),
    };
  const key = entryKey[section];
  const entries = entriesOf(def, section);
  const kept = entries.some((e) => e[key] === id) ? entries : [...entries, { [key]: id, checks }];
  const next = kept.flatMap((e) => (e[key] !== id ? [e] : checks.length ? [{ ...e, checks }] : []));
  const { [section]: _old, ...rest } = def;
  return next.length ? { ...rest, [section]: next } : rest;
}

/** Every Check of the definition, wherever it is held. */
export const everyCheck = (def: Definition): Check[] => [
  ...def.requirements.flatMap((r) => r.checks ?? []),
  ...(def.forms ?? []).flatMap((f) => f.checks),
  ...(def.documentTypes ?? []).flatMap((t) => t.checks),
];

/**
 * An id for a new Check, "check" numbered until no Check of the definition, or of `base`, the
 * version it is edited from, has it, since runs and figures are kept by a Check's id.
 */
export const mintCheckId = (def: Definition, base?: Definition): string =>
  uniqueId(
    "check",
    [def, base ?? def].flatMap(everyCheck).map((c) => c.id),
  );

/** Adds an empty Check that advises, with the id `id`, last at `place`, for its card to fill. */
export const addCheck = (def: Definition, place: Place, id: string): Definition =>
  withChecks(def, place, (checks) => [
    ...checks,
    { id, name: "", question: "", answer: { type: "yes_no" }, reads: [], setting: "advise" },
  ]);

/** A Check's fields an edit sets as given; an optional one it empties is deleted. */
const checkKeys = new Set(["id", "name", "question", "answer", "reads", "setting"]);

export const updateCheck = (
  def: Definition,
  place: Place,
  id: string,
  patch: Partial<Check>,
): Definition =>
  withChecks(def, place, (checks) =>
    checks.map((c) => (c.id === id ? patched(c, patch, checkKeys) : c)),
  );

export const removeCheck = (def: Definition, place: Place, id: string): Definition =>
  withChecks(def, place, (checks) => checks.filter((c) => c.id !== id));

/** Swaps a Check with the one before (-1) or after (1) it; `def` itself when there is none. */
export function moveCheck(def: Definition, place: Place, id: string, delta: -1 | 1): Definition {
  const checks = checksAt(def, place);
  const moved = swapped(checks, id, delta);
  return moved === checks ? def : withChecks(def, place, () => moved);
}

/** A Check's input as one string a chip list holds, its keys in order, whatever they hold. */
export const inputKey = (input: CheckInput): string =>
  JSON.stringify(Object.entries(input).sort(([a], [b]) => byCodeUnit(a, b)));

/** The input `inputKey` wrote. */
export const inputOf = (key: string) => Object.fromEntries(JSON.parse(key)) as CheckInput;
