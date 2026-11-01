import type { staleReasons } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { isSatisfying, type NormalizedRequirement } from "../definition.ts";
import type { Actor, CaseState, EvidenceItem, Names } from "../state.ts";
import { capitalize, count, documentAsk, formResponse, lower, typeName } from "../text.ts";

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
export function supersedes(
  later: Omit<EvidenceItem, "id" | "sequence" | "at">,
  earlier: EvidenceItem,
): boolean {
  if (later.kind !== earlier.kind) return false;
  if ((later.requirementId ?? null) !== (earlier.requirementId ?? null)) return false;
  if ((later.role ?? null) !== (earlier.role ?? null)) return false;
  if (later.kind === "document")
    return later.documentId !== undefined && later.documentId === earlier.documentId;
  return later.formId !== undefined && later.formId === earlier.formId;
}

export interface RequirementEvidence {
  needs: string[];
  missing: string[];
  /** The document types it asks for, each once, those still short first. */
  accepts: {
    slug: string;
    name: string;
    missing: boolean;
    /** A Return still in force asks for a new file of it, which is not here yet (A). */
    returned: boolean;
    /** The Document a file of the type becomes a new Version of, by `documentTarget`. */
    replaces: { id: string; name: string; sentence: string } | null;
  }[];
  /** What is missing as it follows a verb: "the quote", "2 more quote documents". */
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

/** "Vendor questionnaire response": what `requires.forms` asks for, by the Form's name. */
export const formResponseLabel = (names: Pick<Names, "forms">, slug: string): string =>
  formResponse(names.forms[slug] ?? slug);

/** A label at the start of a sentence: a Document's own name as is, else "The quote". */
export const the = (label: { text: string; named: boolean }): string =>
  label.named ? label.text : `The ${label.text}`;

type DocumentEntry = NonNullable<
  NonNullable<NormalizedRequirement["requires"]>["documents"]
>[number];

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

/** A document ask of the Return in force: its entry's type and role, and the Return's sequence a new file follows. */
interface ReturnedDocument {
  type: string;
  role: string | undefined;
  after: number;
  /** The files toward the Requirement by the Return, by `fileIdentity`, none of which answers it. */
  before: Set<string>;
}

/**
 * Which file an item binds: its bytes' SHA-256, so the same bytes uploaded again are the same file,
 * else its Version.
 */
export const fileIdentity = (e: EvidenceItem): string =>
  e.fileSha256 ?? e.documentVersionId ?? e.id;

/**
 * Whether the Requirement that returned it is satisfied again since the Return: as many people as
 * its rule needs chose an Outcome that satisfies after the Return (`any` one, `atLeast` n, `all`
 * everyone eligible).
 */
function satisfiedSince(state: CaseState, requirementId: string, sequence: number): boolean {
  const added = state.changes.findLast(
    (c) => c.kind === "added" && c.requirementId === requirementId,
  );
  const spec =
    state.definition.requirements.find((r) => r.id === requirementId) ??
    (added?.kind === "added" ? added.spec : undefined);
  const rule = spec?.satisfiedBy ?? { any: true as const };
  const needed =
    "any" in rule
      ? 1
      : "atLeast" in rule
        ? rule.atLeast
        : Math.max(1, state.eligibility[requirementId]?.length ?? 1);
  const deciders = new Set(
    state.decisions
      .filter(
        (d) => d.requirementId === requirementId && d.sequence > sequence && isSatisfying(d.effect),
      )
      .map((d) => d.deciderId),
  );
  return deciders.size >= needed;
}

/**
 * The document asks of the Return still in force on a Requirement it reopened (docs/assisted-
 * submission.md, Return asks): the last Return that reopened it, until the Requirement that returned
 * it is satisfied again by its rule, each ask about a document entry the Requirement asks for, by
 * type and role, with the files already toward it at the Return.
 */
function returnedDocuments(
  requirement: NormalizedRequirement,
  state: CaseState,
): ReturnedDocument[] {
  const change = state.changes.findLast(
    (c) => c.kind === "returned" && c.requirementId === requirement.id,
  );
  if (change?.kind !== "returned") return [];
  const ret = state.decisions.find((d) => d.id === change.decisionId);
  if (!ret?.asks?.length) return [];
  if (satisfiedSince(state, change.byRequirementId, ret.sequence)) return [];
  const entries = requirement.requires?.documents ?? [];
  const before = new Set(
    state.evidence
      .filter((e) => e.requirementId === requirement.id && e.sequence < ret.sequence)
      .map(fileIdentity),
  );
  return ret.asks.flatMap((about) =>
    "document" in about && entries.some((e) => e.type === about.document && e.role === about.role)
      ? [{ type: about.document, role: about.role, after: ret.sequence, before }]
      : [],
  );
}

/** What a requirement's documents ask, what of them is missing, and the types it takes. */
function documentsAsked(
  requirement: NormalizedRequirement,
  current: CaseState["evidence"],
  state: CaseState,
) {
  const needs: string[] = [];
  const missing: string[] = [];
  const short: string[] = [];
  const types = new Map<string, boolean>();
  const asked = returnedDocuments(requirement, state);
  const returned = new Set<string>();
  for (const entry of requirement.requires?.documents ?? []) {
    const { label, asks } = documentAsk(entry, state.names.documentTypes);
    // An entry of none takes its type without asking for it (wave 7).
    if ((entry.min ?? 1) > 0) needs.push(asks);
    const gap = documentGap(entry, current, asked, { label, asks });
    types.set(entry.type, (types.get(entry.type) ?? false) || gap !== null);
    if (gap?.returned) returned.add(entry.type);
    if (gap) {
      short.push(gap.what);
      missing.push(gap.sentence);
    }
  }
  return { needs, missing, short, types, returned };
}

/**
 * What a document entry still lacks: fewer current items than it asks for, or, under a Return that
 * asks for it again, no current file added after that Return that was not already toward the
 * Requirement then, since the one sent back cannot answer its own ask. Null when nothing is lacking.
 */
function documentGap(
  entry: DocumentEntry,
  current: EvidenceItem[],
  asked: ReturnedDocument[],
  words: { label: string; asks: string },
): { what: string; sentence: string; returned: boolean } | null {
  const { label, asks } = words;
  const lacking = lackingFor(entry, current);
  if (lacking > 0) {
    const what = asks === label ? `the ${label}` : count(lacking, `more ${label} document`);
    return {
      what,
      sentence: documentMissing(what, lacking),
      returned: false,
    };
  }
  const ask = asked.find((a) => a.type === entry.type && a.role === entry.role);
  // A file answers only when it was not toward the Requirement at the Return: not the one sent
  // back, not an earlier Version bound again, and not the same bytes uploaded again.
  if (!ask) return null;
  const answers = (e: EvidenceItem) => e.sequence > ask.after && !ask.before.has(fileIdentity(e));
  if (matching(entry, current).some(answers)) return null;
  return {
    what: `a new ${label}`,
    sentence: returnedMissing(label),
    returned: true,
  };
}

/** "The quote is missing.", or "2 more quote documents are missing." */
export const documentMissing = (what: string, lacking: number): string =>
  `${capitalize(what)} ${lacking === 1 ? "is" : "are"} missing.`;

/** "A new performance report is missing, since the last one was sent back." */
export const returnedMissing = (label: string): string =>
  `A new ${label} is missing, since the last one was sent back.`;

export function requirementEvidence(
  requirement: NormalizedRequirement,
  analysis: EvidenceAnalysis,
  state: CaseState,
): RequirementEvidence {
  const toward = state.evidence.filter((e) => e.requirementId === requirement.id);
  const current = toward.filter((e) => !analysis.superseded.has(e.id));
  const { needs, missing, short, types, returned } = documentsAsked(requirement, current, state);
  // A Form it names needs a current response of that Form toward it (docs/process-definition.md, Requirements).
  for (const slug of requirement.requires?.forms ?? []) {
    const label = formResponseLabel(state.names, slug);
    needs.push(label);
    if (!current.some((e) => e.kind === "form_response" && e.formSlug === slug)) {
      short.push(`the ${label}`);
      missing.push(`The ${label} is missing.`);
    }
  }
  const minimum = requirement.requires?.evidence?.min;
  // One that counts evidence and names no type takes any its Process definition asks for (docs/documents.md).
  for (const slug of untypedTypes(requirement, state))
    types.set(slug, current.length < (minimum ?? 0));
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
        returned: returned.has(slug),
        replaces: replaces
          ? {
              id: replaces.documentId,
              name: replaces.name,
              sentence: replacesSentence(typeName(state.names.documentTypes, slug), replaces.name),
            }
          : null,
      };
    })
    .sort((a, b) => Number(b.missing) - Number(a.missing));
  return { needs, missing, accepts, short, stale, superseded, complete: missing.length === 0 };
}

