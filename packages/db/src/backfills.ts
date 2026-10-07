/**
 * Data a migration rewrites, spelled once so a test runs the same statements the migration does.
 * Each is a list of statements; `migrationText` joins them as a migration file holds them, and
 * backfills.test.ts checks the file carries that text.
 */

/**
 * Events written before events carried their Project take their subject's Project (migration
 * 0012). An event naming a Case takes the Case's; otherwise the subject is read by the event's
 * type: a Record, a Comment, a Process version, or a Document Version. Every event type written
 * before names one of these or a Case, so none is left behind; an Organization-level subject keeps
 * a null Project. FORCE ROW LEVEL SECURITY binds the owner and the migrator binds no session, so
 * each table the update reads or writes is lifted for it and forced again after.
 */
const eventSubjects = [
  "events",
  "cases",
  "records",
  "comments",
  "process_versions",
  "document_versions",
] as const;

export const eventProjectBackfill: readonly string[] = [
  ...eventSubjects.map((t) => `ALTER TABLE "${t}" NO FORCE ROW LEVEL SECURITY;`),
  `UPDATE "events" e
   SET project_id = COALESCE(
         (SELECT c.project_id FROM "cases" c WHERE c.id = e.case_id),
         CASE
           WHEN e.type = 'record.updated' THEN (SELECT r.project_id FROM "records" r WHERE r.id = e.subject_id)
           WHEN e.type = 'comment.created' THEN (SELECT m.project_id FROM "comments" m WHERE m.id = e.subject_id)
           WHEN e.type = 'process_version.saved' THEN (SELECT v.project_id FROM "process_versions" v WHERE v.id = e.subject_id)
           WHEN e.type IN ('document_version.ready', 'document_version.failed') THEN (SELECT v.project_id FROM "document_versions" v WHERE v.id = e.subject_id)
         END)
 WHERE e.project_id IS NULL;`,
  ...eventSubjects.map((t) => `ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`),
];

/**
 * A currency field of a Form version saved before a currency field had to name its currency
 * names USD (migration 0014), the currency every amount was in. Row-level security is lifted, as
 * above, for the update and for the owner-scope trigger's read of the Form.
 */
const formTables = ["form_versions", "forms"] as const;
const unnamed = `f->>'type' = 'currency' AND NOT f ? 'currency'`;

export const formCurrencyBackfill: readonly string[] = [
  ...formTables.map((t) => `ALTER TABLE "${t}" NO FORCE ROW LEVEL SECURITY;`),
  `UPDATE "form_versions" v
   SET schema = jsonb_set(v.schema, '{fields}', (
         SELECT jsonb_agg(CASE WHEN ${unnamed} THEN f || '{"currency": "USD"}' ELSE f END ORDER BY n)
         FROM jsonb_array_elements(v.schema->'fields') WITH ORDINALITY AS t(f, n)))
 WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(v.schema->'fields') AS t(f) WHERE ${unnamed});`,
  ...formTables.map((t) => `ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`),
];

/**
 * Roles made before `project.cases.read_all` existed gain it where they read every case
 * (migration 0015): the built-in Admin, Contributor, and Viewer, and every Role a template made
 * but its Requester. Phase 1 makes Roles only as built-ins and from templates, so every Role but
 * Requester is one of those, and a template's Roles are found by name. Row-level security is
 * lifted, as above, for the update.
 */
const readAll = "project.cases.read_all";

export const readAllBackfill: readonly string[] = [
  `ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;`,
  `UPDATE "roles"
   SET permissions = array_append(permissions, '${readAll}')
 WHERE name <> 'Requester' AND NOT '${readAll}' = ANY(permissions);`,
  `ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;`,
];

/**
 * Case ownership (migration 0017): the participants of every Case, as the triggers record them, and
 * the Document of every Evidence item that cites a Version. Row-level security is lifted, as above.
 */
const ownershipTables = [
  "case_participants",
  "cases",
  "assignments",
  "decisions",
  "evidence",
  "document_versions",
] as const;

export const ownershipBackfill: readonly string[] = [
  ...ownershipTables.map((t) => `ALTER TABLE "${t}" NO FORCE ROW LEVEL SECURITY;`),
  `INSERT INTO "case_participants" (id, organization_id, project_id, case_id, actor_id, created_by_actor_id)
SELECT s.id, s.organization_id, s.project_id, s.case_id, s.actor_id, s.created_by_actor_id
  FROM (SELECT id, organization_id, project_id, id AS case_id, created_by_actor_id AS actor_id, created_by_actor_id FROM "cases"
        UNION ALL
        SELECT id, organization_id, project_id, case_id, assignee_actor_id, created_by_actor_id FROM "assignments" WHERE assignee_actor_id IS NOT NULL
        UNION ALL
        SELECT id, organization_id, project_id, case_id, actor_id, created_by_actor_id FROM "decisions") s
    ON CONFLICT DO NOTHING;`,
  `UPDATE "evidence" e SET document_id = v.document_id
  FROM "document_versions" v
 WHERE v.id = e.document_version_id AND e.document_id IS NULL;`,
  ...ownershipTables.map((t) => `ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`),
];

