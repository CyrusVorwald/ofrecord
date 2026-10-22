import { sql } from "drizzle-orm";
import { date, foreignKey, index, integer, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { archivedAt, createdAt, id, searchVector, updatedAt } from "./columns.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

export const policies = pgTable(
  "policies",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    citation: text("citation"),
    currentVersionId: uuid("current_version_id"),
    archivedAt: archivedAt(),
    /** Who archived it, with `archived_at`; null while it is not (wave 7, AU-4). */
    archivedByActorId: uuid("archived_by_actor_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("policies", t);
    return [
      ...c.scoped(),
      c.ref(t.currentVersionId, (): Scoped => policyVersions),
      c.actor(t.archivedByActorId, "archived_by"),
      unique("policies_scope_slug_unique")
        .on(t.organizationId, t.projectId, t.slug)
        .nullsNotDistinct(),
    ];
  },
);

export const policyVersions = pgTable(
  "policy_versions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    policyId: uuid("policy_id").notNull(),
    versionNumber: integer("version_number").notNull(),
    text: text("text").notNull(),
    effectiveFrom: date("effective_from").notNull(),
    effectiveUntil: date("effective_until"),
    sourceUrl: text("source_url"),
    /** Its text's words for search (wave 6, slice K2). */
    searchVector: searchVector(sql`text`),
    /** The earlier version this one was restored from, whose text it copies (wave 7, AU-3); null otherwise. */
    restoredFromVersionId: uuid("restored_from_version_id"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("policy_versions", t);
    return [
      ...c.scoped(),
      c.ref(t.policyId, (): Scoped => policies),
      // A version is restored only from another of the same policy (wave 7, AU-3).
      c.unique(t.policyId, t.id),
      foreignKey({
        name: "policy_versions_restored_from_fk",
        columns: [t.policyId, t.restoredFromVersionId],
        foreignColumns: [t.policyId, t.id],
      }),
      c.unique(t.policyId, t.versionNumber),
      index("policy_versions_project_search_idx").using("gin", t.projectId, t.searchVector),
      c.check(
        "effective_range",
        sql`${t.effectiveUntil} is null or ${t.effectiveUntil} > ${t.effectiveFrom}`,
      ),
    ];
  },
);
