import { caseMailboxAddress } from "@ofrecord/engine";
import {
  type ContextAccess,
  type ContextCandidate,
  type ContextSourcePort,
  isPortError,
} from "@ofrecord/ports";
import { type ContextSource, contextSourceWords } from "@ofrecord/schemas/context";
import * as contracts from "@ofrecord/schemas/contracts/context";
import { sql } from "drizzle-orm";
import { notFound, refused } from "../errors.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { caseIn } from "../projects.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext, ServiceDeps } from "../registry/definition.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { accessFor, accountNeeded, type PreparedAccess } from "./access.ts";
import { type FetchedAttachment, fetchAttachments, keepAttachments } from "./attachments.ts";
import { caseMailboxOf } from "./mailbox.ts";
import {
  type ContextRow,
  confirmTie,
  contextItemOf,
  contextOfCases,
  contextText,
  isSuggestion,
  recordContext,
  unlinkTie,
} from "./store.ts";

/**
 * A Case's context (ADR 0014, section 7; docs/api-surface.md, Context). Every write is soft: a link
 * decides nothing and takes no Case lock.
 */
type Ctx = OperationContext;

const appOf = (source: string) => contextSourceWords[source as ContextSource] ?? source;

/** The item one live tie gives on the Case, as the session reads it. */
async function itemOn(ctx: Ctx, caseId: string, id: string) {
  const [found] = await contextOfCases(ctx, [caseId], sql`x.id = ${id}`);
  if (!found) throw notFound("That was not found on this case.");
  return found;
}

/** The Case's own address at the Case mailbox, when the Organization has one. */
async function mailboxOfCase(ctx: Ctx, caseId: string): Promise<string | null> {
  const mailbox = await caseMailboxOf(ctx.tx);
  if (!mailbox) return null;
  const [found] = await rows<{ slug: string; number: number; mailbox_token: string }>(
    ctx.tx,
    sql`SELECT p.slug, c.number, c.mailbox_token FROM cases c JOIN projects p ON p.id = c.project_id WHERE c.id = ${caseId}`,
  );
  return found ? caseMailboxAddress(mailbox, found.slug, found.number, found.mailbox_token) : null;
}

const listCaseContext = implement(contracts.listCaseContext, {
  scope: "project",
  async handler(ctx, input) {
    await caseIn(ctx.tx, input);
    // What is linked pages, newest first; the suggestions and the mailbox come on the first page.
    const linked = await pagedRowsBy<ContextRow>(
      ctx.tx,
      input,
      {
        name: contracts.listCaseContext.name,
        direction: "desc",
        keys: [instantKey(sql`x.occurred_at`), idKey(sql`x.id`)],
      },
      (p) =>
        sql`SELECT x.*${p.keys} FROM case_context x
             WHERE x.case_id = ${input.case_id} AND x.unlinked_at IS NULL
               AND NOT (x.linked_by = 'suggestion' AND x.confirmed_at IS NULL) AND ${p.after}
             ${p.tail}`,
    );
    const first = input.cursor === undefined;
    return {
      items: linked.items.map(contextItemOf),
      next_cursor: linked.next_cursor,
      suggestions: first
        ? (await contextOfCases(ctx, [input.case_id])).filter(isSuggestion).map(contextItemOf)
        : null,
      mailbox: first ? await mailboxOfCase(ctx, input.case_id) : null,
    };
  },
});

const getContextItem = implement(contracts.getContextItem, {
  scope: "project",
  async handler(ctx, input) {
    await caseIn(ctx.tx, input);
    const row = await itemOn(ctx, input.case_id, input.context_item_id);
    if (row.origin !== "context_item") throw notFound("That was not found on this case.");
    return { ...contextItemOf(row), text: await contextText(ctx, row.id) };
  },
});

interface Resolved {
  port: ContextSourcePort;
  candidate: ContextCandidate;
  prepared: PreparedAccess;
  files: FetchedAttachment[];
}

/** An app's refusal of a pasted link, as the person reads it; any other error as it is. */
function refusalOf(port: ContextSourcePort, error: unknown, access?: ContextAccess): unknown {
  if (isPortError(error, "not_consented") || isPortError(error, "access_revoked"))
    return accountNeeded(port, error, access);
  if (port.checksMember && isPortError(error, "forbidden"))
    return refused({
      code: "context-link-unknown",
      message: `You are not in that ${appOf(port.source)} chat or channel, or it has not added OfRecord.`,
    });
  if (isPortError(error, "not_found"))
    return refused({
      code: "context-link-unknown",
      message: `${appOf(port.source)} has nothing at that link. Check it and paste it again.`,
    });
  if (isPortError(error, "forbidden"))
    return refused({
      code: "context-link-unknown",
      message: `Your connection to ${appOf(port.source)} cannot read that. Ask its owner to share it.`,
    });
  return error;
}

