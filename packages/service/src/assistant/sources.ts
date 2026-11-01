import { caseLabel, formatOffset } from "@ofrecord/engine";
import type { CompletionSource } from "@ofrecord/ports";
import type { Channel, ReferenceTargetKind } from "@ofrecord/schemas";
import { commentPlainText } from "@ofrecord/schemas/comment-markdown";
import { type ContextSource, contextSourceWords } from "@ofrecord/schemas/context";
import { sha256Hex } from "../hash.ts";
import { commentLabel, evidenceLabel, historyLabel, versioned } from "../pages/targets.ts";

/**
 * What the assistant may cite (ADR 0013, section 8): each row a turn read through the registry, as
 * the model sees it (an id, a title, and its text) and as the record names it (its kind, id,
 * version, and the hash of the text read). A citation is checked against this, never against the
 * answer's text, and nothing the assistant wrote is ever one.
 */
type CitedKind =
  | "case"
  | "requirement"
  | "decision"
  | "evidence"
  | "history"
  | "comment"
  | "context"
  | "segment"
  | "policy"
  | "page";

/** Each kind as every reference names it (slice A's target kinds, `@ofrecord/schemas` page-text). */
const targetKinds: Record<CitedKind, ReferenceTargetKind> = {
  case: "case",
  requirement: "case_requirement",
  decision: "decision",
  evidence: "evidence",
  history: "case_history",
  comment: "comment",
  context: "context_item",
  segment: "transcript_segment",
  policy: "policy_version",
  page: "page_block",
};

export interface Source {
  /** The id the model cites: `<kind>:<id>`, with `@<version>` where the row has versions. */
  key: string;
  kind: CitedKind;
  id: string;
  version: number | null;
  label: string;
  text: string;
  caseId: string | null;
  projectId: string | null;
  /** Who wrote it, when it was written outside the Organization. */
  outsideAuthor: string | null;
  /** The block of a frozen page it is, which a reference to it names. */
  blockId?: string | null;
  /**
   * The text as the record keeps it, where the model reads it rewritten (a comment's mentions as
   * names): the citation's hash is of this, so its standing reads the same text later.
   */
  stored?: string;
}

/**
 * Channels whose text was written outside the Organization (ADR 0013, section 8): the one list the
 * assistant's reads and OfRecord's own search both test (quality F-10).
 */
export const outsideChannels = ["email", "fac"] as const satisfies readonly Channel[];
const isOutsideChannel = (channel: string | null | undefined) =>
  (outsideChannels as readonly (string | null | undefined)[]).includes(channel);

/**
 * Who wrote a row, as the reader may read its Actor: a name, and whether they are outside. An
 * author the reader cannot see is not known to be a Member, so is outside (quality F-11).
 */
export const authorOf = (a: { display_name: string; kind: string } | undefined) => ({
  name: a?.display_name ?? "someone",
  outside: a === undefined || a.kind === "external_participant",
});

/** The most characters of one source's text a turn hands the model. */
const SOURCE_TEXT_LIMIT = 12_000;

const cut = (text: string) =>
  text.length > SOURCE_TEXT_LIMIT
    ? `${text.slice(0, SOURCE_TEXT_LIMIT - 30)}\n[The rest was not read.]`
    : text;

function source(
  kind: CitedKind,
  row: Omit<Source, "key" | "kind" | "text"> & { text: string },
): Source {
  const block = row.blockId ? `#${row.blockId}` : "";
  const key = `${kind}:${row.id}${row.version === null ? "" : `@${row.version}`}${block}`;
  return {
    ...row,
    key,
    kind,
    text: cut(row.text),
    ...(row.stored === undefined ? {} : { stored: cut(row.stored) }),
  };
}

/** As the model reads it: outside text titled as such, with its author. */
export const forModel = (s: Source): CompletionSource => ({
  id: s.key,
  title: s.label,
  text: s.text,
  ...(s.outsideAuthor ? { outside: { author: s.outsideAuthor } } : {}),
});

/**
 * As the record names it on the answer: a reference's target, cited whole, unversioned but for a
 * Policy version (each other kind the turn reads is a row that is replaced, not versioned in place),
 * with the hash of the text read.
 * A Requirement is named by its Case and its id in the definition until the answer is stored, when
 * its row's id replaces it (`requirementRows`, operations.ts).
 */
