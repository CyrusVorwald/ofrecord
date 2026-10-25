import { linkBack, rankLeads, searchCoverage } from "@ofrecord/engine";
import {
  type ContextCandidate,
  type ContextLead,
  type ContextSearchPort,
  isPortError,
} from "@ofrecord/ports";
import { blockTexts, type PageDoc } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/context";
import { type SQL, sql } from "drizzle-orm";
import { DOCUMENT_AUTHOR, outsideChannels } from "../assistant/sources.ts";
import { caseTitleSearch } from "../cases/reads.ts";
import { caseIn } from "../cases/rows.ts";
import { starterOf } from "../cases/starter.ts";
import { notFound, refused } from "../errors.ts";
import { resolveTargets, targetKey } from "../pages/targets.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { implement } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { accountNeeded, grantFor } from "./access.ts";
import {
  type FetchedAttachment,
  fetchAttachments,
  keepAttachments,
  releaseOnRollback,
} from "./attachments.ts";
import { contextItemOf, contextOfCases, recordContext } from "./store.ts";

/**
 * Federated search (ADR 0014, section 7; docs/api-surface.md, Context): search broadly to discover
 * leads, decide narrowly from Evidence. Each connected provider is asked as the caller, with their
 * own grant, outside any transaction; OfRecord's own decision-critical content is searched in
 * Postgres full-text search, under the caller's row security, with no index outside it. A lead is
 * answered and forgotten: nothing of it is kept until the caller attaches it, when the provider is
 * asked for it again as them and the one writer records it (`recordContext`), its outside-text mark
 * set from that read.
 */
type Ctx = OperationContext;

const RECORDS_PER_KIND = 5;
const LEADS_MAX = 25;

interface Asked {
  provider: string;
  leads: ContextLead[];
  searched: string[];
  notAllowed: string[];
  failed: string[];
  /** Apps it covers that the person has not granted. */
  notConnected: string[];
  kept(ctx: Ctx): Promise<void>;
}

interface Federated {
  asked: Asked[];
  notConnected: string[];
}

/** One provider asked as the caller; a grant it ended is ended, and its apps are then not connected. */
async function askProvider(
  deps: ServiceDeps,
  caller: CallerContext,
  port: ContextSearchPort,
  q: string,
): Promise<Asked | "not_connected"> {
  const g = await grantFor(deps, caller, port.provider, "search-context");
  if (!g) return "not_connected";
  // Only the apps the person granted are searched; the rest are not connected (N-scopes).
  const granted = port.signIn.appsGranted
    ? port.covers.filter((a) => port.signIn.appsGranted?.(g.scopes).includes(a))
    : [...port.covers];
  const ungranted = port.covers.filter((a) => !granted.includes(a));
  if (!granted.length) return { ...emptyAsked(port, g.kept), notConnected: ungranted };
  try {
    const found = await port.search({
      grant: g.grant,
      query: q,
      limit: LEADS_MAX,
      ...(ungranted.length ? { sources: granted } : {}),
    });
    return {
      notConnected: ungranted,
      provider: port.provider,
      leads: found.leads,
      searched: found.searched,
      notAllowed: found.gaps.filter((x) => x.reason === "not_allowed").map((x) => x.source),
      failed: found.gaps.filter((x) => x.reason === "failed").map((x) => x.source),
      kept: g.kept,
    };
  } catch (error) {
    if (isPortError(error, "access_revoked")) {
      await runAs(deps, caller, "search-context", (ctx) => g.ended(ctx));
      return "not_connected";
    }
    if (!isPortError(error)) throw error;
    return { ...emptyAsked(port, g.kept), failed: granted, notConnected: ungranted };
  }
}

/** A provider asked and answering nothing. */
const emptyAsked = (port: ContextSearchPort, kept: Asked["kept"]): Asked => ({
  provider: port.provider,
  leads: [],
  searched: [],
  notAllowed: [],
  failed: [],
  notConnected: [],
  kept,
});

