/** Who is acting, in which Organization, at what instant: what every row a write creates records. */
export interface Scope {
  organizationId: string;
  actorId: string;
  now: Date;
}

export const scopeOf = (ctx: {
  session: { organizationId: string };
  actor: { id: string };
  now: Date;
}): Scope => ({ organizationId: ctx.session.organizationId, actorId: ctx.actor.id, now: ctx.now });
