import type { ActorKind, PermissionDecision } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/pages";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { insertDraft } from "../drafts/store.ts";
import { invalidFields, refused } from "../errors.ts";
import type { OperationContext } from "../registry/definition.ts";
import { exactlyOne } from "../session/index.ts";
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
 * `save-page-revision` for the writer, made through the Drafts store as every Draft is, the
 * suggester named as its creator; the writer sends or discards it, and sent, its text is credited
 * to the suggester.
 */

/** What decided that a suggestion is a Draft: no rule, the page's one writer. */
const decision: PermissionDecision = {
  effect: "draft",
  why: ["suggestion"],
  rule: { kind: "builtin", layer: "builtin", id: "suggestion", version: 1, effect: "draft" },
  matched: [],
};

type Input = z.output<typeof contracts.suggestPageEdit.input>;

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
  const owner = await exactlyOne<{ id: string; kind: ActorKind; displayName: string }>(
    ctx.tx,
    sql`SELECT id, kind, display_name AS "displayName" FROM actors WHERE id = ${writer}`,
    "writer",
  );
  const draft = await insertDraft(
    ctx,
    {
      operation: contracts.savePageRevision.name,
      input: { ...input, content },
      why: decision.why,
      decision,
      confirmation: contracts.savePageRevision.confirmation,
      changes: [],
      provenance: [],
    },
    owner,
  );
  ctx.emit([pageEvent(page, "suggested")]);
  return { draft_id: draft.id, writer_actor_id: writer };
}