async function federate(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { project_id: string; case_id: string; q: string; within?: string | undefined },
): Promise<Federated> {
  // The case is read as the caller first, so no app is asked for one they cannot read.
  await runAs(deps, caller, "search-context", (ctx) => caseIn(ctx.tx, input));
  const out: Federated = { asked: [], notConnected: [] };
  if (input.within === "ofrecord") return out;
  for (const port of Object.values(deps.ports.contextSearch ?? {})) {
    const asked = await askProvider(deps, caller, port, input.q);
    if (asked === "not_connected") out.notConnected.push(...port.covers);
    else {
      out.asked.push(asked);
      out.notConnected.push(...asked.notConnected);
    }
  }
  return out;
}

/** What OfRecord's own search finds, by kind. */
type HitKind =
  | "policy"
  | "decision"
  | "evidence"
  | "case"
  | "transcript_segment"
  | "context_item"
  | "page";

interface Hit {
  kind: HitKind;
  id: string;
  title: string;
  excerpt: string | null;
  project_id: string | null;
  case_id: string | null;
  occurred_at: Date | null;
  /** Who wrote it, when they wrote it outside the Organization: the assistant reads it as outside text. */
  outside_author: string | null;
  /** The Meeting a transcript line is of, so the assistant can leave out a meeting with AI off. */
  meeting_id: string | null;
  /** A page's frozen Version number, which a reference to it pins. */
  version: number | null;
  /** A frozen page's document, from which the block it matched is named. */
  content: PageDoc | null;
  rank: number;
}

const MARK = "StartSel=<<, StopSel=>>, MaxWords=30, MinWords=12, ShortWord=2";
const unmarked = (s: string | null) =>
  s ? s.replace(/<<|>>/g, "").replace(/\s+/g, " ").trim().slice(0, 500) : null;

/**
 * The name of the person who wrote it, when that person or its channel is outside; an author the
 * reader cannot see is not known to be a Member, so is outside too (quality F-11).
 */
const outsideBy = (actor: SQL, channel: SQL | null = null) =>
  sql`(SELECT CASE WHEN a.id IS NULL OR a.kind = 'external_participant' ${channel ? sql`OR ${channel} = ANY(${textArray(outsideChannels)})` : sql``}
                   THEN coalesce(a.display_name, 'someone outside') END
         FROM (SELECT 1) one LEFT JOIN actors a ON a.id = ${actor})`;

/** A page's block texts, as one string to excerpt from. */
const pageText = (content: SQL) =>
  sql`(SELECT string_agg(x #>> '{}', ' ') FROM jsonb_array_elements(jsonb_path_query_array(${content}, 'strict $.**.text')) x)`;

/**
 * OfRecord's own content, as the caller reads it (the row policies decide), each kind matched on its
 * generated `search_vector` through its GIN index (packages/db, migrations 0110, 0115 and 0118; filtered after row security unless the match is marked leakproof) and ordered
 * by rank (wave 6 fix phase, P5): the current text of policies, Decisions with their Requirement,
 * Outcome, and reason, the text of Evidence, closed cases as precedent, the lines of the transcripts
 * the caller attended, the context items pulled in from other apps (one shown by its title alone to
 * others is matched for its linker only), and the newest frozen Version of each page. Each hit says
 * who wrote it when they are outside the Organization, so the assistant reads it as outside text.
 */
