import { uuidv7 } from "@ofrecord/db/ids";
import { mergeBlocks } from "@ofrecord/engine";
import type { PageDoc } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/pages";
import { sql } from "drizzle-orm";
import { caseIn } from "../cases/rows.ts";
import { idTaken, invalidFields, refused, ServiceError } from "../errors.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { freezeHandler } from "./freeze.ts";
import { unlinkedMentions } from "./mentions.ts";
import { citedBy } from "./references.ts";
import {
  appendRevision,
  asPageRow,
  asRevisionRow,
  authorOf,
  contentToKeep,
  draftedSpans,
  loadPage,
  loadRevision,
  moveHead,
  pageDetail,
  pageEvent,
  pageSelect,
  refuseHeldPlace,
  revisionFor,
  revisionSelect,
  type StoredRevision,
  sameContent,
  writerNow,
} from "./store.ts";
import { suggestHandler } from "./suggest.ts";
import { caseTargets, resolveTargets, targetKey, targetWithText } from "./targets.ts";

/**
 * Pages on a Case (ADR 0016, section 4; docs/api-surface.md, Workspace and meetings): soft data,
 * saved revision by revision with no Case lock, one writer at a time, everyone else suggesting.
 */

const headOf = (ctx: OperationContext, page: { id: string; head_revision_id: string | null }) =>
  page.head_revision_id ? loadRevision(ctx.tx, page.id, page.head_revision_id) : null;

const CHANGED = "This page changed since you opened it. Read it again.";

/** A new page's first content: one empty paragraph, as an editor opens on. */
const blank = (): PageDoc => ({ type: "doc", content: [{ type: "paragraph", attrs: {} }] });

const createPage = implement(contracts.createPage, {
  scope: "project",
  async handler(ctx, input) {
    const c = await caseIn(ctx.tx, input);
    const id = input.id ?? uuidv7();
    const inserted = await rows<{ id: string }>(
      ctx.tx,
      sql`INSERT INTO pages (id, organization_id, project_id, case_id, kind, title, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${input.project_id}, ${c.id}, ${input.kind}, ${input.title}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT DO NOTHING RETURNING id`,
    );
    if (inserted.length === 0) throw idTaken();
    const page = { id, project_id: input.project_id, case_id: c.id };
    const content = await contentToKeep(ctx.tx, input.content ?? blank(), null);
    const head = await appendRevision(ctx, page, null, {
      content,
      author: await authorOf(ctx),
      baseRevisionId: null,
    });
    await moveHead(ctx, id, { headRevisionId: head });
    ctx.emit([pageEvent(page, "created")]);
    return pageDetail(ctx, { ...input, page_id: id });
  },
});

/**
 * The content a save keeps, and what the sent Draft's side of it reads: the caller's from the head,
 * or, for a sent suggestion made against an earlier revision, the suggestion merged onto the head
 * block by block.
 */
async function contentOnHead(
  ctx: OperationContext,
  input: { page_id: string; base_revision_id: string; content: PageDoc },
  head: StoredRevision | null,
): Promise<{ content: PageDoc; sent: PageDoc }> {
  if (input.base_revision_id === head?.id || head === null) {
    const content = await contentToKeep(ctx.tx, input.content, head?.content ?? null);
    return { content, sent: content };
  }
  if (!ctx.draft) throw new ServiceError("conflict", CHANGED);
  const base = await loadRevision(ctx.tx, input.page_id, input.base_revision_id);
  const theirs = await contentToKeep(ctx.tx, input.content, base.content);
  const merged = mergeBlocks(base.content, head.content, theirs);
  if ("conflicts" in merged)
    throw refused({
      code: "page-merge-conflict",
      message: `The writer changed ${merged.conflicts.length === 1 ? "a part" : "parts"} of the page this suggestion changes too. Discard it, or suggest again on the page as it is now.`,
    });
  return { content: merged.doc, sent: theirs };
}

const savePageRevision = implement(contracts.savePageRevision, {
  scope: "project",
  async handler(ctx, input) {
    const page = await loadPage(ctx.tx, input, true);
    await refuseHeldPlace(ctx, page);
    const head = await headOf(ctx, page);
    const { content, sent } = await contentOnHead(ctx, input, head);
    const titled = input.title !== undefined && input.title !== page.title;
    if (head && sameContent(head.content, content)) {
      await moveHead(ctx, page.id, { title: input.title });
      if (titled) ctx.emit([pageEvent(page, "saved")]);
      return pageDetail(ctx, input);
    }
    const id = await appendRevision(ctx, page, head, {
      content,
      author: await authorOf(ctx),
      baseRevisionId: input.base_revision_id,
      ...(ctx.draft
        ? {
            draftId: ctx.draft.id,
            spans: await draftedSpans(ctx, input.base_revision_id, head, sent, content),
          }
        : {}),
    });
    await moveHead(ctx, page.id, { headRevisionId: id, title: input.title });
    ctx.emit([pageEvent(page, "saved")]);
    return pageDetail(ctx, input);
  },
});

