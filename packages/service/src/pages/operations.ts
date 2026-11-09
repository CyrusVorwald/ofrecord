import { uuidv7 } from "@ofrecord/db/ids";
import { formatDateTime, mergeBlocks } from "@ofrecord/engine";
import type { Outline, PageDoc } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/pages";
import { sql } from "drizzle-orm";
import { loadCase } from "../cases/load-state.ts";
import { caseFacts } from "../cases/summary.ts";
import { idTaken, invalidFields, notFound, refused, ServiceError } from "../errors.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { caseIn } from "../projects.ts";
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

/**
 * The Outline a page starts from, of the Case's Process version (ADR 0016, section 7), and the
 * Meeting minutes record, which must be the Case's; refused at the field otherwise.
 */
async function startOf(
  ctx: OperationContext,
  caseId: string,
  input: { kind: string; outline_id?: string | undefined; meeting_id?: string | undefined },
): Promise<Outline | null> {
  if (input.meeting_id) {
    const [on] = await rows<{ n: number }>(
      ctx.tx,
      sql`SELECT count(*)::int AS n FROM meeting_cases WHERE meeting_id = ${input.meeting_id} AND case_id = ${caseId}`,
    );
    if (!on?.n || input.kind !== "minutes")
      throw invalidFields([
        { path: ["meeting_id"], message: "Minutes name a meeting of this case." },
      ]);
  }
  if (!input.outline_id) return null;
  const [found] = await rows<{ outlines: Outline[] | null }>(
    ctx.tx,
    sql`SELECT pv.definition->'outlines' AS outlines FROM cases c
          JOIN process_versions pv ON pv.id = c.process_version_id WHERE c.id = ${caseId}`,
  );
  const outline = found?.outlines?.find((o) => o.id === input.outline_id);
  if (!outline || outline.kind !== input.kind)
    throw invalidFields([
      { path: ["outline_id"], message: "This case's process has no such outline of this kind." },
    ]);
  return outline;
}

/**
 * A page started from an Outline (ADR 0016, section 7): its facts block, each fact the Outline
 * names as the Case holds it at the instant the page starts, then its sections' headings, each over
 * an empty paragraph.
 */
const skeleton = (
  outline: Outline,
  facts: { slug: string; label: string; value: string }[],
  at: Date,
): PageDoc => {
  const named = (outline.facts ?? []).flatMap((slug) => facts.filter((f) => f.slug === slug));
  const block: PageDoc["content"] = named.length
    ? [
        {
          type: "paragraph",
          attrs: {},
          content: [{ type: "text", text: `The case's facts as of ${formatDateTime(at)}:` }],
        },
        {
          type: "bulletList",
          attrs: {},
          content: named.map((f) => ({
            type: "listItem" as const,
            attrs: {},
            content: [
              {
                type: "paragraph" as const,
                attrs: {},
                content: [{ type: "text" as const, text: `${f.label}: ${f.value}` }],
              },
            ],
          })),
        },
      ]
    : [];
  return {
    type: "doc",
    content: [
      ...block,
      ...outline.sections.flatMap((s): PageDoc["content"] => [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: s.heading }] },
        { type: "paragraph", attrs: {} },
      ]),
    ],
  };
};

/** The Case's facts at `at`, as `get-case` names them, for an Outline's facts block. */
async function factsAt(ctx: OperationContext, caseId: string, projectId: string, at: Date) {
  const loaded = await loadCase(ctx, { caseId, projectId, asOf: at });
  const facts = await caseFacts(ctx.tx, loaded, at);
  // The value that titles the Case is left out of its facts; an Outline that names it still shows it.
  const titling = loaded.attributes.flatMap((a) => {
    const value = loaded.values[a.slug];
    return facts.some((f) => f.slug === a.slug) || typeof value !== "string" || !value
      ? []
      : [{ slug: a.slug, label: a.name, value }];
  });
  return [...facts, ...titling];
}

const createPage = implement(contracts.createPage, {
  scope: "project",
  async handler(ctx, input) {
    const c = await caseIn(ctx.tx, input);
    const outline = await startOf(ctx, c.id, input);
    const id = input.id ?? uuidv7();
    const inserted = await rows<{ id: string }>(
      ctx.tx,
      sql`INSERT INTO pages (id, organization_id, project_id, case_id, kind, title, outline_id, meeting_id, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${input.project_id}, ${c.id}, ${input.kind}, ${input.title},
            ${input.outline_id ?? null}, ${input.meeting_id ?? null}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT DO NOTHING RETURNING id`,
    );
    if (inserted.length === 0) throw idTaken();
    const page = { id, project_id: input.project_id, case_id: c.id };
    const first =
      input.content ??
      (outline
        ? skeleton(
            outline,
            outline.facts?.length ? await factsAt(ctx, c.id, input.project_id, ctx.now) : [],
            ctx.now,
          )
        : blank());
    const content = await contentToKeep(ctx.tx, first, null);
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
 * or, for a sent suggestion or a change put back (`merge`) made against an earlier revision, that
 * change merged onto the head block by block.
 */
async function contentOnHead(
  ctx: OperationContext,
  input: { page_id: string; base_revision_id: string; content: PageDoc; merge?: true | undefined },
  head: StoredRevision | null,
): Promise<{ content: PageDoc; sent: PageDoc }> {
  if (input.base_revision_id === head?.id || head === null) {
    const content = await contentToKeep(ctx.tx, input.content, head?.content ?? null);
    return { content, sent: content };
  }
  if (!ctx.draft && !input.merge) throw new ServiceError("conflict", CHANGED);
  const base = await loadRevision(ctx.tx, input.page_id, input.base_revision_id);
  const theirs = await contentToKeep(ctx.tx, input.content, base.content);
  const merged = mergeBlocks(base.content, head.content, theirs);
  if ("conflicts" in merged) {
    const parts = merged.conflicts.length === 1 ? "a part" : "parts";
    throw refused({
      code: "page-merge-conflict",
      message: ctx.draft
        ? `The writer changed ${parts} of the page this suggestion changes too. Discard it, or suggest again on the page as it is now.`
        : `The other writer changed ${parts} of the page you changed too.`,
    });
  }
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
    // Gone, or no longer the caller's to read: not found, as every read answers such a row.
    if (!found) throw notFound();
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
