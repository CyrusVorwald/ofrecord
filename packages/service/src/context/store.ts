import { uuidFromKey, uuidv7 } from "@ofrecord/db/ids";
import {
  CONTEXT_LIMITS,
  candidateProblems,
  contextKey,
  excerptOf,
  type LinkStep,
  linkStep,
  mergeCandidates,
} from "@ofrecord/engine";
import { type ContextCandidate, mergeParts, threadParts, threadText } from "@ofrecord/ports";
import type {
  ContextKind,
  ContextLinkMode,
  ContextOrigin,
  ContextVisibility,
} from "@ofrecord/schemas/context";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { type SQL, sql } from "drizzle-orm";
import { type AuditKind, audit } from "../audit/log.ts";
import { caseNotFound, invalid } from "../errors.ts";
import type { OutboundEvent } from "../events.ts";
import { sha256Hex } from "../hash.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * The context item's one writer and its reads (ADR 0014, section 7; docs/data-model.md, Context).
 * Connector jobs, `link-context`, rules, and the demo all write through `recordContext`; the Case's
 * context is read through the view `case_context`, which maps Meetings and Evidence from document
 * sources onto the same shape without copying them.
 */

/** What the writer needs of its caller: an operation's context, or a job's session as the System. */
export type ContextWriter = Pick<
  OperationContext,
  "tx" | "session" | "actor" | "now" | "channel" | "emit"
>;

/**
 * What a Case's open Context tabs read again: one event per Case a write changed, read as the Case
 * (so only who reads it hears), naming the item and the change and none of its words.
 */
const contextEvent = (
  projectId: string,
  itemId: string,
  caseId: string,
  kind: Extract<AuditKind, `context.${string}`>,
): OutboundEvent => ({
  type: "context.changed",
  subjectId: itemId,
  projectId,
  caseId,
  payload: { context_item_id: itemId, change: kind.slice("context.".length) },
});

export interface ContextTarget {
  projectId: string;
  caseIds: readonly string[];
  source: string;
  kinds: readonly ContextKind[];
  /** The adapter that read it. */
  connector: string;
  account: string | null;
  link: { by: ContextLinkMode; rule?: string };
  visibility?: ContextVisibility;
}

export interface Recorded {
  id: string;
  /** What linking did on each Case. */
  steps: Map<string, LinkStep>;
}

/**
 * An item's id, derived from its key (the engine's `contextKey`, scoped to the Organization and
 * the Project; RFC 9562 version 8, from SHA-256): a second person's link
 * finds the item by computing it, without reading a row they may not read yet, and their tie then
 * shares it with their Case (DECISIONS.md, context items).
 */
export const contextItemId = (
  organizationId: string,
  projectId: string,
  source: string,
  externalId: string,
): string => uuidFromKey(`${organizationId}\n${projectId}\n${contextKey(source, externalId)}`);

interface Author {
  actorId: string | null;
  outside: boolean;
  partyId: string | null;
}

/**
 * Who wrote it, by exact address once its sender was authenticated: a Member of the Organization,
 * or an External Participant, who is outside and of their Party; anyone else as the connector said. The item is outside text when its
 * author is outside or the connector says any of its text is (a thread with an outside reply).
 */
async function authorOf(w: ContextWriter, c: ContextCandidate): Promise<Author> {
  // Mail whose sender no receiving server authenticated is anyone's to have written: no Member or
  // External Participant is credited, and it is outside text (static review SB-3).
  if (c.senderAuthenticated === false) return { actorId: null, outside: true, partyId: null };
  const address = c.author.address?.trim().toLowerCase() ?? null;
  const [known] = address
    ? await rows<{ actor_id: string; outside: boolean; party: string | null }>(
        w.tx,
        sql`SELECT m.actor_id, false AS outside, NULL::uuid AS party FROM members m
             WHERE lower(m.email) = ${address} AND m.status = 'active'
            UNION ALL
            SELECT ep.actor_id, true, ep.party_record_id FROM external_participants ep
             WHERE lower(ep.email) = ${address}
            LIMIT 1`,
      )
    : [];
  // A Member's thread is still outside text when the app says another wrote in it, as a reply from
  // another domain or a guest does.
  if (known)
    return { actorId: known.actor_id, outside: known.outside || c.outside, partyId: known.party };
  const given = c.partyId
    ? await rows<{ id: string }>(w.tx, sql`SELECT id FROM records WHERE id = ${c.partyId}`)
    : [];
  return { actorId: null, outside: c.outside, partyId: given[0]?.id ?? null };
}