/**
 * Asks each listed app whether a pasted link is its own, before the transaction opens, so no lock
 * waits on an app: with the caller's own grant for an app that reads with one (their mailbox), or
 * the Organization's tenant for one the app reads itself. A mail's attachments are read and stored
 * then too. Refuses a link no app recognizes, one its app has no item for, and one of an app the
 * caller has not connected; a grant the provider ended is ended here too.
 */
async function resolveLink(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { project_id: string; case_id: string; url: string },
): Promise<Resolved> {
  const { url } = input;
  for (const port of Object.values(deps.ports.contextSources ?? {})) {
    const prepared = await accessFor(deps, caller, port);
    try {
      const candidate = await port.resolve({
        account: null,
        url,
        ...(prepared.access ? { access: prepared.access } : {}),
      });
      if (!candidate) continue;
      const files = await fetchAttachments(
        deps,
        (fn) => runAs(deps, caller, contracts.linkContext.name, fn),
        { port, access: prepared.access, projectId: input.project_id },
        candidate,
      );
      return { port, candidate, prepared, files };
    } catch (error) {
      if (isPortError(error, "access_revoked"))
        await runAs(deps, caller, "link-context", (ctx) => prepared.ended(ctx));
      throw refusalOf(port, error, prepared.access);
    }
  }
  throw refused({
    code: "context-link-unknown",
    message: "No connected app recognizes that link.",
  });
}

/**
 * What a person's link shows others: as asked; else, for mail from their own mailbox, its subject,
 * sender, and time alone, as Attio's "Subject and metadata" is its default; else everything.
 */
const visibilityOf = (port: ContextSourcePort, asked: "case" | "title_only" | undefined) =>
  asked ?? (port.signIn ? "title_only" : "case");

const linkContext = implement(contracts.linkContext, {
  scope: "project",
  prepare: (deps, caller, input) => resolveLink(deps, caller, input),
  async handler(ctx, input, prepared) {
    await caseIn(ctx.tx, input);
    const { port, candidate, prepared: access, files } = prepared as Resolved;
    await access.kept(ctx);
    const [recorded] = await recordContext(
      ctx,
      {
        projectId: input.project_id,
        caseIds: [input.case_id],
        source: port.source,
        kinds: port.kinds,
        connector: port.source,
        account: null,
        link: { by: "person" },
        visibility: visibilityOf(port, input.visibility),
      },
      [candidate],
    );
    await keepAttachments(ctx, input.project_id, port.source, files);
    if (!recorded) throw notFound("That was not found.");
    if (recorded.steps.get(input.case_id) === "already")
      throw refused({
        code: "context-already-linked",
        message: "That is already linked to this case.",
      });
    return contextItemOf(await itemOn(ctx, input.case_id, recorded.id));
  },
});

/** A connector's item tied to the Case, locked; a Meeting or Evidence is changed where it was added. */
async function tieOf(ctx: Ctx, caseId: string, itemId: string) {
  const [tie] = await rows<{ id: string; linked_by: string; confirmed_at: Date | null }>(
    ctx.tx,
    sql`SELECT cl.id, cl.linked_by, cl.confirmed_at FROM context_links cl
          JOIN context_items ci ON ci.id = cl.context_item_id
         WHERE cl.case_id = ${caseId} AND cl.context_item_id = ${itemId} AND cl.unlinked_at IS NULL
         FOR UPDATE OF cl`,
  );
  if (tie) return tie;
  const [elsewhere] = await contextOfCases(ctx, [caseId], sql`x.id = ${itemId}`);
  if (elsewhere)
    throw refused({
      code: "context-not-linked-here",
      message:
        elsewhere.origin === "meeting"
          ? "A meeting is removed from the case on its own page."
          : "A document is removed from the case where it was added, as evidence.",
    });
  throw notFound("That was not found on this case.");
}

const confirmContext = implement(contracts.confirmContext, {
  scope: "project",
  async handler(ctx, input) {
    await caseIn(ctx.tx, input);
    const tie = await tieOf(ctx, input.case_id, input.context_item_id);
    await confirmTie(ctx, tie, {
      projectId: input.project_id,
      itemId: input.context_item_id,
      caseId: input.case_id,
    });
    return contextItemOf(await itemOn(ctx, input.case_id, input.context_item_id));
  },
});

const unlinkContext = implement(contracts.unlinkContext, {
  scope: "project",
  async handler(ctx, input) {
    await caseIn(ctx.tx, input);
    const tie = await tieOf(ctx, input.case_id, input.context_item_id);
    await unlinkTie(ctx, tie, {
      projectId: input.project_id,
      itemId: input.context_item_id,
      caseId: input.case_id,
    });
    return { id: input.context_item_id, deleted: true as const };
  },
});

export const contextOperations = [
  listCaseContext,
  getContextItem,
  linkContext,
  confirmContext,
  unlinkContext,
];
