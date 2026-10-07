import type { Check, ProcessDefinition } from "@ofrecord/schemas";
import { canonical, joinNames } from "./text.ts";

/** Where a Check is attached: a Form or a document type by slug, or a Requirement by id. */
type Attachment =
  | { kind: "form" | "documentType"; slug: string }
  | { kind: "requirement"; id: string };

/**
 * Every Check of a definition with where it is attached, Forms first, then document types, then
 * Requirements.
 */
export function checksOf(d: ProcessDefinition): { check: Check; on: Attachment }[] {
  return [
    ...(d.forms ?? []).flatMap((f) =>
      f.checks.map((check) => ({ check, on: { kind: "form" as const, slug: f.form } })),
    ),
    ...(d.documentTypes ?? []).flatMap((t) =>
      t.checks.map((check) => ({ check, on: { kind: "documentType" as const, slug: t.type } })),
    ),
    ...d.requirements.flatMap((r) =>
      (r.checks ?? []).map((check) => ({ check, on: { kind: "requirement" as const, id: r.id } })),
    ),
  ];
}

/**
 * What a migration does to the Checks, a sentence each: "This adds the check Vendor named.", "This
 * removes the checks A and B.", "This changes the check C." (docs/assisted-submission.md, The
 * Check). A Check moved to another attachment changes, since what it reads and when it runs do.
 */
export function checkNotes(before: ProcessDefinition, after: ProcessDefinition): string[] {
  const prior = new Map(checksOf(before).map((c) => [c.check.id, c] as const));
  const next = new Map(checksOf(after).map((c) => [c.check.id, c] as const));
  const changed = (c: { check: Check; on: Attachment }) => {
    const p = prior.get(c.check.id);
    return p !== undefined && canonical(p) !== canonical(c);
  };
  return (
    [
      ["adds", [...next.values()].filter((c) => !prior.has(c.check.id))],
      ["removes", [...prior.values()].filter((c) => !next.has(c.check.id))],
      ["changes", [...next.values()].filter(changed)],
    ] as const
  )
    .filter(([, list]) => list.length > 0)
    .map(
      ([verb, list]) =>
        `This ${verb} the ${list.length === 1 ? "check" : "checks"} ${joinNames(list.map((c) => c.check.name))}.`,
    );
}
