import type { CiteTarget } from "@ofrecord/schemas";
import type { Resolution } from "./pages.ts";

/**
 * Reference resolution and the quote check (ADR 0016, section 2), pure: the one rule every place a
 * reference is checked runs, a page's Freeze today, a reason's or an answer's citations next. The
 * service reads a target under the caller's own session and hands it here as `Target`, or nothing
 * when the caller cannot read it or it is gone; hashing is passed in, so this module does no I/O.
 */

/** A cited thing as the caller read it: its name and version, and the text a span counts in. */
export interface Target {
  label: string;
  /** Null for a target that is not versioned, as a Decision or a Requirement. */
  version: number | null;
  /** Null for a target with no text to quote. */
  text: string | null;
}

/** Whether a target is the one cited: found, and at the version the citation pins. */
export const resolvesAt = (target: Target | undefined, version: number | null): boolean =>
  target !== undefined && (target.version === null || target.version === version);

/**
 * The cited span's text, or null when the citation names no span or the span is not within the
 * target's text. Offsets count UTF-16 code units, as the editor and the picker count them.
 */
export function spanOf(
  target: Pick<Target, "text">,
  cite: Pick<CiteTarget, "target_start" | "target_end">,
): string | null {
  const { target_start: start, target_end: end } = cite;
  if (start === null || end === null || target.text === null) return null;
  if (start < 0 || end <= start || end > target.text.length) return null;
  return target.text.slice(start, end);
}

/** How one citation stands against what its target reads now; `hash` is SHA-256 in hex. */
export function resolutionOf(
  cite: Pick<CiteTarget, "target_version" | "target_start" | "target_end">,
  target: Target | undefined,
  hash: (text: string) => string,
): Resolution {
  if (!target || !resolvesAt(target, cite.target_version)) return { resolves: false, label: null };
  const span = spanOf(target, cite);
  return { resolves: true, label: target.label, spanHash: span === null ? null : hash(span) };
}

/** Whether a quote equals the span it cites, compared by hash as the record keeps it. */
export const quoteHolds = (quoteHash: string | null, resolution: Resolution): boolean =>
  resolution.resolves && quoteHash !== null && quoteHash === resolution.spanHash;