const hashOf = (c: ContextCandidate) => sha256Hex(`${c.title}\n${c.text ?? ""}`);

/** Inserts the item when its key is new; its words change only by `refresh`. */
async function insertItem(
  w: ContextWriter,
  t: ContextTarget,
  id: string,
  c: ContextCandidate,
  a: Author,
) {
  await w.tx.execute(
    sql`INSERT INTO context_items (id, organization_id, project_id, source, kind, external_id, url, title,
          excerpt, body, content_hash, author_actor_id, author_name, author_address, author_party_id,
          occurred_at, outside, visibility, connector, source_account, fetched_at, created_at, created_by_actor_id)
        VALUES (${id}, ${w.session.organizationId}, ${t.projectId}, ${t.source}, ${c.kind}, ${c.externalId.trim()},
          ${c.url}, ${c.title.trim()}, ${excerptOf(excerptSource(c))}, ${c.text}, ${hashOf(c)}, ${a.actorId},
          ${c.author.name.trim()}, ${c.author.address}, ${a.partyId}, ${c.occurredAt}, ${a.outside},
          ${t.visibility ?? "case"}, ${t.connector}, ${t.account}, ${w.now}, ${w.now}, ${w.actor.id})
        ON CONFLICT DO NOTHING`,
  );
}

/** The words an item shows first: a thread's oldest message, else its text. */
const excerptSource = (c: ContextCandidate) => {
  const [first] = c.parts ? [...c.parts].sort((a, b) => byCodeUnit(a.at, b.at)) : [];
  return first ? first.text : c.text;
};

/**
 * A thread's messages merged with those the item holds, each once by its id (`mergeParts`), so a
 * read that sees fewer, such as the Case mailbox's copy of a thread a person linked whole, never
 * shortens it; its time is its newest message's.
 */
async function merged(
  w: ContextWriter,
  id: string,
  c: ContextCandidate,
): Promise<ContextCandidate> {
  if (!c.parts) return c;
  const [stored] = await rows<{ body: string | null }>(
    w.tx,
    sql`SELECT body FROM context_items WHERE id = ${id}`,
  );
  const parts = mergeParts(threadParts(stored?.body ?? null), c.parts);
  const newest = parts.reduce((at, p) => (p.at > at ? p.at : at), "");
  return {
    ...c,
    parts,
    text: threadText(parts).slice(0, CONTEXT_LIMITS.text),
    occurredAt: newest ? new Date(newest) : c.occurredAt,
  };
}

/**
 * Its words as its app has them now, written only when they changed. Its outside mark is raised when
 * the new read is outside text, as a thread a vendor has since replied to is, and never lowered: the
 * words read before stay outside text wherever they were quoted (ADR 0013, section 8).
 */
async function refresh(w: ContextWriter, id: string, c: ContextCandidate, outside: boolean) {
  const hash = hashOf(c);
  await w.tx.execute(
    sql`UPDATE context_items SET title = ${c.title.trim()}, excerpt = ${excerptOf(excerptSource(c))}, body = ${c.text},
          url = ${c.url}, occurred_at = ${c.occurredAt}, content_hash = ${hash}, fetched_at = ${w.now}, gone_at = NULL,
          outside = outside OR ${outside}
         WHERE id = ${id} AND (content_hash <> ${hash} OR gone_at IS NOT NULL OR (${outside} AND NOT outside))`,
  );
}

interface LinkRow {
  id: string;
  linked_by: ContextLinkMode;
  unlinked_at: Date | null;
}

const auditKind = {
  person: "context.linked",
  rule: "context.linked",
  suggestion: "context.suggested",
} as const;

interface Tie {
  w: ContextWriter;
  t: ContextTarget;
  itemId: string;
  caseId: string;
  found: LinkRow | undefined;
}

const ruleOf = (t: ContextTarget) => (t.link.by === "person" ? null : (t.link.rule ?? null));

/** A person taking a suggestion: the tie keeps when it was suggested and says when it was taken. */
const confirms = ({ t, found }: Tie, step: LinkStep) =>
  step === "raise" && found?.linked_by === "suggestion" && t.link.by === "person";