function searchRecords(ctx: Ctx, q: string): Promise<Hit[]> {
  const query = sql`websearch_to_tsquery('english', ${q})`;
  const per = RECORDS_PER_KIND;
  const rank = (v: SQL) => sql`ts_rank(${v}, ${query})`;
  return rows<Hit>(
    ctx.tx,
    sql`SELECT * FROM (
        (SELECT 'policy' AS kind, v.id, p.name AS title,
               ts_headline('english', v.text, ${query}, ${MARK}) AS excerpt,
               p.project_id, NULL::uuid AS case_id, v.effective_from::timestamptz AS occurred_at,
               NULL::text AS outside_author, NULL::uuid AS meeting_id, v.version_number AS version,
               NULL::jsonb AS content, ${rank(sql`v.search_vector`)} AS rank
          FROM policies p JOIN policy_versions v ON v.id = p.current_version_id
         WHERE v.search_vector @@ ${query}
         ORDER BY rank DESC LIMIT ${per})
        UNION ALL
        (SELECT 'decision', d.id, d.requirement_name_snapshot || ': ' || d.outcome,
               ts_headline('english', coalesce(d.rationale, d.outcome), ${query}, ${MARK}),
               d.project_id, d.case_id, d.created_at,
               ${outsideBy(sql`d.created_by_actor_id`, sql`d.channel`)}, NULL, NULL, NULL,
               ${rank(sql`d.search_vector`)} AS rank
          FROM decisions d
         WHERE d.search_vector @@ ${query}
         ORDER BY rank DESC LIMIT ${per})
        UNION ALL
        (SELECT 'evidence', e.id, doc.name,
               ts_headline('english', left(r.content, 200000), ${query}, ${MARK}),
               e.project_id, e.case_id, e.created_at,
               coalesce(${outsideBy(sql`e.created_by_actor_id`, sql`e.channel`)}, ${DOCUMENT_AUTHOR}),
               NULL, NULL, NULL,
               ${rank(sql`r.search_vector`)} AS rank
          FROM evidence e
          JOIN documents doc ON doc.id = e.document_id
          JOIN renditions r ON r.document_version_id = e.document_version_id
         WHERE r.search_vector @@ ${query}
         ORDER BY rank DESC LIMIT ${per})
        UNION ALL
        (SELECT 'case', c.id, 'Case ' || c.number || ': ' || c.title,
               c.final_state, c.project_id, c.id, c.ended_at,
               ${outsideBy(starterOf(sql`c`))}, NULL, NULL, NULL,
               ${rank(sql`c.search_vector`)} AS rank
          FROM cases c
         WHERE c.final_state IS NOT NULL AND ${caseTitleSearch(q)}
         ORDER BY rank DESC LIMIT ${per})
        UNION ALL
        (SELECT 'transcript_segment', s.id, m.title,
               ts_headline('english', s.text, ${query}, ${MARK}),
               s.project_id,
               (SELECT mc.case_id FROM meeting_cases mc WHERE mc.meeting_id = s.meeting_id
                 ORDER BY mc.position, mc.case_id LIMIT 1),
               m.starts_at + make_interval(secs => s.starts_ms / 1000.0),
               CASE WHEN s.speaker_actor_id IS NULL
                    THEN CASE WHEN s.channel IS DISTINCT FROM 0 THEN coalesce(s.speaker_label, 'someone') END
                    ELSE ${outsideBy(sql`s.speaker_actor_id`)} END,
               s.meeting_id, NULL, NULL, ${rank(sql`s.search_vector`)} AS rank
          FROM transcript_segments s JOIN meetings m ON m.id = s.meeting_id
         WHERE s.search_vector @@ ${query} AND s.redacted_at IS NULL AND s.excluded_attendee_id IS NULL
         ORDER BY rank DESC LIMIT ${per})
        UNION ALL
        (SELECT 'context_item', ci.id, ci.title,
               ts_headline('english', ci.title || ' ' || coalesce(ci.body, ''), ${query}, ${MARK}),
               ci.project_id,
               (SELECT cl.case_id FROM context_links cl WHERE cl.context_item_id = ci.id AND cl.unlinked_at IS NULL
                   AND cl.case_id IN (SELECT id FROM cases) ORDER BY cl.linked_at, cl.id LIMIT 1),
               ci.occurred_at, CASE WHEN ci.outside THEN ci.author_name END, NULL, NULL, NULL,
               ${rank(sql`ci.search_vector`)} AS rank
          FROM context_items ci
         WHERE ci.search_vector @@ ${query} AND ci.gone_at IS NULL
           AND (ci.visibility <> 'title_only' OR ci.created_by_actor_id = (SELECT app_actor_id()))
         ORDER BY rank DESC LIMIT ${per})
        UNION ALL
        (SELECT 'page', v.id, p.title, ts_headline('english', ${pageText(sql`r.content`)}, ${query}, ${MARK}),
               p.project_id, p.case_id, v.created_at, NULL, NULL, v.version_number, r.content,
               ${rank(sql`r.search_vector`)} AS rank
          FROM pages p
          JOIN LATERAL (SELECT dv.id, dv.version_number, dv.created_at, dv.source_version FROM document_versions dv
                         WHERE dv.document_id = p.document_id AND dv.source = 'authored' AND dv.status = 'ready'
                           AND dv.source_item_id = p.id::text
                         ORDER BY dv.version_number DESC LIMIT 1) v ON true
          JOIN page_revisions r ON r.id = v.source_version::uuid AND r.page_id = p.id
         WHERE r.search_vector @@ ${query} AND p.archived_at IS NULL
         ORDER BY rank DESC LIMIT ${per})
        ) hits ORDER BY rank DESC, occurred_at DESC NULLS LAST`,
  );
}

