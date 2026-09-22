import type { Actor } from "@ofrecord/engine";
import type { OperationContext } from "../registry/definition.ts";

/** The acting Actor as the engine sees it: its kind and the permissions it holds in the Project. */
export const actorFor = (ctx: OperationContext, projectId: string): Actor => ({
  id: ctx.actor.id,
  kind: ctx.actor.kind,
  permissions: [...ctx.permissions.project(projectId)],
});
