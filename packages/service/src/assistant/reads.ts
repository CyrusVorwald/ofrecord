import { caseLabel, count, type Ledger, readSentence, tally } from "@ofrecord/engine";
import type { CompletionSource } from "@ofrecord/ports";
import { mentionIds } from "@ofrecord/schemas/comment-markdown";
import { type ContextSource, contextSourceWords } from "@ofrecord/schemas/context";
import { sql } from "drizzle-orm";
import { isServiceError } from "../errors.ts";
import { meetingsWithAiOff } from "../meetings/operations.ts";
import type {
  CallerContext,
  OperationContext,
  RegistryCall,
  ServiceDeps,
  TurnMade,
} from "../registry/definition.ts";
import { rows, type Tx, withSession } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { leadHowTo, leadsFound } from "./model-text.ts";
import {
  authorOf,
  type CaseRef,
  caseRowSource,
  caseSources,
  commentSource,
  contextSource,
  evidenceSource,
  historySource,
  hitSource,
  type Json,
  list,
  openable,
  opensText,
  outsideChannels,
  type Source,
  segmentSource,
} from "./sources.ts";

/**
 * What a turn reads, always through the registry as the person who asked (ADR 0013, section 2), so
 * row-level security, Roles, and every check apply to it exactly as to them. Each call is a step of
 * the work log; each row read becomes a source the answer may cite; any source written outside the
 * Organization taints the turn (section 8).
 */

export interface WorkEntry {
  operation: string;
  sentence: string;
  outcome: "read" | "acted" | "drafted" | "refused";
  ids: string[];
  ms: number;
}

/** A Draft a turn made, as its stored run lists it. */
interface TurnDraft {
  id: string;
  operation: string;
  confirmation: string;
}

/**
 * Names a write on the turn's stored run, in the transaction that commits the write (quality F-1,
 * F-7): its work entry, and its Draft when it made one.
 */
export type KeepWrite = (
  ctx: OperationContext,
  entry: WorkEntry,
  draft?: TurnDraft,
) => Promise<void>;

/** One turn's running state: the person, what it read, its work log, and the Drafts it made. */
export interface TurnRun {
  deps: ServiceDeps;
  execute: RegistryCall;
  /** The person on the assistant's channel, with the turn the gateway reads. */
  caller: CallerContext & { turn: { personText: string; readOutsideText: boolean } };
  sources: Map<string, Source>;
  ledger: Ledger;
  work: WorkEntry[];
  drafts: TurnDraft[];
  /** Names each write on the stored run in the write's own commit; absent, nothing is stored as it runs. */
  keep?: KeepWrite | undefined;
  /** The meetings whose transcripts the turn read, for a task that reads more of them. */
  meetings: { id: string; title: string; projectId: string }[];
  /**
   * The text the current round has streamed so far, kept when the turn ends early. Only this
   * round's: a finished answer is its last round's text, and the panel shows each round afresh, so
   * what an earlier round said before its tool calls is no part of an answer; its work is listed.
   */
  streamed: string;
  /** The documents the turn read on a Case, by Version, which the model may open. */
  documents: Map<string, { evidence: Json; ref: CaseRef; outsider: string | null }>;
  /** How many documents the turn opened. */
  opened: number;
}

/** Adds an entry to the work log and tells a person following the turn. */
function logged(run: TurnRun, entry: WorkEntry): void {
  run.work.push(entry);
  run.caller.stream?.emit({ type: "work", sentence: entry.sentence });
}

/** Keeps the sources, and marks the turn as having read outside text when any of them is. */
function keep(run: TurnRun, found: Source[]): Source[] {
  for (const s of found) {
    run.sources.set(s.key, s);
    if (s.outsideAuthor) run.caller.turn.readOutsideText = true;
  }
  return found;
}

/**
 * Calls one registry operation as the person on the assistant's channel and logs it; a refusal is
 * logged with the operation's own words and answered as null.
 */