/**
 * The types a Requirement that counts evidence and names none takes, as a Condition's does: each
 * its Process definition asks for anywhere, by name; none for one that names a type.
 */
/**
 * Whether a Requirement takes a file of any type its Process definition asks for, naming none: one
 * that counts evidence, and a Condition's owner's ("legal-condition-1-provide"), which is asked for
 * what the decider wrote, so its page always takes the file that asks for, required or not
 * (clarity critique, requester: the condition's page had no upload).
 */
export const takesAnyType = (r: Pick<NormalizedRequirement, "id" | "requires">): boolean =>
  !r.requires?.documents?.length &&
  (r.requires?.evidence !== undefined || /-condition-[1-9]\d*-provide$/.test(r.id));

function untypedTypes(requirement: NormalizedRequirement, state: CaseState): string[] {
  if (!takesAnyType(requirement)) return [];
  const key = (slug: string) => typeName(state.names.documentTypes, slug).toLowerCase();
  const types = state.definition.requirements.flatMap((r) => r.requires?.documents ?? []);
  return [...new Set(types.map((d) => d.type))].sort((a, b) => byCodeUnit(key(a), key(b)));
}

export interface DocumentTarget {
  role?: string;
  replaces?: { documentId: string; name: string };
}

/**
 * Where a file of a document type goes toward a Requirement (docs/documents.md, Versions on
 * Cases): a new Document in the first entry of its type still short, in that entry's role; when
 * none is, a new Version of the most recent Document not archived bound in the first entry's role,
 * in the earlier binding's own role so the new one supersedes it. An External Participant's file
 * versions only a Document they added toward it, so a Member's is never theirs to replace (2). One
 * that counts evidence and names no type, as a Condition's does, takes a new Document of any type its
 * Process definition asks for. Null when the Requirement does not take the type.
 */
