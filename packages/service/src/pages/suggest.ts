import { uuidv7 } from "@ofrecord/db/ids";
import type { PermissionDecision } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/pages";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import { inputHashOf } from "../drafts/store.ts";
import { invalidFields, refused } from "../errors.ts";
import { asActor } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb, textArray } from "../sql.ts";
import {
  contentToKeep,
  loadPage,
  loadRevision,
  pageEvent,
  sameContent,
  writerNow,
} from "./store.ts";

/**
 * A suggestion to a page someone else is writing (ADR 0016, section 4): a Draft of
 * `save-page-revision` for the writer, who sends or discards it, made by the suggester. A Draft is
 * its owner's alone, so it is written under the writer's binding, naming the suggester as its
 * creator; sent, its text is credited to the suggester.
 */

/** What decided that a suggestion is a Draft: no rule, the page's one writer. */
const decision: PermissionDecision = {
  effect: "draft",
  why: ["suggestion"],
  rule: { kind: "builtin", layer: "builtin", id: "suggestion", version: 1, effect: "draft" },
  matched: [],
};

type Input = z.output<typeof contracts.suggestPageEdit.input>;

async function insertSuggestion(
  tx: Tx,
  ctx: OperationContext,
  draft: { input: Input; writer: string; caseVersion: number | null },
): Promise<string> {
  const id = uuidv7();
  const hash = inputHashOf(contracts.savePageRevision.name, draft.input);
  const inserted = await rows<{ id: string }>(
    tx,
    sql`INSERT INTO drafts (id, organization_id, project_id, case_id, owner_actor_id, operation, input, input_hash, provenance, base_version,
          drafted_via, why, decision, confirmation, changes, status, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${draft.input.project_id}, ${draft.input.case_id}, ${draft.writer},
          ${contracts.savePageRevision.name}, ${jsonb(draft.input)}, ${hash}, '[]'::jsonb, ${draft.caseVersion},
          ${ctx.channel}, ${textArray(decision.why)}, ${jsonb(decision)}, ${contracts.savePageRevision.confirmation},
          '{}'::text[], 'open', ${ctx.actor.id})
        ON CONFLICT (organization_id, owner_actor_id, drafted_via, operation, input_hash) WHERE status = 'open' DO NOTHING
        RETURNING id`,
  );
  if (inserted.length === 0) {
    // The same suggestion, still open, is answered with itself.
    const open = await one<{ id: string }>(
      tx,
      sql`SELECT id FROM drafts WHERE owner_actor_id = ${draft.writer} AND status = 'open' AND input_hash = ${hash}
            AND operation = ${contracts.savePageRevision.name}`,
    );
    return open?.id ?? id;
  }
  await tx.execute(
    sql`INSERT INTO draft_events (id, organization_id, draft_id, kind, actor_id, channel, detail, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${id}, 'made', ${draft.writer}, ${ctx.channel},
          ${jsonb({ suggested_by: ctx.actor.id })}, ${ctx.actor.id})`,
  );
  return id;
}

export async function suggestHandler(ctx: OperationContext, input: Input) {
  const page = await loadPage(ctx.tx, input);
  const writer = writerNow(page, ctx.now);
  if (writer === null)
    throw refused({
      code: "page-no-writer",
      message: "Nobody is editing this page now. Edit it yourself.",
    });
  if (writer === ctx.actor.id)
    throw invalidFields([
      { path: ["page_id"], message: "You are editing this page. Save your change instead." },
    ]);
  const base = await loadRevision(ctx.tx, page.id, input.base_revision_id);
  const content = await contentToKeep(ctx.tx, input.content, base.content);
  if (sameContent(base.content, content))
    throw invalidFields([{ path: ["content"], message: "This suggestion changes nothing." }]);
  const version = await one<{ version: number }>(
    ctx.tx,
    sql`SELECT version::int AS version FROM cases WHERE id = ${page.case_id}`,
  );
  const draftId = await asActor(ctx.tx, writer, (tx) =>
    insertSuggestion(tx, ctx, {
      input: { ...input, content },
      writer,
      caseVersion: version?.version ?? null,
    }),
  );
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "draft.made",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "draft",
    subjectId: draftId,
    detail: { operation: contracts.savePageRevision.name, why: decision.why, page_id: page.id },
  });
  ctx.emit([
    {
      type: "draft.changed",
      subjectId: draftId,
      projectId: page.project_id,
      caseId: page.case_id,
      payload: { draft_id: draftId, change: "made" },
    },
    pageEvent(page, "suggested"),
  ]);
  return { draft_id: draftId, writer_actor_id: writer };
}
