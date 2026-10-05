import type { staleReasons } from "@ofrecord/schemas";
import type { NormalizedRequirement } from "../definition.ts";
import type { CaseState, EvidenceItem, Names } from "../state.ts";
import { capitalize, count, lower } from "../text.ts";

/** Evidence supersession, staleness, and document requirement matching (docs/documents.md). */
export interface EvidenceAnalysis {
  /** Superseded item id to the item that superseded it. */
  superseded: Map<string, EvidenceItem>;
  /**
   * Stale item id to why (docs/documents.md, Versions on Cases): the Document has a newer current
   * Version, or the item changed at its source after the bound Version was fetched.
   */
  stale: Map<string, StaleReason>;
  byId: Map<string, EvidenceItem>;
}

export type StaleReason = (typeof staleReasons)[number];

/** Expects the state in sequence order, which `ordered()` guarantees before analysis. */
export function analyzeEvidence(state: CaseState): EvidenceAnalysis {
  const superseded = new Map<string, EvidenceItem>();
  const stale = new Map<string, StaleReason>();
  const byId = new Map<string, EvidenceItem>();
  const items = state.evidence;
  for (const item of items) byId.set(item.id, item);
  for (let i = 0; i < items.length; i++) {
    const earlier = items[i] as EvidenceItem;
    if (
      earlier.documentCurrentVersionId &&
      earlier.documentVersionId !== earlier.documentCurrentVersionId
    ) {
      stale.set(earlier.id, "newer_version");
    } else if (earlier.sourceChanged) {
      stale.set(earlier.id, "source_changed");
    }
    for (let j = i + 1; j < items.length; j++) {
      const later = items[j] as EvidenceItem;
      if (supersedes(later, earlier)) {
        superseded.set(earlier.id, later);
        break;
      }
    }
  }
  return { superseded, stale, byId };
}

/** A newer item for the same Document or Form toward the same Requirement and role supersedes the earlier one. */
export function supersedes(later: EvidenceItem, earlier: EvidenceItem): boolean {
  if (later.kind !== earlier.kind) return false;
  if ((later.requirementId ?? null) !== (earlier.requirementId ?? null)) return false;
  if ((later.role ?? null) !== (earlier.role ?? null)) return false;
  if (later.kind === "document")
    return later.documentId === earlier.documentId && later.id !== earlier.id;
  return later.formId === earlier.formId && later.id !== earlier.id;
}

export interface RequirementEvidence {
  needs: string[];
  missing: string[];
  /** The document types it asks for, each once, those still short first. */
  accepts: {
    slug: string;
    name: string;
    missing: boolean;
    /** The Document a file of the type becomes a new Version of, by `documentTarget`. */
    replaces: { id: string; name: string; sentence: string } | null;
  }[];
  /** What is missing as it follows a verb: "the quote", "2 more quotes". */
  short: string[];
  stale: string[];
  superseded: string[];
  /** Whether every document and evidence minimum is met by unsuperseded items. */
  complete: boolean;
}

/** The item's label: the Document's name as authored (`named`), else its type in lower case. */
export function evidenceLabel(item: EvidenceItem, names: Names): { text: string; named: boolean } {
  if (item.kind === "document") {
    const name = item.documentId ? names.documents[item.documentId] : undefined;
    if (name) return { text: name, named: true };
    const type = item.documentTypeSlug ? names.documentTypes[item.documentTypeSlug] : undefined;
    return { text: type ? lower(type) : "document", named: false };
  }
  return { text: "form response", named: false };
}

/** A label at the start of a sentence: a Document's own name as is, else "The quote". */
export const the = (label: { text: string; named: boolean }): string =>
  label.named ? label.text : `The ${label.text}`;

type DocumentEntry = NonNullable<
  NonNullable<NormalizedRequirement["requires"]>["documents"]
>[number];

/** The items toward a Requirement no later item superseded. */
const currentToward = (id: string, analysis: EvidenceAnalysis, state: CaseState) =>
  state.evidence.filter((e) => e.requirementId === id && !analysis.superseded.has(e.id));

/** The items an entry counts: of its type, and in its role when it names one. */
const matching = (entry: DocumentEntry, items: EvidenceItem[]) =>
  items.filter(
    (e) =>
      e.kind === "document" &&
      e.documentTypeSlug === entry.type &&
      (entry.role === undefined || e.role === entry.role),
  );

