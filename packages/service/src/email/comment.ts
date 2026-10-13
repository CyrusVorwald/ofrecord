import type { CommentRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import type { z } from "zod";
import type { ResolvedLink } from "../auth/magic-links.ts";
import { createComment } from "../comments/index.ts";
import { invalidRequest, notPermitted, plainParse } from "../errors.ts";
import type { CallerContext, ServiceDeps } from "../registry/definition.ts";
import { runAs } from "../registry/execute.ts";
import { checkEmailLink } from "./add-evidence.ts";

export async function emailComment(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: { signedInAs?: string; body: string },
): Promise<z.output<typeof CommentRow>> {
  // Comments have no Requirement scope, so a participant's one channel is their Decision's reason (2).
  if (link.actor.kind === "external_participant") {
    throw notPermitted("Only people in the organization comment. Add a reason when you submit.");
  }
  const caller: CallerContext = { session: link.session, actor: link.actor, channel: "email" };
  return runAs(executor, caller, "email-comment", async (ctx) => {
    await checkEmailLink(ctx, executor, link, input.signedInAs);
    const parsed = contracts.createComment.input.safeParse(
      { case_id: link.caseId, body: input.body },
      plainParse,
    );
    if (!parsed.success) throw invalidRequest(parsed.error, contracts.createComment.input);
    return createComment.handler(ctx, parsed.data);
  });
}
