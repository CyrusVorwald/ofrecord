import { date, integer, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { archivedAt, createdAt, id, updatedAt } from "./columns.ts";
import {
  actorRef,
  createdBy,
  createdByActorId,
  organizationId,
  orgKey,
  orgRef,
  projectScope,
  type Scoped,
} from "./tenancy.ts";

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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("policies", t),
    createdBy("policies", t),
    projectScope("policies", t),
    orgRef("policies", t, t.currentVersionId, (): Scoped => policyVersions, "current_version_id"),
    unique("policies_scope_slug_unique")
      .on(t.organizationId, t.projectId, t.slug)
      .nullsNotDistinct(),
  ],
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
    savedByActorId: uuid("saved_by_actor_id").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("policy_versions", t),
    createdBy("policy_versions", t),
    projectScope("policy_versions", t),
    orgRef("policy_versions", t, t.policyId, (): Scoped => policies, "policy_id"),
    actorRef("policy_versions", t, t.savedByActorId, "saved_by_actor_id"),
    unique("policy_versions_policy_id_version_number_unique").on(t.policyId, t.versionNumber),
  ],
);
