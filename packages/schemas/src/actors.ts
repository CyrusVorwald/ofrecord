/** Who acts, and on what ground (docs/tenancy-and-authorization.md, Actors; docs/case-model.md, Authority). */
export const actorKinds = [
  "member",
  "external_participant",
  "agent",
  "automation",
  "api_token",
  "system",
] as const;
export type ActorKind = (typeof actorKinds)[number];

/**
 * The authority a history entry or an action records. The stored values keep both of their forms as
 * written: a permission name for the data commands (`project.write`), and a short form for the rest,
 * naming the permission (`route`, `waive`, `assignments.manage`) or the ground (`eligibility`,
 * `assignee`, `system`).
 */
export const authorities = [
  "eligibility",
  "route",
  "waive",
  "assignments.manage",
  "assignee",
  "project.write",
  "system",
] as const;
export type Authority = (typeof authorities)[number];