export async function call(
  run: TurnRun,
  operation: string,
  input: Json,
  sentence: (body: Json) => string,
  ids: (body: Json) => string[] = () => [],
): Promise<Json | null> {
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  /** The work entry of what the call made, and its Draft when it made one. */
  const entryOf = (made: TurnMade): { entry: WorkEntry; draft?: TurnDraft } => {
    if ("draft" in made) {
      const draft = { id: made.draft.id, operation, confirmation: made.draft.confirmation };
      const sentence = `Drafted for you: ${draft.confirmation}`;
      return {
        entry: { operation, sentence, outcome: "drafted", ids: [draft.id], ms: ms() },
        draft,
      };
    }
    const answer = (made.body ?? {}) as Json;
    const outcome = operationReads(operation) ? "read" : "acted";
    return {
      entry: { operation, sentence: sentence(answer), outcome, ids: ids(answer), ms: ms() },
    };
  };
  // A write is named on the stored run in its own commit, so no act outlives an unnamed turn.
  const keep = run.keep;
  const caller: TurnRun["caller"] =
    keep && !operationReads(operation)
      ? {
          ...run.caller,
          turn: {
            ...run.caller.turn,
            kept: (ctx, made) => {
              const { entry, draft } = entryOf(made);
              return keep(ctx, entry, draft);
            },
          },
        }
      : run.caller;
  try {
    const { status, body } = await run.execute(operation, caller, input);
    const answer = (body ?? {}) as Json;
    const drafted = status === 202 ? ((answer.draft ?? null) as Json | null) : null;
    const { entry, draft } = entryOf(
      drafted
        ? {
            operation,
            draft: { id: String(drafted.id), confirmation: String(drafted.confirmation) },
          }
        : { operation, body: answer },
    );
    if (draft) run.drafts.push(draft);
    logged(run, entry);
    return answer;
  } catch (error) {
    if (!isServiceError(error)) throw error;
    const issues = ((error.details.issues ?? []) as { path?: unknown[]; message?: string }[])
      .map((i) => `${(i.path ?? []).join(".")}: ${i.message ?? ""}`)
      .join("; ");
    logged(run, {
      operation,
      sentence: `Could not: ${error.message}${issues ? ` (${issues})` : ""}`,
      outcome: "refused",
      ids: [],
      ms: ms(),
    });
    return null;
  }
}

/** The operations a turn calls that only read. */
const readOperations = new Set([
  "get-case",
  "list-case-context",
  "get-context-item",
  "list-transcript-segments",
  "get-personal-notes",
  "get-case-history",
  "list-comments",
  "get-rendition",
  "list-record-cases",
  "list-cases",
  "get-records-by-ids",
]);
const operationReads = (operation: string) => readOperations.has(operation);

/**
 * Each Requirement of the Cases by the row every reference names it by, keyed `<case>/<id>` as a
 * turn names one while it works: a Case holds one row per Requirement (unique on the pair), and
 * one the reader cannot read is left out.
 */
export async function requirementRowsOf(tx: Tx, caseIds: string[]): Promise<Map<string, string>> {
  if (caseIds.length === 0) return new Map();
  const found = await rows<{ id: string; case_id: string; requirement_id: string }>(
    tx,
    sql`SELECT id, case_id, requirement_id FROM case_requirements
         WHERE case_id = ANY(${uuidArray(caseIds)})`,
  );
  return new Map(found.map((r) => [`${r.case_id}/${r.requirement_id}`, r.id]));
}

/** Who each Actor is, as the person may read them: a name, and whether they are outside. */
async function people(run: TurnRun, ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  const found = unique.length
    ? await withSession(run.deps.db, run.caller.session, (tx) =>
        rows<{ id: string; display_name: string; kind: string }>(
          tx,
          sql`SELECT id, display_name, kind FROM actors WHERE id = ANY(${uuidArray(unique)})`,
        ),
      )
    : [];
  const byId = new Map(found.map((a) => [a.id, a]));
  return (id: string) => authorOf(byId.get(id));
}

/**
 * Whether a current value of the Case or its Record was set on a channel from outside, or is text a
 * Check set from what it read (ADR 0013, section 8; quality R2-1): a Check reading a document reads
 * outside text, and a value it sets is outside when it is text. A parsed amount, number, date, or
 * choice cannot carry an instruction and stays inside; so does a value a person accepted from a
 * file, which is always parsed (wave 7, a new case's offered values).
 */
