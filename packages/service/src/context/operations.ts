import { type ContextCandidate, type ContextSourcePort, isPortError } from "@ofrecord/ports";
import { type ContextSource, contextSourceWords } from "@ofrecord/schemas/context";
import * as contracts from "@ofrecord/schemas/contracts/context";
import { sql } from "drizzle-orm";
import { notFound, refused } from "../errors.ts";
import type { ServiceDeps } from "../registry/definition.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import {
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

async function caseIn(ctx: Ctx, projectId: string, caseId: string) {
  const [found] = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM cases WHERE id = ${caseId} AND project_id = ${projectId}`,
  );
  if (!found) throw notFound("That case was not found.");
}

const appOf = (source: string) => contextSourceWords[source as ContextSource] ?? source;

/** The item one live tie gives on the Case, as the session reads it. */
async function itemOn(ctx: Ctx, caseId: string, id: string) {
  const [found] = await contextOfCases(ctx, [caseId], sql`x.id = ${id}`);
  if (!found) throw notFound("That was not found on this case.");
  return found;
}

const listCaseContext = implement(contracts.listCaseContext, {
  scope: "project",
  async handler(ctx, input) {
    await caseIn(ctx, input.project_id, input.case_id);
    const all = await contextOfCases(ctx, [input.case_id]);
    return {
      items: all.filter((r) => !isSuggestion(r)).map(contextItemOf),
      suggestions: all.filter(isSuggestion).map(contextItemOf),
    };
  },
});

const getContextItem = implement(contracts.getContextItem, {
  scope: "project",
  async handler(ctx, input) {
    await caseIn(ctx, input.project_id, input.case_id);
    const row = await itemOn(ctx, input.case_id, input.context_item_id);
    if (row.origin !== "context_item") throw notFound("That was not found on this case.");
    return { ...contextItemOf(row), text: await contextText(ctx, row.id) };
  },
});

interface Resolved {
  port: ContextSourcePort;
  candidate: ContextCandidate;
}

/**
 * Asks each listed app whether a pasted link is its own, before the transaction opens, so no lock
 * waits on an app. Refuses a link no app recognizes, or one its app has no item for.
 */
async function resolveLink(deps: ServiceDeps, url: string): Promise<Resolved> {
  for (const port of Object.values(deps.ports.contextSources ?? {})) {
    try {
      const candidate = await port.resolve({ account: null, url });
      if (candidate) return { port, candidate };
    } catch (error) {
      if (isPortError(error, "not_found"))
        throw refused({
          code: "context-link-unknown",
          message: `${appOf(port.source)} has nothing at that link. Check it and paste it again.`,
        });
      if (isPortError(error, "forbidden"))
        throw refused({
          code: "context-link-unknown",
          message: `Your connection to ${appOf(port.source)} cannot read that. Ask its owner to share it.`,
        });
      throw error;
    }
  }
  throw refused({
    code: "context-link-unknown",
    message: "No connected app recognizes that link.",
  });
}

const linkContext = implement(contracts.linkContext, {
  scope: "project",
  prepare: (deps, _caller, input) => resolveLink(deps, input.url),
  async handler(ctx, input, prepared) {
    await caseIn(ctx, input.project_id, input.case_id);
    const { port, candidate } = prepared as Resolved;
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
        ...(input.visibility ? { visibility: input.visibility } : {}),
      },
      [candidate],
    );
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
    await caseIn(ctx, input.project_id, input.case_id);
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
    await caseIn(ctx, input.project_id, input.case_id);
    const tie = await tieOf(ctx, input.case_id, input.context_item_id);
    await unlinkTie(ctx, tie, {
      projectId: input.project_id,
      itemId: input.context_item_id,
      caseId: input.case_id,
    });
    return { context_item_id: input.context_item_id, unlinked_at: ctx.now.toISOString() };
  },
});

export const contextOperations = [
  listCaseContext,
  getContextItem,
  linkContext,
  confirmContext,
  unlinkContext,
];
