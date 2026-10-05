import { uuidv7 } from "@ofrecord/db/ids";
import type { CommentRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import type { z } from "zod";
import type { ResolvedLink } from "../auth/magic-links.ts";
import { createComment } from "../comments/index.ts";
import { invalidFields } from "../errors.ts";
import type { CallerContext, ServiceDeps } from "../registry/definition.ts";
import { runAs } from "../registry/execute.ts";
import { checkEmailLink } from "./attach.ts";

export async function emailComment(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: { signedInAs?: string; body: string },
): Promise<z.output<typeof CommentRow>> {
  const caller: CallerContext = { session: link.session, actor: link.actor, channel: "email" };
  return runAs(executor, caller, "email-comment", async (ctx) => {
    await checkEmailLink(ctx, executor, link, input.signedInAs);
    const parsed = contracts.createComment.input.safeParse({
      id: uuidv7(),
      case_id: link.caseId,
      body: input.body,
    });
    if (!parsed.success) {
      throw invalidFields(
        parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
      );
    }
    return createComment.handler(ctx, parsed.data);
  });
}