async function outsideFacts(run: TurnRun, caseId: string): Promise<boolean> {
  const found = await withSession(run.deps.db, run.caller.session, (tx) =>
    rows<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
           WHERE v.active_until IS NULL
             AND (v.channel = ANY(${textArray(outsideChannels)}) OR (v.channel = 'check' AND a.type IN ('text', 'email', 'phone', 'location')))
             AND (v.case_id = ${caseId} OR v.record_id = (SELECT record_id FROM cases WHERE id = ${caseId}))`,
    ),
  );
  return (found[0]?.n ?? 0) > 0;
}

/** The most document texts one turn opens. */
const TEXTS_PER_TURN = 8;

/**
 * Opens the text of a document the turn read on a Case, as the person (`get-rendition`), when the
 * model asks for it (quality R2-1): a document's words are its author's, outside text, so a turn
 * that never opens one stays able to act, and one that does is marked, its writes then drafted. Only
 * a Version the turn read may be opened, at most `TEXTS_PER_TURN`.
 */
export async function openDocument(
  run: TurnRun,
  versionId: string,
): Promise<{ summary: string; sources: Source[]; refused: boolean }> {
  const seen = run.documents.get(versionId);
  if (!seen)
    return {
      summary: "Open only a document this turn read on a case.",
      sources: [],
      refused: true,
    };
  if (run.opened >= TEXTS_PER_TURN)
    return { summary: "This turn opened as many documents as it may.", sources: [], refused: true };
  run.opened += 1;
  const source = evidenceSource(seen.evidence, seen.ref, null, seen.outsider);
  const read = await call(
    run,
    "get-rendition",
    { document_version_id: versionId, kind: "text" },
    () => `Read the text of ${source.label}`,
    () => [versionId],
  );
  if (typeof read?.content !== "string")
    return { summary: run.work.at(-1)?.sentence ?? "", sources: [], refused: true };
  const opened = keep(run, [evidenceSource(seen.evidence, seen.ref, read.content, seen.outsider)]);
  return { summary: `The text of ${source.label}.`, sources: opened, refused: false };
}

/** The most context items' texts a turn reads from one Case. */
const CONTEXT_PER_CASE = 8;

/**
 * The Case's context pulled in from other apps, as the person reads it (ADR 0014, section 7): the
 * linked items, and the text of the newest few connectors' items. A Meeting and Evidence are read
 * as themselves elsewhere, so only a connector's item becomes a source here.
 */
async function readContext(
  run: TurnRun,
  ref: { caseId: string; projectId: string; number: number; title: string },
) {
  const listed = await call(
    run,
    "list-case-context",
    // The newest page, which holds the newest few a turn reads.
    { project_id: ref.projectId, case_id: ref.caseId, limit: 200 },
    (b) => readSentence({ kind: "connected", caseNumber: ref.number, n: list(b.items).length }),
  );
  const items = list(listed?.items).filter((i) => i.origin === "context_item");
  const read: Source[] = [];
  for (const item of items.slice(0, CONTEXT_PER_CASE)) {
    const got = await call(
      run,
      "get-context-item",
      { project_id: ref.projectId, case_id: ref.caseId, context_item_id: item.id },
      () =>
        `Read ${String(item.title)} from ${contextSourceWords[String(item.source) as ContextSource] ?? String(item.source)}`,
      () => [String(item.id)],
    );
    read.push(contextSource(got ?? item, ref, typeof got?.text === "string" ? got.text : null));
  }
  tally(run.ledger, "context item", read.length);
  if (!listed) run.ledger.notRead.push("connected items");
  const meetings = list(listed?.items).filter((i) => i.origin === "meeting");
  return [...read, ...(await readTranscripts(run, ref, meetings))];
}

/** The most meetings' transcripts a turn reads from one Case, newest first. */
const MEETINGS_PER_CASE = 3;
/** The most segments a turn reads of one meeting. */
const SEGMENTS_PER_MEETING = 400;

/**
 * The transcripts of the Case's meetings, as the person reads them (ADR 0018, section 7): only an
 * attendee's read answers segments, a recused person's none. A segment left out for an attendee who
 * objected, a redacted one, and one with no words are never handed on (section 6, layer 6). A speaker
 * who is not known as a Member is outside text, as a mail from outside is. A meeting whose AI is off
 * is not read at all, and the coverage says so (section 6).
 */
async function readTranscripts(
  run: TurnRun,
  ref: { caseId: string; projectId: string; number: number },
  meetings: Json[],
): Promise<Source[]> {
  const read: Source[] = [];
  const off = await aiOff(
    run,
    meetings.map((m) => String(m.id)),
  );
  for (const m of meetings.filter((x) => !off.has(String(x.id))).slice(0, MEETINGS_PER_CASE)) {
    run.meetings.push({ id: String(m.id), title: String(m.title), projectId: ref.projectId });
    const spoken = await spokenLines(run, ref.projectId, m);
    const who = await people(
      run,
      spoken.map((g) => String(g.speaker_actor_id ?? "")),
    );
    for (const g of spoken) {
      const known = g.speaker_actor_id ? who(String(g.speaker_actor_id)) : null;
      const name = known?.name ?? (g.speaker_label ? String(g.speaker_label) : "someone");
      const outside = known === null ? g.channel !== 0 : known.outside;
      read.push(
        segmentSource(g, { id: String(m.id), title: String(m.title) }, ref, { name, outside }),
      );
    }
  }
  tally(run.ledger, "transcript line", read.length);
  for (const m of meetings.filter((x) => off.has(String(x.id))))
    run.ledger.notRead.push(`the transcript of ${String(m.title)}, whose AI is off`);
  return read;
}

/**
 * A meeting's lines to hand on, at most `SEGMENTS_PER_MEETING`: read a page at a time until it holds
 * that many or the transcript ends, so the work log shows a read for each page.
 */
async function spokenLines(run: TurnRun, projectId: string, m: Json): Promise<Json[]> {
  const spoken: Json[] = [];
  let cursor: string | undefined;
  do {
    const got = await call(
      run,
      "list-transcript-segments",
      { project_id: projectId, meeting_id: m.id, limit: 200, ...(cursor && { cursor }) },
      (b) =>
        readSentence({ kind: "transcript", meeting: String(m.title), n: list(b.items).length }),
      () => [String(m.id)],
    );
    spoken.push(
      ...list(got?.items).filter(
        (g) => g.excluded !== true && g.redacted !== true && String(g.text ?? "").trim(),
      ),
    );
    cursor = typeof got?.next_cursor === "string" ? got.next_cursor : undefined;
  } while (cursor && spoken.length < SEGMENTS_PER_MEETING);
  return spoken.slice(0, SEGMENTS_PER_MEETING);
}

/** The meetings among `ids` whose AI is off, as the person reads their settings. */
const aiOff = (run: TurnRun, ids: string[]): Promise<Set<string>> =>
  ids.length
    ? withSession(run.deps.db, run.caller.session, (tx) =>
        meetingsWithAiOff(
          { tx, session: run.caller.session, defaults: run.deps.defaults, ports: run.deps.ports },
          ids,
        ),
      )
    : Promise.resolve(new Set());

/**
 * Reads one Case whole, as the person: the Case and its evaluation, its history, its comments, and
 * its documents by name, each of which the model may open (`openDocument`). Answers what the model
 * is told, and keeps the sources.
 */
export async function readCase(
  run: TurnRun,
  projectId: string,
  caseId: string,
  whole = true,
): Promise<{ summary: string; sources: Source[] }> {
  const detail = await call(
    run,
    "get-case",
    { project_id: projectId, case_id: caseId },
    (b) => readSentence({ kind: "case", caseNumber: Number((b.case as Json)?.number) }),
    () => [caseId],
  );
  if (!detail) return { summary: "That case could not be read.", sources: [] };
  const parsed = caseSources(detail);
  const { ref, version } = parsed;
  // A fact set on an outside channel (an emailed page, a public registry) is outside text too.
  const sources = (await outsideFacts(run, caseId))
    ? parsed.sources.map((s) =>
        s.kind === "case" ? { ...s, outsideAuthor: "someone outside" } : s,
      )
    : parsed.sources;
  run.ledger.cases.push({ caseId, number: ref.number, version });
  const evidence = list(detail.evidence);
  const decisions = list(detail.decisions).length;
  if (!whole) {
    tally(run.ledger, "decision", decisions);
    return {
      summary: `${caseLabel(ref.number)} at version ${version}.`,
      sources: keep(run, sources),
    };
  }
  const history = await call(
    run,
    "get-case-history",
    { project_id: projectId, case_id: caseId, limit: 200 },
    (b) => readSentence({ kind: "history", caseNumber: ref.number, n: list(b.items).length }),
  );
  const comments = await call(run, "list-comments", { case_id: caseId, limit: 200 }, (b) =>
    readSentence({ kind: "comments", caseNumber: ref.number, n: list(b.items).length }),
  );
  const context = await readContext(run, ref);
  const authorIds = [
    ...list(comments?.items).map((c) => String(c.author_actor_id)),
    // Those a comment mentions, named in its text as a person reads it.
    ...list(comments?.items).flatMap((c) => (c.body === null ? [] : mentionIds(String(c.body)))),
    ...list(history?.items).map((h) => String(h.actor_id)),
    ...evidence.map((e) => String(e.created_by_actor_id)),
  ];
  const who = await people(run, authorIds);
  const outsider = (id: unknown) => (who(String(id)).outside ? who(String(id)).name : null);
  const read = [
    ...sources,
    ...list(history?.items).map((h) => historySource(h, ref, outsider(h.actor_id))),
    ...list(comments?.items)
      .filter((c) => c.body !== null)
      .map((c) => commentSource(c, ref, who(String(c.author_actor_id)), (id) => who(id).name)),
    ...evidence.map((e) => {
      const by = outsider(e.created_by_actor_id);
      if (opensText(e))
        run.documents.set(String(e.document_version_id), { evidence: e, ref, outsider: by });
      return evidenceSource(e, ref, null, by);
    }),
    ...context,
  ];
  tally(run.ledger, "history entry", list(history?.items).length);
  tally(run.ledger, "evidence item", evidence.length);
  tally(run.ledger, "comment", list(comments?.items).length);
  tally(run.ledger, "decision", decisions);
  if (!comments) run.ledger.notRead.push("comments");
  return {
    summary: `${caseLabel(ref.number)} at version ${version}.${openable(evidence)}`,
    sources: keep(run, read),
  };
}

/** The most Cases of a Party a turn reads whole; past it, the rest are read from the list alone. */
const PARTY_CASES_READ = 5;

/** Reads a Party's Cases, as the person: the list, and the newest few whole. */
export async function readParty(
  run: TurnRun,
  recordId: string,
): Promise<{ summary: string; sources: Source[] }> {
  const party = await call(
    run,
    "get-records-by-ids",
    { ids: [recordId] },
    (b) => `Read ${String(list(b.items)[0]?.title ?? "the party")}`,
    () => [recordId],
  );
  const name = String(list(party?.items)[0]?.title ?? "this party");
  const listed = await call(run, "list-record-cases", { record_id: recordId, limit: 50 }, (b) =>
    readSentence({ kind: "listed", n: list(b.items).length, party: name }),
  );
  const rowsRead = list(listed?.items);
  const years = rowsRead.map((r) => Number(String(r.started_at).slice(0, 4))).filter(Boolean);
  run.ledger.party = {
    name,
    cases: rowsRead.length,
    from: years.length ? Math.min(...years) : null,
    to: years.length ? Math.max(...years) : null,
  };
  const found = keep(run, rowsRead.map(caseRowSource));
  for (const row of rowsRead.slice(0, PARTY_CASES_READ))
    found.push(...(await readCase(run, String(row.project_id), String(row.id), false)).sources);
  return { summary: `${count(rowsRead.length, "case")} for ${name}.`, sources: found };
}

/**
 * The Cases a turn finds by a query, as the person: the one place the assistant asks for Cases
 * across a Project, through the shared case query (slice V1's filter tree on `list-cases`). Its
 * summary is the answer's own coverage note, never one the assistant composes.
 */
export async function listCasesFor(
  run: TurnRun,
  query: { projectId: string; q?: string | undefined; filter?: unknown },
): Promise<{ summary: string; sources: Source[]; refused: boolean }> {
  const listed = await call(
    run,
    "list-cases",
    {
      project_id: query.projectId,
      ...(query.q ? { q: query.q } : {}),
      ...(query.filter !== undefined && query.filter !== null ? { filter: query.filter } : {}),
    },
    (b) => readSentence({ kind: "listed", n: list(b.items).length }),
  );
  const found = keep(run, list(listed?.items).map(caseRowSource));
  const note = (listed?.coverage as { note?: string } | null | undefined)?.note;
  const sentence = run.work.at(-1)?.sentence ?? "";
  return {
    summary: note ? `${sentence}. ${note}` : sentence,
    sources: found,
    refused: listed === null,
  };
}

/**
 * A lead from another app as the model reads it (quality F-2): a source of its own, titled by its
 * app, written outside by its author, its excerpt and where it came from its text, never the tool's
 * own words. It is no row the turn read, so it never joins the turn's sources, and a citation of it
 * is dropped as any other unread one is.
 */
function leadSource(lead: Json, n: number): CompletionSource {
  const author = (lead.author ?? {}) as Json;
  const app = contextSourceWords[String(lead.source) as ContextSource] ?? String(lead.source);
  return {
    id: `lead:${n}`,
    title: `${app}: ${String(lead.title)}`,
    text: [
      lead.excerpt ? String(lead.excerpt) : "Only its title can be read.",
      leadHowTo(lead),
    ].join("\n"),
    outside: { author: String(author.name ?? "someone outside") },
  };
}

/**
 * The tool "search connected sources" (ADR 0014, section 7): `search-context` as the person, through
 * the registry like every read. Its leads are handed the model as outside sources it may not cite
 * (`leadSource`), and nothing is kept of them; any lead taints the turn as outside text, since
 * whoever wrote it in its app is unknown here, so a write that follows is a Draft, and attaching one
 * (`attach-lead`) is always a Draft the person sends. What it finds in OfRecord is a source like any
 * row the turn read, so the answer may cite it, and one written outside taints the turn as any
 * outside source does (ADR 0013, section 8; wave 6 fix phase, A1 and P5); a line of a meeting whose
 * AI is off is left out, as `readTranscripts` leaves the meeting out.
 */
export async function searchConnected(
  run: TurnRun,
  query: { projectId: string; caseId: string; q: string },
): Promise<{ summary: string; sources: Source[]; leads: CompletionSource[]; refused: boolean }> {
  const found = await call(
    run,
    "search-context",
    { project_id: query.projectId, case_id: query.caseId, q: query.q },
    (b) =>
      readSentence({
        kind: "searched",
        q: query.q,
        leads: list(b.leads).length,
        found: list(b.records).length,
      }),
  );
  if (!found)
    return { summary: run.work.at(-1)?.sentence ?? "", sources: [], leads: [], refused: true };
  const leads = list(found.leads).map((l, i) => leadSource(l, i + 1));
  if (leads.length) run.caller.turn.readOutsideText = true;
  const coverage = String((found.coverage as Json | undefined)?.sentence ?? "");
  const sources = keep(run, await recordSources(run, list(found.records)));
  return {
    summary: [
      coverage,
      leads.length ? leadsFound(leads.map((l) => l.id)) : "No leads in connected apps.",
      sources.length
        ? `Found in OfRecord, each a source you may cite: ${sources.map((x) => x.key).join(", ")}.`
        : "Nothing found in OfRecord.",
    ].join("\n"),
    sources,
    leads,
    refused: false,
  };
}

/** A context item a search found, read whole as the person, as the case's own are (`readContext`). */
async function contextHitSource(run: TurnRun, r: Json): Promise<Source | null> {
  if (typeof r.case_id !== "string" || typeof r.project_id !== "string") return null;
  const got = await call(
    run,
    "get-context-item",
    { project_id: r.project_id, case_id: r.case_id, context_item_id: r.id },
    () => `Read ${String(r.title)}`,
    () => [String(r.id)],
  );
  if (!got) return null;
  const ref = { caseId: r.case_id, projectId: r.project_id, number: 0, title: "" };
  return contextSource(got, ref, typeof got.text === "string" ? got.text : null);
}

const meetingOfHit = (r: Json) =>
  r.kind === "transcript_segment" && typeof r.meeting_id === "string" ? r.meeting_id : null;

/**
 * Each hit in OfRecord as a source: a context item read whole (`contextHitSource`), the rest as the
 * search answered them; a transcript line of a meeting whose AI is off is dropped.
 */
async function recordSources(run: TurnRun, records: Json[]): Promise<Source[]> {
  const off = await aiOff(
    run,
    records.flatMap((r) => meetingOfHit(r) ?? []),
  );
  const out: Source[] = [];
  for (const r of records) {
    const meeting = meetingOfHit(r);
    if (meeting && off.has(meeting)) continue;
    const s = r.kind === "context_item" ? await contextHitSource(run, r) : hitSource(r);
    if (s) out.push(s);
  }
  return out;
}