const lackingFor = (entry: DocumentEntry, items: EvidenceItem[]) =>
  (entry.min ?? 1) - matching(entry, items).length;

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function requirementEvidence(
  requirement: NormalizedRequirement,
  analysis: EvidenceAnalysis,
  state: CaseState,
): RequirementEvidence {
  const toward = state.evidence.filter((e) => e.requirementId === requirement.id);
  const current = currentToward(requirement.id, analysis, state);
  const needs: string[] = [];
  const missing: string[] = [];
  const short: string[] = [];
  const types = new Map<string, boolean>();
  const typeName = (slug: string) => lower(state.names.documentTypes[slug] ?? slug);
  for (const entry of requirement.requires?.documents ?? []) {
    const min = entry.min ?? 1;
    const label = entry.role ?? typeName(entry.type);
    needs.push(min === 1 ? label : count(min, label));
    const lacking = lackingFor(entry, current);
    types.set(entry.type, (types.get(entry.type) ?? false) || lacking > 0);
    if (lacking > 0) {
      const what = min === 1 ? `the ${label}` : count(lacking, `more ${label}`);
      short.push(what);
      missing.push(`${capitalize(what)} ${lacking === 1 ? "is" : "are"} missing.`);
    }
  }
  const minimum = requirement.requires?.evidence?.min;
  if (minimum) {
    needs.push(`at least ${count(minimum, "piece of evidence", "pieces of evidence")}`);
    if (current.length < minimum) {
      const lacking = minimum - current.length;
      const what = count(lacking, "more piece of evidence", "more pieces of evidence");
      short.push(what);
      missing.push(`${what} ${lacking === 1 ? "is" : "are"} missing.`);
    }
  }
  const stale = current.flatMap((e) => {
    const reason = analysis.stale.get(e.id);
    return reason ? [staleSentence(e, reason, state.names, requirement.name)] : [];
  });
  const superseded = toward
    .filter((e) => analysis.superseded.has(e.id))
    .map((e) => supersededSentence(e, state.names));
  const accepts = [...types]
    .map(([slug, missing]) => {
      const replaces = documentTarget(requirement, analysis, state, slug)?.replaces;
      return {
        slug,
        name: state.names.documentTypes[slug] ?? slug,
        missing,
        replaces: replaces
          ? {
              id: replaces.documentId,
              name: replaces.name,
              sentence: `Any ${typeName(slug)} added becomes a new version of ${replaces.name}.`,
            }
          : null,
      };
    })
    .sort((a, b) => Number(b.missing) - Number(a.missing));
  return { needs, missing, accepts, short, stale, superseded, complete: missing.length === 0 };
}

/**
 * Where a file of a document type goes toward a Requirement (docs/documents.md, Versions on
 * Cases): a new Document in the first entry of its type still short, in that entry's role; when
 * none is, a new Version of the most recent Document not archived bound in the first entry's role,
 * in the earlier binding's own role so the new one supersedes it. Null when the Requirement does
 * not ask for the type.
 */
export interface DocumentTarget {
  role?: string;
  replaces?: { documentId: string; name: string };
}

export function documentTarget(
  requirement: NormalizedRequirement,
  analysis: EvidenceAnalysis,
  state: CaseState,
  type: string,
): DocumentTarget | null {
  const entries = requirement.requires?.documents?.filter((e) => e.type === type) ?? [];
  const [first] = entries;
  if (!first) return null;
  const current = currentToward(requirement.id, analysis, state);
  const short = entries.find((e) => lackingFor(e, current) > 0);
  const existing = short
    ? undefined
    : matching(first, current)
        .reverse()
        .find((e) => e.documentId && !e.documentArchived);
  if (!existing?.documentId) {
    const entry = short ?? first;
    return entry.role ? { role: entry.role } : {};
  }
  const label = evidenceLabel(existing, state.names);
  return {
    ...(existing.role ? { role: existing.role } : {}),
    replaces: {
      documentId: existing.documentId,
      name: label.named ? label.text : `the ${label.text}`,
    },
  };
}

/** "The quote was replaced by a newer version.": an item a later one superseded. */
export const supersededSentence = (item: EvidenceItem, names: Names): string =>
  `${the(evidenceLabel(item, names))} was replaced by a newer version.`;

/**
 * Why a bound Version is stale, as a person reads it (docs/documents.md, Versions on Cases): "The
 * quote changed after it was added to Budget review.", or "... changed at its source ...";
 * without the Requirement's name for Evidence bound toward none.
 */
export function staleSentence(
  item: EvidenceItem,
  reason: StaleReason,
  names: Names,
  requirementName?: string,
): string {
  const label = the(evidenceLabel(item, names));
  const added = requirementName ? `added to ${requirementName}` : "added";
  return reason === "source_changed"
    ? `${label} changed at its source after it was ${added}.`
    : `${label} changed after it was ${added}.`;
}
