import type { OutboundEvent } from "./events.ts";

/** Who is acting, in which Organization, at what instant: what every row a write creates records. */
export interface Scope {
  organizationId: string;
  actorId: string;
  now: Date;
  /**
   * Queues events for the operation's transaction to write last, when the work runs in one
   * (`ctx.emit`); without it, work that must announce a change writes its events itself.
   */
  emit?: (events: readonly OutboundEvent[]) => void;
}

export const scopeOf = (ctx: {
  session: { organizationId: string };
  actor: { id: string };
  now: Date;
  emit?: (events: readonly OutboundEvent[]) => void;
}): Scope => ({
  organizationId: ctx.session.organizationId,
  actorId: ctx.actor.id,
  now: ctx.now,
  ...(ctx.emit ? { emit: ctx.emit } : {}),
});
