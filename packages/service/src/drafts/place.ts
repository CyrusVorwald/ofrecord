import { type SQL, sql } from "drizzle-orm";
import { one, type Tx } from "../session/index.ts";

/**
 * Where an act is, as the permission rules read it (ADR 0013, section 9; wave 5 static review A1):
 * its Project and Process, found from the subject its input names. A rule or mode a Project set
 * reaches every write in that Project, whatever field names the subject, so each field that names a
 * Project-owned row is declared here with its table, and a test holds every write contract's id
 * fields to this map or to the list of those that name nothing in a Project.
 */

/** Each input field that names a Project-owned row, with the table it names; the first wins. */
export const subjectTables: Readonly<Record<string, SQL>> = {
  record_id: sql.raw("records"),
  document_id: sql.raw("documents"),
  document_version_id: sql.raw("document_versions"),
  comment_id: sql.raw("comments"),
  attribute_id: sql.raw("attributes"),
  object_id: sql.raw("objects"),
  form_id: sql.raw("forms"),
  form_response_id: sql.raw("form_responses"),
  policy_id: sql.raw("policies"),
  process_id: sql.raw("processes"),
  view_id: sql.raw("views"),
  view_tab_id: sql.raw("view_tabs"),
  role_grant_id: sql.raw("role_grants"),
  delegation_id: sql.raw("delegations"),
  case_callback_id: sql.raw("case_callbacks"),
  evidence_id: sql.raw("evidence"),
  delivery_failure_id: sql.raw("delivery_failures"),
  meeting_id: sql.raw("meetings"),
  query_run_id: sql.raw("query_runs"),
  import_id: sql.raw("import_jobs"),
};

/**
 * The id fields that name no Project-owned row, or one another field of the same input places
 * (`decision_id` beside its `case_id`): Organization-level subjects such as a Member, a Role, a
 * client, a webhook, an App, a rule, and a Draft, or a row of the person's own.
 */
export const placelessFields: ReadonlySet<string> = new Set([
  "project_id",
  "case_id",
  "actor_id",
  "from_actor_id",
  "to_actor_id",
  "member_id",
  "role_id",
  "client_id",
  "oauth_client_id",
  "chat_identity_id",
  "chat_workspace_id",
  "installation_id",
  "webhook_id",
  "delivery_id",
  "rule_id",
  "draft_id",
  "file_id",
  // The Check run that proposed an uploaded file's type (wave 7), placed by the `case_id` beside it.
  "check_run_id",
  "item_id",
  "base_version_id",
  "restored_from_version_id",
  "decision_id",
  "process_version_id",
  "intake_form_response_id",
  "parent_comment_id",
  // A Meeting's attendee and segment, placed by the Meeting the same input names (wave 6).
  "attendee_id",
  "segment_id",
  // A context item, placed by the `case_id` every context write names (wave 6, slice K1).
  "context_item_id",
  // A Requirement's id within its Case's definition, placed by the `case_id` beside it.
  "requirement_id",
  // An Outline's id within its Case's Process version, placed by the `case_id` beside it (wave 6).
  "outline_id",
  // The person's own conversation with the assistant (wave 6), which only their own page asks in.
  "conversation_id",
  // A legal hold, the Organization's and no Project's (wave 6, slice F).
  "legal_hold_id",
  // An export, the Organization's, and the person an audit event names, filters of the audit
  // log's export, not its subject (wave 7).
  "export_id",
  "affected_actor_id",
  "about_actor_id",
  // A page, its revisions, and one of its blocks, each placed by the `case_id` every page write
  // names (ADR 0016).
  "page_id",
  "revision_id",
  "base_revision_id",
  "block_id",
  // A list's filter values in a reading kept as a query run (wave 6): conditions, not its
  // subject, which the `project_id` beside them places.
  "assignee_actor_id",
  "stage_id",
  "milestone_id",
  "party_record_id",
  // The Attribute that names an Object's Records (wave 7), placed by the `object_id` beside it.
  "title_attribute_id",
]);

export interface Place {
  projectId: string | null;
  process: string | null;
  /**
   * The input names a Project-owned subject the caller cannot read, or that does not exist: what a
   * Project's rule or mode refuses or drafts binds, since the act's Project is unknown (fail closed).
   */
  unresolved: boolean;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** The act's place, read as the caller: from its Case, its Project, or the first subject it names. */
export async function placeOf(tx: Tx, input: Record<string, unknown>): Promise<Place> {
  const caseId = str(input.case_id);
  if (caseId) {
    const found = await one<{ project_id: string; slug: string }>(
      tx,
      sql`SELECT c.project_id, p.slug FROM cases c JOIN processes p ON p.id = c.process_id WHERE c.id = ${caseId}::uuid`,
    );
    return found
      ? { projectId: found.project_id, process: found.slug, unresolved: false }
      : { projectId: str(input.project_id), process: null, unresolved: true };
  }
  const projectId = str(input.project_id);
  if (projectId) return { projectId, process: null, unresolved: false };
  for (const [field, table] of Object.entries(subjectTables)) {
    const id = str(input[field]);
    if (!id) continue;
    const found = await one<{ project_id: string | null }>(
      tx,
      sql`SELECT project_id FROM ${table} WHERE id = ${id}::uuid`,
    );
    // A Record or a definition with no Project is the Organization's: no Project's rule reaches it.
    return found
      ? { projectId: found.project_id, process: null, unresolved: false }
      : { projectId: null, process: null, unresolved: true };
  }
  return { projectId: null, process: null, unresolved: false };
}
