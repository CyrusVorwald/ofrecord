import { linkBack, searchCoverage } from "@ofrecord/engine";
import {
  type ContextCandidate,
  type ContextLead,
  type ContextSearchPort,
  isPortError,
} from "@ofrecord/ports";
import * as contracts from "@ofrecord/schemas/contracts/context";
import { sql } from "drizzle-orm";
import { notFound, refused } from "../errors.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { implement } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { accountNeeded, grantFor } from "./access.ts";
import {
  type FetchedAttachment,
  fetchAttachments,
  keepAttachments,
  releaseOnRollback,
} from "./attachments.ts";
import { caseIn } from "./operations.ts";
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
  await runAs(deps, caller, "search-context", (ctx) =>
    caseIn(ctx, input.project_id, input.case_id),
  );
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

interface Hit {
  kind: "policy" | "decision" | "evidence" | "case";
  id: string;
  title: string;
  excerpt: string | null;
  project_id: string | null;
  case_id: string | null;
  occurred_at: Date | null;
}

const MARK = "StartSel=<<, StopSel=>>, MaxWords=30, MinWords=12, ShortWord=2";
const unmarked = (s: string | null) =>
  s ? s.replace(/<<|>>/g, "").replace(/\s+/g, " ").trim().slice(0, 500) : null;

/**
 * OfRecord's own decision-critical content, as the caller reads it (the row policies decide), each
 * kind matched on its generated `search_vector` (packages/db, migrations 0110 and 0115; filtered after row security unless the match is marked leakproof):
 * the current text of policies, Decisions with their Requirement, Outcome, and reason, the text of
 * Evidence, and closed cases as precedent, each kind's best matches by rank.
 */
function searchRecords(ctx: Ctx, q: string): Promise<Hit[]> {
  const query = sql`websearch_to_tsquery('english', ${q})`;
  const per = RECORDS_PER_KIND;
  return rows<Hit>(
    ctx.tx,
    sql`(SELECT 'policy' AS kind, v.id, p.name AS title,
               ts_headline('english', v.text, ${query}, ${MARK}) AS excerpt,
               p.project_id, NULL::uuid AS case_id, v.effective_from::timestamptz AS occurred_at
          FROM policies p JOIN policy_versions v ON v.id = p.current_version_id
         WHERE v.search_vector @@ ${query}
         ORDER BY ts_rank(v.search_vector, ${query}) DESC LIMIT ${per})
        UNION ALL
        (SELECT 'decision', d.id, d.requirement_name_snapshot || ': ' || d.outcome,
               ts_headline('english', coalesce(d.rationale, d.outcome), ${query}, ${MARK}),
               d.project_id, d.case_id, d.created_at
          FROM decisions d
         WHERE d.search_vector @@ ${query}
         ORDER BY d.created_at DESC LIMIT ${per})
        UNION ALL
        (SELECT 'evidence', e.id, doc.name,
               ts_headline('english', left(r.content, 200000), ${query}, ${MARK}),
               e.project_id, e.case_id, e.created_at
          FROM evidence e
          JOIN documents doc ON doc.id = e.document_id
          JOIN renditions r ON r.document_version_id = e.document_version_id
         WHERE r.search_vector @@ ${query}
         ORDER BY e.created_at DESC LIMIT ${per})
        UNION ALL
        (SELECT 'case', c.id, 'Case ' || c.number || ': ' || c.title,
               c.final_state, c.project_id, c.id, c.ended_at
          FROM cases c
         WHERE c.final_state IS NOT NULL AND c.search_vector @@ ${query}
         ORDER BY c.ended_at DESC LIMIT ${per})`,
  );
}

const citeKind = {
  policy: "policy_version",
  decision: "decision",
  evidence: "evidence",
  case: "case",
} as const;

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

const searchContext = implement(contracts.searchContext, {
  scope: "project",
  prepare: (deps, caller, input) => federate(deps, caller, input),
  async handler(ctx, input, prepared) {
    await caseIn(ctx, input.project_id, input.case_id);
    const fed = prepared as Federated;
    for (const a of fed.asked) await a.kept(ctx);
    const records = input.within === "connected" ? [] : await searchRecords(ctx, input.q);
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
      leads: fed.asked.flatMap((a) =>
        a.leads.map((l) => ({
          provider: a.provider,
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
      ),
      records: records.map((r) => ({
        kind: r.kind,
        id: r.id,
        title: r.title,
        excerpt: unmarked(r.excerpt),
        project_id: r.project_id,
        case_id: r.case_id,
        occurred_at: iso(r.occurred_at),
        cite: { target_kind: citeKind[r.kind], target_id: r.id },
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
  await runAs(deps, caller, "attach-lead", (ctx) => caseIn(ctx, input.project_id, input.case_id));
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
    await caseIn(ctx, input.project_id, input.case_id);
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
