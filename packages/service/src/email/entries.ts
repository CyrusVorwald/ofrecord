import type { Requirement } from "@ofrecord/schemas";

/** One entry of what a Requirement asks for by document type: `{ type, role?, min? }`. */
export type DocumentEntry = NonNullable<NonNullable<Requirement["requires"]>["documents"]>[number];

/**
 * The entries still short of their minimum, counted over the current Evidence bound toward the
 * Requirement as the engine counts it: an item counts toward an entry of its type, and toward an
 * entry that names a role only when it was bound in that role. The emailed page lists the types
 * still missing from it, and attaching a file from that page fills the first of them.
 */
export function shortEntries<E extends DocumentEntry>(
  entries: readonly E[],
  bound: readonly { type: string | null; role: string | null }[],
): E[] {
  return entries.filter(
    (entry) =>
      bound.filter(
        (b) => b.type === entry.type && (entry.role === undefined || b.role === entry.role),
      ).length < (entry.min ?? 1),
  );
}
