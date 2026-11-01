-- Table rules Drizzle cannot express, so they live here rather than in src/schema.
--
-- Foreign keys that are deferred, so an Organization and its System Actor, or a command and the rows
-- it creates, are written in one transaction with ids minted up front. drizzle-orm cannot declare a
-- deferrable key.
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_created_by_actor_id_fk" FOREIGN KEY (id, created_by_actor_id) REFERENCES "actors"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_system_actor_id_fk" FOREIGN KEY (id, system_actor_id) REFERENCES "actors"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "actors" ADD CONSTRAINT "actors_created_by_actor_id_fk" FOREIGN KEY (organization_id, created_by_actor_id) REFERENCES "actors"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_case_requirement_id_fk" FOREIGN KEY (organization_id, case_requirement_id) REFERENCES "case_requirements"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_attribute_value_id_fk" FOREIGN KEY (organization_id, attribute_value_id) REFERENCES "attribute_values"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;

-- One grant in force per Member, Role and Project, an Organization-wide grant (no Project) included:
-- NULLS NOT DISTINCT on a partial unique index, which Drizzle's index builder cannot say.
CREATE UNIQUE INDEX "role_grants_member_id_role_id_project_id_unique" ON "role_grants" USING btree ("member_id", "role_id", "project_id") NULLS NOT DISTINCT WHERE "revoked_at" IS NULL;