/**
 * Every Case's stored title (migration 0021): its Record's display name now, by the same rule as
 * `recordDisplayName`, once. Row-level security is lifted, as above, and the triggers on `cases`
 * are disabled for the update: `cases_set_updated_at` would move every Case to the migration's
 * instant, and `cases_owner_scope` would read `processes` with no session.
 */
const titleTables = ["cases", "attribute_values", "attributes"] as const;
const caseTriggers = ["cases_set_updated_at", "cases_owner_scope"] as const;

export const caseTitleBackfill: readonly string[] = [
  ...titleTables.map((t) => `ALTER TABLE "${t}" NO FORCE ROW LEVEL SECURITY;`),
  ...caseTriggers.map((t) => `ALTER TABLE "cases" DISABLE TRIGGER ${t};`),
  `UPDATE "cases" c
   SET title = COALESCE((SELECT btrim(regexp_replace(v.value #>> '{}', '\\s+', ' ', 'g'))
                           FROM "attribute_values" v JOIN "attributes" a ON a.id = v.attribute_id
                          WHERE v.record_id = c.record_id AND v.case_id IS NULL AND a.type = 'text'
                            AND a.object_id IS NOT NULL AND v.active_until IS NULL
                            AND jsonb_typeof(v.value) = 'string' AND v.value #>> '{}' ~ '\\S'
                          ORDER BY v.attribute_id, v.ordinal LIMIT 1), 'Case ' || c.number)
 WHERE c.title IS NULL;`,
  ...caseTriggers.map((t) => `ALTER TABLE "cases" ENABLE TRIGGER ${t};`),
  ...titleTables.map((t) => `ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`),
];

/**
 * Every Comment deleted before a deletion named its deleter was deleted by its author, the only one
 * who could (migration 0024). Row-level security is lifted, as above, and the guard and the owner
 * scope on `comments`, which would refuse the write and read the owner with no session, are disabled.
 */
const commentTriggers = ["comments_guard_update", "comments_owner_scope"] as const;

export const commentDeleterBackfill: readonly string[] = [
  `ALTER TABLE "comments" NO FORCE ROW LEVEL SECURITY;`,
  ...commentTriggers.map((t) => `ALTER TABLE "comments" DISABLE TRIGGER ${t};`),
  `UPDATE "comments" SET deleted_by_actor_id = author_actor_id WHERE deleted_at IS NOT NULL;`,
  ...commentTriggers.map((t) => `ALTER TABLE "comments" ENABLE TRIGGER ${t};`),
  `ALTER TABLE "comments" FORCE ROW LEVEL SECURITY;`,
];

/**
 * Each Comment written before versions were kept has had one body, its first, kept as its version
 * with the Comment's own id and time (migration 0025). Row-level security on `comments` is lifted,
 * as above; `comment_versions` was new and had none yet.
 */
export const commentVersionBackfill: readonly string[] = [
  `ALTER TABLE "comments" NO FORCE ROW LEVEL SECURITY;`,
  `INSERT INTO "comment_versions" (id, organization_id, project_id, case_id, record_id, comment_id, body, created_at, created_by_actor_id)
SELECT id, organization_id, project_id, case_id, record_id, id, body, created_at, author_actor_id FROM "comments";`,
  `ALTER TABLE "comments" FORCE ROW LEVEL SECURITY;`,
];

/**
 * A currency Attribute made before one had to name its currency names USD (migration 0027), the
 * currency the purchase request template's amounts were in. Row-level security is lifted, as
 * above, and `attributes_owner_scope`, which would read the owner with no session, is disabled.
 */
export const attributeCurrencyBackfill: readonly string[] = [
  `ALTER TABLE "attributes" NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE "attributes" DISABLE TRIGGER attributes_owner_scope;`,
  `UPDATE "attributes" SET config = config || '{"currency": "USD"}' WHERE type = 'currency' AND NOT config ? 'currency';`,
  `ALTER TABLE "attributes" ENABLE TRIGGER attributes_owner_scope;`,
  `ALTER TABLE "attributes" FORCE ROW LEVEL SECURITY;`,
];

/**
 * Every history entry written before entries named the Actor whose session the command ran under
 * ran under the session of the Actor that issued it (migration 0034), since no session acted for
 * another. Row-level security is lifted, as above, and `case_history_owner_scope`, which would read
 * the Case with no session, is disabled.
 */
export const subjectActorBackfill: readonly string[] = [
  `ALTER TABLE "case_history" NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE "case_history" DISABLE TRIGGER case_history_owner_scope;`,
  `UPDATE "case_history" SET subject_actor_id = actor_id;`,
  `ALTER TABLE "case_history" ENABLE TRIGGER case_history_owner_scope;`,
  `ALTER TABLE "case_history" FORCE ROW LEVEL SECURITY;`,
];

/** Statements as a migration file separates them. */
export const migrationText = (statements: readonly string[]): string =>
  statements.join("--> statement-breakpoint\n");