/** The block of a frozen page a hit names: the first whose words hold one of the query's, else the first. */
function blockOf(content: PageDoc | null, q: string): string | null {
  if (!content) return null;
  const texts = [...blockTexts(content)];
  const words = q
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 2);
  const found = texts.find(([, text]) => words.some((w) => text.toLowerCase().includes(w)));
  return (found ?? texts[0])?.[0] ?? null;
}

const citeKind = {
  policy: "policy_version",
  decision: "decision",
  evidence: "evidence",
  case: "case",
  transcript_segment: "transcript_segment",
  context_item: "context_item",
  page: "page_block",
} as const;

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

const searchContext = implement(contracts.searchContext, {
  scope: "project",
  prepare: (deps, caller, input) => federate(deps, caller, input),
  async handler(ctx, input, prepared) {
    await caseIn(ctx.tx, input);
    const fed = prepared as Federated;
    for (const a of fed.asked) await a.kept(ctx);
    const records = input.within === "connected" ? [] : await searchRecords(ctx, input.q);
    // What a hit cites, whole or at a frozen page's block, as a reference to it names it.
    const citeOf = (r: (typeof records)[number]) => ({
      target_kind: citeKind[r.kind],
      target_id: r.id,
      target_version: r.kind === "policy" || r.kind === "page" ? r.version : null,
      target_block_id: r.kind === "page" ? blockOf(r.content, input.q) : null,
    });
    // Each hit opens where every citation of it opens (`landingHref`): whatever kind it cites, a
    // transcript line its meeting at that moment, a context item the Context tab, a frozen page's
    // block its page, a Policy version its version, as `resolveTargets` resolves every kind.
    const landed = await resolveTargets(ctx.tx, records.map(citeOf));
    const [me] = await rows<{ display_name: string }>(
      ctx.tx,
      sql`SELECT display_name FROM actors WHERE id = ${ctx.actor.id}`,
    );
    const as = me?.display_name ?? "you";
    const searched = [
      ...(input.within === "connected" ? [] : ["ofrecord"]),
      ...fed.asked.flatMap((a) => a.searched),
    ];
    const coverage = {
      notConnected: fed.notConnected,
      notAllowed: fed.asked.flatMap((a) => a.notAllowed),
      failed: fed.asked.flatMap((a) => a.failed),
    };
    return {
      // One order across the apps, best match first (`rankLeads`), not app by app.
      leads: rankLeads(
        fed.asked.flatMap((a) => a.leads.map((l) => ({ ...l, provider: a.provider }))),
        input.q,
        ctx.now,
      ).map((l) => ({
        provider: l.provider,
        source: l.source,
        kind: l.kind,
        ref: l.ref,
        // A provider's link reaches a browser's href only as an https address (N-href).
        url: linkBack(l.url),
        title: l.title,
        excerpt: l.excerpt,
        author: l.author,
        occurred_at: l.occurredAt.toISOString(),
      })),
      records: records.map((r) => ({
        kind: r.kind,
        id: r.id,
        title: r.title,
        excerpt: unmarked(r.excerpt),
        project_id: r.project_id,
        case_id: r.case_id,
        occurred_at: iso(r.occurred_at),
        meeting_id: r.meeting_id,
        outside_author: r.outside_author,
        cite: citeOf(r),
        href: landed.get(targetKey(citeOf(r)))?.href ?? null,
      })),
      coverage: {
        as,
        searched,
        not_connected: coverage.notConnected,
        not_allowed: coverage.notAllowed,
        failed: coverage.failed,
        sentence: searchCoverage({ as, searched, ...coverage }),
      },
    };
  },
});