async function writeTie(x: Tie, step: LinkStep) {
  const { w, t } = x;
  if (step === "insert") {
    await w.tx.execute(
      sql`INSERT INTO context_links (id, organization_id, project_id, context_item_id, case_id, linked_by, rule,
            linked_by_actor_id, linked_at, created_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${w.session.organizationId}, ${t.projectId}, ${x.itemId}, ${x.caseId},
            ${t.link.by}, ${ruleOf(t)}, ${w.actor.id}, ${w.now}, ${w.now}, ${w.actor.id})`,
    );
    return;
  }
  const confirmed = confirms(x, step);
  await w.tx.execute(
    sql`UPDATE context_links SET linked_by = ${t.link.by}, rule = ${ruleOf(t)}, linked_by_actor_id = ${w.actor.id},
          linked_at = ${confirmed ? sql`linked_at` : w.now}, confirmed_at = ${confirmed ? w.now : null},
          unlinked_at = NULL, unlinked_by_actor_id = NULL
         WHERE id = ${x.found?.id}`,
  );
}

/** Applies `linkStep` to one Case's tie, and audits what it changed. */
async function tie(w: ContextWriter, t: ContextTarget, itemId: string, caseId: string) {
  const [found] = await rows<LinkRow>(
    w.tx,
    sql`SELECT id, linked_by, unlinked_at FROM context_links WHERE context_item_id = ${itemId} AND case_id = ${caseId} FOR UPDATE`,
  );
  const x: Tie = { w, t, itemId, caseId, found };
  const step = linkStep(
    found && { by: found.linked_by, unlinked: found.unlinked_at !== null },
    t.link.by,
  );
  if (step === "already" || step === "keep") return step;
  await writeTie(x, step);
  const rule = ruleOf(t);
  const kind = confirms(x, step) ? "context.confirmed" : auditKind[t.link.by];
  w.emit([contextEvent(t.projectId, itemId, caseId, kind)]);
  await audit(w.tx, scopeOf(w), {
    kind,
    actorId: w.actor.id,
    channel: w.channel,
    subjectKind: "context_item",
    subjectId: itemId,
    detail: { case_id: caseId, by: t.link.by, step, ...(rule ? { rule } : {}) },
  });
  return step;
}

/**
 * Writes what a connector read and ties it to Cases (the one writer). Checks each candidate, keeps
 * one item per key, resolves its author, refreshes its words when they changed, and applies
 * `linkStep` per Case: a person's link is never lowered, a dismissed suggestion is never suggested
 * again. Soft data: no Case lock.
 */
export async function recordContext(
  w: ContextWriter,
  t: ContextTarget,
  candidates: readonly ContextCandidate[],
): Promise<Recorded[]> {
  const issues = candidates.flatMap((c, i) =>
    candidateProblems(c, t.kinds).map((p) => ({
      path: ["items", i, ...p.path.split(".")],
      message: p.message,
    })),
  );
  if (issues.length) throw invalid("That item cannot be linked as it is.", issues);
  const readable = await rows<{ id: string }>(
    w.tx,
    sql`SELECT id FROM cases WHERE id = ANY(${uuidArray([...t.caseIds])}) AND project_id = ${t.projectId}`,
  );
  if (readable.length !== new Set(t.caseIds).size) throw caseNotFound();
  const recorded: Recorded[] = [];
  for (const c of mergeCandidates(t.source, candidates)) {
    const id = contextItemId(w.session.organizationId, t.projectId, t.source, c.externalId);
    const author = await authorOf(w, c);
    await insertItem(w, t, id, c, author);
    const steps = new Map<string, LinkStep>();
    for (const caseId of t.caseIds) steps.set(caseId, await tie(w, t, id, caseId));
    await refresh(w, id, await merged(w, id, c), author.outside);
    recorded.push({ id, steps });
  }
  return recorded;
}

/** A tie as `confirm-context` and `unlink-context` found it, locked. */
export interface FoundTie {
  id: string;
  linked_by: string;
  confirmed_at: Date | null;
}

const pending = (tie: FoundTie) => tie.linked_by === "suggestion" && tie.confirmed_at === null;

/** Audits a change to a tie and tells the Case's readers. */
const auditTie = (
  w: ContextWriter,
  projectId: string,
  kind: Extract<AuditKind, `context.${string}`>,
  itemId: string,
  caseId: string,
) => {
  w.emit([contextEvent(projectId, itemId, caseId, kind)]);
  return audit(w.tx, scopeOf(w), {
    kind,
    actorId: w.actor.id,
    channel: w.channel,
    subjectKind: "context_item",
    subjectId: itemId,
    detail: { case_id: caseId },
  });
};