export const asCited = (s: Source) => ({
  target_kind: targetKinds[s.kind],
  target_id: s.id,
  // A Policy version and a frozen page are cited at their number, as every reference to one is (slice A).
  target_version: s.kind === "policy" || s.kind === "page" ? s.version : null,
  target_block_id: s.blockId ?? null,
  hash: sha256Hex(s.stored ?? s.text),
  label: s.label,
  case_id: s.caseId,
  project_id: s.projectId,
  outside_author: s.outsideAuthor,
});

export type Json = Record<string, unknown>;
/** A registry answer's list, or none; its text, or empty: answers are read loosely, as a model's. */
export const list = (value: unknown): Json[] => (Array.isArray(value) ? (value as Json[]) : []);
export const str = (value: unknown): string => (typeof value === "string" ? value : "");

export interface CaseRef {
  caseId: string;
  projectId: string;
  number: number;
  title: string;
}

/** One line per requirement: its name, status, what remains, when it is due, and its outcomes. */
function requirementText(r: Json): string {
  const evidence = (r.evidence ?? {}) as Json;
  const missing = list(evidence.accepts)
    .filter((a) => a.missing === true)
    .map((a) => str(a.name));
  const remaining = str((r.remaining as Json | undefined)?.sentence);
  return [
    `${str(r.name)}: ${str(r.status).replaceAll("_", " ")}.`,
    str(r.whyRequired),
    remaining,
    str(r.dueSentence),
    missing.length ? `Missing: ${missing.join(", ")}.` : "",
    `Outcomes: ${list(r.outcomes)
      .map((o) => str(o.name))
      .join(", ")}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Each Policy version the Case's Decisions cite, once, at its number (ADR 0016, section 2). */
function policySources(
  decisions: Json[],
  at: { caseId: string; projectId: string; outsideAuthor: null },
): Source[] {
  const seen = new Map<string, Json>();
  for (const v of decisions.flatMap((d) => list(d.policy_versions)))
    seen.set(str(v.policy_version_id), v);
  return [...seen.values()].map((v) =>
    source("policy", {
      ...at,
      caseId: null,
      id: str(v.policy_version_id),
      version: Number(v.version_number),
      label: versioned(str(v.policy_name), Number(v.version_number)),
      text: str(v.text),
    }),
  );
}

/** The Case as `get-case` answered it: the Case itself, its Requirements, Decisions, and Evidence. */
export function caseSources(detail: Json): { ref: CaseRef; version: number; sources: Source[] } {
  const row = (detail.case ?? {}) as Json;
  const evaluation = (detail.evaluation ?? {}) as Json;
  const ref: CaseRef = {
    caseId: str(row.id),
    projectId: str(row.project_id),
    number: Number(row.number),
    title: str(detail.title),
  };
  const at = { caseId: ref.caseId, projectId: ref.projectId, outsideAuthor: null };
  const version = Number(row.version);
  const facts = list(detail.facts).map((f) => `${str(f.label)}: ${str(f.text)}`);
  const stages = list(evaluation.stages).map((s) => str(s.explanation));
  const caseText = [
    `Under ${str(detail.process_name)} version ${String(detail.process_version_number)}.`,
    row.final_state ? `It ended: ${str(row.final_state)}.` : "It is active.",
    str(evaluation.headline),
    ...list(evaluation.blockers).map(String),
    ...stages,
    ...facts,
  ]
    .filter(Boolean)
    .join("\n");
  const sources = [
    source("case", {
      ...at,
      id: ref.caseId,
      version,
      label: `${caseLabel(ref.number)}, ${ref.title}`,
      text: caseText,
    }),
    ...list(evaluation.requirements).map((r) =>
      source("requirement", {
        ...at,
        id: `${ref.caseId}/${str(r.id)}`,
        version,
        label: `${str(r.name)}, ${caseLabel(ref.number)}`,
        text: requirementText(r),
      }),
    ),
    ...policySources(list(detail.decisions), at),
    ...list(detail.decisions).map((d) =>
      source("decision", {
        ...at,
        id: str(d.id),
        version: null,
        label: `Decision on ${str(d.requirement_name_snapshot)}`,
        text: [str(d.sentence), d.rationale ? `Reason: ${str(d.rationale)}` : ""]
          .filter(Boolean)
          .join(" "),
        outsideAuthor: isOutsideChannel(str(d.channel)) ? str(d.actor_display_name_snapshot) : null,
      }),
    ),
  ];
  return { ref, version, sources };
}

/** Who wrote a document's text, as a source names its outside author (ADR 0013, section 8). */
export const DOCUMENT_AUTHOR = "the document's author";

/** Whether an Evidence item's text can be opened: a document's Version with text extracted. */
export const opensText = (e: Json): boolean =>
  e.kind === "document" && e.has_text === true && typeof e.document_version_id === "string";

/**
 * What an Evidence item says before its text is opened: its file, and that its text is not read.
 * How to open it is said to the model in the read's summary (`openable`), never in a source, whose
 * text a reader may be shown: no tool's name or id reaches a person (clarity critique, shell).
 */
function unopened(e: Json): string {
  if (e.kind === "form_response") return "Its answers are the case's facts.";
  const file = `${str(e.file_text) || "No text was read from it"}.`;
  return opensText(e) ? `${file} Its text is not read yet.` : file;
}

/**
 * For the model alone, in a read's summary: how to open each document whose text is not read yet,
 * by the id `get-rendition` takes. Empty when none is.
 */
export function openable(evidence: Json[]): string {
  const docs = evidence.filter(opensText).map(
    (e) =>
      `${evidenceLabel({
        document_name: str(e.document_name) || null,
        version_number: typeof e.version_number === "number" ? e.version_number : null,
        form_name: null,
      })}: document_version_id ${str(e.document_version_id)}`,
  );
  return docs.length
    ? ` To read a document's text, open it with get-rendition: ${docs.join("; ")}.`
    : "";
}

/**
 * One Evidence item and the text of its Version, once the turn opened it; written outside when it
 * came on an outside channel or from someone outside (`outsideAuthor`), and, whoever added it,
 * whenever it is a document's text (ADR 0013, section 8; quality R2-1): a vendor's quote a Member
 * uploads is the vendor's words, so a document's extracted text is outside text by where it came
 * from, not by who handed it in. Until the turn opens it, the item is its name and file alone,
 * which no one outside wrote. A form response a Member typed stays inside.
 */
export function evidenceSource(
  e: Json,
  ref: CaseRef,
  text: string | null,
  outsideAuthor: string | null,
): Source {
  const written = text !== null && e.kind === "document" ? DOCUMENT_AUTHOR : null;
  const author =
    outsideAuthor ?? (isOutsideChannel(str(e.channel)) ? "someone outside" : null) ?? written;
  return source("evidence", {
    id: str(e.id),
    version: e.version_number === null ? null : Number(e.version_number),
    label: evidenceLabel({
      document_name: str(e.document_name) || null,
      version_number: typeof e.version_number === "number" ? e.version_number : null,
      form_name: str(e.form_name) || null,
    }),
    text: text ?? unopened(e),
    caseId: ref.caseId,
    projectId: ref.projectId,
    outsideAuthor: author,
  });
}

/** A history entry: the engine's sentence, and the reason its person gave. */
export const historySource = (h: Json, ref: CaseRef, outsideAuthor: string | null): Source =>
  source("history", {
    id: str(h.id),
    version: null,
    label: historyLabel(Number(h.sequence), ref.number),
    text: [str(h.sentence), h.reason ? `Reason: ${str(h.reason)}` : ""].filter(Boolean).join(" "),
    caseId: ref.caseId,
    projectId: ref.projectId,
    outsideAuthor: outsideAuthor ?? (isOutsideChannel(str(h.channel)) ? "someone outside" : null),
  });

/**
 * A Comment, by its author's name, its text as a person reads it: a mention as "@Ada Approver",
 * never its stored markup, so neither the model nor a citation quotes `@[…](actor:…)` (daily
 * walkthrough D-18); its version is the count of edits, so an edit is a new one.
 */
export const commentSource = (
  c: Json,
  ref: CaseRef,
  author: { name: string; outside: boolean },
  nameOf: (actorId: string) => string,
): Source =>
  source("comment", {
    id: str(c.id),
    version: null,
    label: commentLabel(author.name),
    text: commentPlainText(str(c.body), nameOf).join("\n"),
    stored: str(c.body),
    caseId: ref.caseId,
    projectId: ref.projectId,
    outsideAuthor: author.outside || isOutsideChannel(str(c.channel)) ? author.name : null,
  });

/** A Case as a Party's list names it: its number, title, Process, state, and what waits. */
export function caseRowSource(row: Json): Source {
  const summary = (row.summary ?? {}) as Json;
  const waiting = list(summary.open_requirements).map(
    (r) => `${str(r.name)} is ${str(r.waiting_on) || "waiting on no one"}.`,
  );
  return source("case", {
    id: str(row.id),
    version: Number(row.version),
    label: caseLabel(Number(row.number)),
    text: [
      `${caseLabel(Number(row.number))}, ${str(row.title)}, under ${str(row.process_name)}.`,
      row.final_state ? `It ended: ${str(row.final_state)}.` : "It is active.",
      `Started ${str(row.started_at).slice(0, 10)}.`,
      ...waiting,
    ].join(" "),
    caseId: str(row.id),
    projectId: str(row.project_id),
    outsideAuthor: null,
  });
}

/**
 * An item pulled in from another app (ADR 0014, section 7), titled by its app and author, its text
 * as `get-context-item` gave it; outside text when its app or its author's address says so.
 */
export function contextSource(item: Json, ref: CaseRef, text: string | null): Source {
  const author = (item.author ?? {}) as Json;
  const app = contextSourceWords[str(item.source) as ContextSource] ?? str(item.source);
  return source("context", {
    id: str(item.id),
    version: null,
    label: `${app}: ${str(item.title)}, from ${str(author.name)}`,
    text: text || str(item.excerpt) || "Only its title can be read.",
    caseId: ref.caseId,
    projectId: ref.projectId,
    outsideAuthor: item.outside === true ? str(author.name) || "someone outside" : null,
  });
}

/** A Meeting as the case's context names it: its title and when it took place. */
interface MeetingRef {
  id: string;
  title: string;
}

/**
 * One segment of a meeting's transcript, machine text from its source (ADR 0018, section 4), named
 * by its meeting, moment, and speaker; written outside when its speaker is not known as a Member.
 */
export function segmentSource(
  seg: Json,
  meeting: MeetingRef,
  ref: Pick<CaseRef, "caseId" | "projectId">,
  speaker: { name: string; outside: boolean },
): Source {
  return source("segment", {
    id: str(seg.id),
    version: null,
    label: `${meeting.title} at ${formatOffset(Number(seg.starts_ms))}, ${speaker.name}`,
    text: str(seg.text),
    caseId: ref.caseId,
    projectId: ref.projectId,
    outsideAuthor: speaker.outside ? speaker.name : null,
  });
}

/** Each kind OfRecord's own search finds, as a source names it. */
const hitKinds: Partial<Record<string, CitedKind>> = {
  policy: "policy",
  decision: "decision",
  evidence: "evidence",
  case: "case",
  transcript_segment: "segment",
  page: "page",
};

/**
 * A hit of OfRecord's own search (`search-context`'s `records`) as a source the answer may cite: the
 * row by its reference, its excerpt the text read, written outside when its author is (ADR 0013,
 * section 8; wave 6 fix phase, A1 and P5). A context item is read whole instead (`contextSource`).
 */
export function hitSource(hit: Json): Source | null {
  const kind = hitKinds[str(hit.kind)];
  const cite = (hit.cite ?? {}) as Json;
  if (!kind) return null;
  const version = typeof cite.target_version === "number" ? cite.target_version : null;
  return source(kind, {
    id: str(hit.id),
    version,
    blockId: typeof cite.target_block_id === "string" ? cite.target_block_id : null,
    label:
      kind === "page" && version !== null
        ? `${str(hit.title)}, version ${version}`
        : str(hit.title),
    text: str(hit.excerpt) || str(hit.title),
    caseId: typeof hit.case_id === "string" ? hit.case_id : null,
    projectId: typeof hit.project_id === "string" ? hit.project_id : null,
    outsideAuthor: typeof hit.outside_author === "string" ? hit.outside_author : null,
  });
}