const takePageWriter = implement(contracts.takePageWriter, {
  scope: "project",
  async handler(ctx, input) {
    const page = await loadPage(ctx.tx, input, true);
    await refuseHeldPlace(ctx, page);
    await moveHead(ctx, page.id, {});
    if (writerNow(page, ctx.now) !== ctx.actor.id) ctx.emit([pageEvent(page, "writer")]);
    return pageDetail(ctx, input);
  },
});

const restorePageRevision = implement(contracts.restorePageRevision, {
  scope: "project",
  async handler(ctx, input) {
    const page = await loadPage(ctx.tx, input, true);
    await refuseHeldPlace(ctx, page);
    const head = await headOf(ctx, page);
    if (!head || input.base_revision_id !== head.id) throw new ServiceError("conflict", CHANGED);
    const restored = await loadRevision(ctx.tx, page.id, input.revision_id);
    if (sameContent(head.content, restored.content)) return pageDetail(ctx, input);
    const id = await appendRevision(ctx, page, head, {
      content: restored.content,
      author: await authorOf(ctx),
      baseRevisionId: head.id,
      restoredFromRevisionId: restored.id,
    });
    await moveHead(ctx, page.id, { headRevisionId: id });
    ctx.emit([pageEvent(page, "restored")]);
    return pageDetail(ctx, input);
  },
});

const listPages = implement(contracts.listPages, {
  scope: "project",
  async handler(ctx, input) {
    const c = await caseIn(ctx.tx, input);
    const found = await pagedRowsBy<Parameters<typeof asPageRow>[0]>(
      ctx.tx,
      input,
      { name: contracts.listPages.name, direction: "asc", keys: [idKey(sql`p.id`)] },
      (p) =>
        sql`${pageSelect} WHERE p.case_id = ${c.id} AND p.archived_at IS NULL AND ${p.after} ${p.tail}`,
    );
    return { ...found, items: found.items.map((row) => asPageRow(row, ctx.now)) };
  },
});

const getPage = implement(contracts.getPage, {
  scope: "project",
  handler: (ctx, input) => pageDetail(ctx, input),
});

const listPageRevisions = implement(contracts.listPageRevisions, {
  scope: "project",
  async handler(ctx, input) {
    const page = await loadPage(ctx.tx, input);
    const found = await pagedRowsBy<StoredRevision>(
      ctx.tx,
      input,
      { name: contracts.listPageRevisions.name, direction: "desc", keys: [idKey(sql`r.id`)] },
      (p) => sql`${revisionSelect} WHERE r.page_id = ${page.id} AND ${p.after} ${p.tail}`,
    );
    return { ...found, items: found.items.map(asRevisionRow) };
  },
});

const getPageRevision = implement(contracts.getPageRevision, {
  scope: "project",
  async handler(ctx, input) {
    const page = await loadPage(ctx.tx, input);
    return revisionFor(ctx.tx, await loadRevision(ctx.tx, page.id, input.revision_id));
  },
});

const listCitedBy = implement(contracts.listCitedBy, {
  scope: "handler",
  async handler(ctx, input) {
    // A target the caller cannot read lists nothing, as if it were not there.
    const found = await resolveTargets(ctx.tx, [{ ...input, target_block_id: null }]);
    if (
      input.target_kind !== "page_block" &&
      !found.has(targetKey({ ...input, target_block_id: null }))
    )
      return { items: [], next_cursor: null, total: input.cursor === undefined ? 0 : null };
    return citedBy(ctx.tx, input);
  },
});

const listReferenceTargets = implement(contracts.listReferenceTargets, {
  scope: "project",
  async handler(ctx, input) {
    const c = await caseIn(ctx.tx, input);
    return { items: await caseTargets(ctx.tx, c.id, input.project_id, input) };
  },
});

const getReferenceTarget = implement(contracts.getReferenceTarget, {
  scope: "project",
  async handler(ctx, input) {
    await caseIn(ctx.tx, input);
    const target = { ...input, target_block_id: null };
    const found = (await resolveTargets(ctx.tx, [target])).get(targetKey(target));
    if (!found) throw invalidFields([{ path: ["target_id"], message: "That was not found." }]);
    return targetWithText(found);
  },
});

const findUnlinkedMentions = implement(contracts.findUnlinkedMentions, {
  scope: "project",
  async handler(ctx, input) {
    const c = await caseIn(ctx.tx, input);
    return {
      items: await unlinkedMentions(
        ctx.tx,
        { caseId: c.id, projectId: input.project_id },
        input.blocks,
      ),
    };
  },
});

const freezePage = implement(contracts.freezePage, { scope: "project", handler: freezeHandler });

const suggestPageEdit = implement(contracts.suggestPageEdit, {
  scope: "project",
  handler: suggestHandler,
});

export const pageOperations = [
  listPages,
  getPage,
  listPageRevisions,
  getPageRevision,
  createPage,
  savePageRevision,
  takePageWriter,
  restorePageRevision,
  suggestPageEdit,
  freezePage,
  listCitedBy,
  listReferenceTargets,
  getReferenceTarget,
  findUnlinkedMentions,
];