/** A person takes a suggestion: it becomes their link, keeping when it was suggested. */
export async function confirmTie(
  w: ContextWriter,
  tie: FoundTie,
  at: { projectId: string; itemId: string; caseId: string },
) {
  if (!pending(tie)) return;
  await w.tx.execute(
    sql`UPDATE context_links SET linked_by = 'person', rule = NULL, linked_by_actor_id = ${w.actor.id},
          confirmed_at = ${w.now} WHERE id = ${tie.id}`,
  );
  await auditTie(w, at.projectId, "context.confirmed", at.itemId, at.caseId);
}

/** Unlinks an item from a Case, or dismisses a suggestion; the tie's row is kept, with who and when. */
export async function unlinkTie(
  w: ContextWriter,
  tie: FoundTie,
  at: { projectId: string; itemId: string; caseId: string },
) {
  await w.tx.execute(
    sql`UPDATE context_links SET unlinked_at = ${w.now}, unlinked_by_actor_id = ${w.actor.id}
         WHERE id = ${tie.id}`,
  );
  await auditTie(
    w,
    at.projectId,
    pending(tie) ? "context.dismissed" : "context.unlinked",
    at.itemId,
    at.caseId,
  );
}

/** A row of `case_context`, as SQL answers it. */
export interface ContextRow {
  id: string;
  origin: ContextOrigin;
  case_id: string;
  source: string;
  kind: ContextKind;
  external_id: string | null;
  url: string | null;
  title: string;
  excerpt: string | null;
  author_actor_id: string | null;
  author_name: string;
  author_address: string | null;
  author_party_id: string | null;
  occurred_at: Date;
  outside: boolean;
  visibility: ContextVisibility;
  gone_at: Date | null;
  linked_by: ContextLinkMode;
  rule: string | null;
  linked_by_actor_id: string;
  linked_at: Date;
  confirmed_at: Date | null;
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

/** A row as the API answers it. */
export function contextItemOf(r: ContextRow) {
  return {
    id: r.id,
    origin: r.origin,
    case_id: r.case_id,
    source: r.source,
    kind: r.kind,
    external_id: r.external_id,
    url: r.url,
    title: r.title,
    excerpt: r.excerpt,
    author: {
      actor_id: r.author_actor_id,
      name: r.author_name,
      address: r.author_address,
      party_id: r.author_party_id,
    },
    occurred_at: iso(r.occurred_at) as string,
    outside: r.outside,
    visibility: r.visibility,
    gone_at: iso(r.gone_at),
    linked: {
      by: r.linked_by,
      rule: r.rule,
      actor_id: r.linked_by_actor_id,
      at: iso(r.linked_at) as string,
      confirmed_at: iso(r.confirmed_at),
    },
    cite:
      r.origin === "meeting"
        ? null
        : {
            target_kind:
              r.origin === "evidence" ? ("evidence" as const) : ("context_item" as const),
            target_id: r.id,
          },
  };
}

/** Whether a row is a suggestion no one has taken yet. */
export const isSuggestion = (r: Pick<ContextRow, "linked_by" | "confirmed_at">) =>
  r.linked_by === "suggestion" && r.confirmed_at === null;

/**
 * The live context of the Cases, as the session reads it, newest first; `where` narrows it. The one
 * read every consumer uses: the Context tab, the assistant, references' picker, the case brief.
 */
export const contextOfCases = (
  w: Pick<ContextWriter, "tx">,
  caseIds: readonly string[],
  where: SQL = sql`true`,
) =>
  rows<ContextRow>(
    w.tx,
    sql`SELECT * FROM case_context x
         WHERE x.case_id = ANY(${uuidArray([...caseIds])}) AND x.unlinked_at IS NULL AND ${where}
         ORDER BY x.occurred_at DESC, x.id`,
  );

/**
 * A context item's text as the session may read it: its linker's always, anyone else's unless it
 * shows its title alone (`title_only`). Null for an item the session cannot read.
 */
export async function contextText(
  w: Pick<ContextWriter, "tx" | "actor">,
  id: string,
): Promise<string | null> {
  const [found] = await rows<{ body: string | null }>(
    w.tx,
    sql`SELECT CASE WHEN visibility = 'title_only' AND created_by_actor_id <> ${w.actor.id} THEN NULL ELSE body END AS body
          FROM context_items WHERE id = ${id}`,
  );
  return found?.body ?? null;
}