interface Read {
  port: ContextSearchPort;
  candidate: ContextCandidate & { source: string };
  account: string;
  files: FetchedAttachment[];
  kept(ctx: Ctx): Promise<void>;
}

/** The lead read again as the caller, and its attachments stored, before the transaction opens. */
async function readLead(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { project_id: string; case_id: string; provider: string; ref: string },
): Promise<Read> {
  await runAs(deps, caller, "attach-lead", (ctx) => caseIn(ctx.tx, input));
  const port = Object.values(deps.ports.contextSearch ?? {}).find(
    (p) => p.provider === input.provider,
  );
  if (!port) throw notFound("There is no search by that name.");
  const asApp = { source: port.covers[0] ?? port.provider, signIn: port.signIn };
  const g = await grantFor(deps, caller, port.provider, "attach-lead");
  if (!g) throw accountNeeded(asApp, null);
  let candidate: Read["candidate"] | null;
  try {
    candidate = await port.read({ grant: g.grant, ref: input.ref });
  } catch (error) {
    if (!isPortError(error, "access_revoked")) throw error;
    await runAs(deps, caller, "attach-lead", (ctx) => g.ended(ctx));
    throw accountNeeded(asApp, error);
  }
  if (!candidate)
    throw refused({
      code: "context-lead-gone",
      message: "That is no longer there, or no longer yours to read. Search again.",
    });
  // A mail's attachments are read by the app's own connector, with the same grant.
  const reader = Object.values(deps.ports.contextSources ?? {}).find(
    (p) => p.source === candidate.source && p.signIn?.provider === port.provider && p.attachment,
  );
  const files = reader
    ? await fetchAttachments(
        deps,
        caller.session.organizationId,
        reader,
        { grant: g.grant },
        candidate,
      )
    : [];
  return { port, candidate, account: g.account, files, kept: g.kept };
}

const attachLead = implement(contracts.attachLead, {
  scope: "project",
  prepare: (deps, caller, input) => readLead(deps, caller, input),
  async handler(ctx, input, prepared) {
    await caseIn(ctx.tx, input);
    const read = prepared as Read;
    releaseOnRollback(ctx, read.files);
    await read.kept(ctx);
    const { source, ...candidate } = read.candidate;
    const [recorded] = await recordContext(
      ctx,
      {
        projectId: input.project_id,
        caseIds: [input.case_id],
        source,
        kinds: [candidate.kind],
        connector: `${read.port.provider} search`,
        account: read.account,
        link: { by: "person" },
        // Read as the person: others see its title alone unless they share it whole.
        visibility: input.visibility ?? "title_only",
      },
      [candidate],
    );
    if (!recorded) throw notFound("That was not found.");
    if (recorded.steps.get(input.case_id) === "already")
      throw refused({
        code: "context-already-linked",
        message: "That is already linked to this case.",
      });
    await keepAttachments(ctx, input.project_id, source, read.files);
    const [row] = await contextOfCases(ctx, [input.case_id], sql`x.id = ${recorded.id}`);
    if (!row) throw notFound("That was not found.");
    return contextItemOf(row);
  },
});

export const searchOperations = [searchContext, attachLead];
