import type { Actor } from "@ofrecord/engine";
import type { OperationContext } from "../registry/definition.ts";

/**
 * The acting Actor as the engine sees it: its kind and the permissions it holds in the Project. An
 * Organization permission counts only from an Organization-wide grant, so a Role granted in one
 * Project never makes its holder an Organization owner, whom separation of duties lets past.
 */
export const actorFor = (ctx: OperationContext, projectId: string): Actor => ({
  id: ctx.actor.id,
  kind: ctx.actor.kind,
  permissions: [...ctx.permissions.project(projectId)].filter(
    (p) => !p.startsWith("org.") || ctx.permissions.organization.has(p),
  ),
});