export function documentTarget(
  requirement: NormalizedRequirement,
  analysis: EvidenceAnalysis,
  state: CaseState,
  type: string,
  by?: Pick<Actor, "id" | "kind">,
): DocumentTarget | null {
  const entries = requirement.requires?.documents?.filter((e) => e.type === type) ?? [];
  const [first] = entries;
  if (!first) return untypedTypes(requirement, state).includes(type) ? {} : null;
  const current = state.evidence.filter(
    (e) => e.requirementId === requirement.id && !analysis.superseded.has(e.id),
  );
  const short = entries.find((e) => lackingFor(e, current) > 0);
  const existing = short
    ? undefined
    : matching(first, current)
        .reverse()
        .find((e) => e.documentId && !e.documentArchived && versionable(by, e.addedBy));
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

/** "Any quote added becomes a new version of Desk quote.": what a file of a type replaces. */
export const replacesSentence = (type: string, document: string): string =>
  `Any ${type} added becomes a new version of ${document}.`;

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
  return staleWords(the(evidenceLabel(item, names)), reason, requirementName);
}

/** `staleSentence`'s words for an item already named: "Shared quote changed after it was added to Quote." */
export function staleWords(label: string, reason: StaleReason, requirementName?: string): string {
  const added = requirementName ? `added to ${requirementName}` : "added";
  const where = reason === "source_changed" ? " at its source" : "";
  return `${label} changed${where} after it was ${added}.`;
}

/** Whether `actor` may version a Document `addedBy` added: anyone but a participant, who versions their own (2). */
const versionable = (actor: Pick<Actor, "id" | "kind"> | undefined, addedBy: string | undefined) =>
  actor?.kind !== "external_participant" || addedBy === actor.id;

/**
 * Whether a decision by `actor` on `requirementId` cites the item: every current item for anyone but
 * an External Participant, who cites the items toward it, which their page shows (2).
 */
export const citableBy =
  (actor: Pick<Actor, "id" | "kind">, requirementId: string) =>
  (e: EvidenceItem): boolean =>
    actor.kind !== "external_participant" || e.requirementId === requirementId;
