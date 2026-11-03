import { createHash } from "node:crypto";
import { uuidv7 } from "../ids.ts";
import type { OrgFixture, ProjectFixture } from "./fixture.ts";
import type { Row } from "./session.ts";

/**
 * The SHA-256 of `text` as every stored hash is kept, 64 lowercase hex digits; a fresh one when no
 * text is given. A test finds a row by its hash with the same text.
 */
export const sha256Hex = (text: string = uuidv7()) =>
  createHash("sha256").update(text).digest("hex");

/** `hours` from now; negative for the past. */
export const inHours = (hours: number): Date => new Date(Date.now() + hours * 3_600_000);

/** The id `overrides` names, or a new one, so defaults that embed the id stay consistent. */
const idOf = (overrides: Row): string => (overrides.id as string | undefined) ?? uuidv7();

/** The columns every row created by the Organization's Admin carries. */
const byAdmin = (org: Pick<OrgFixture, "id" | "adminActorId">) => ({
  organization_id: org.id,
  created_by_actor_id: org.adminActorId,
});

/**
 * A valid new row of each table, created by the Organization's Admin in `project`, so a test
 * states only the columns it varies. Rows expire in an hour unless `expires_at` is overridden.
 */
export const rowOf = {
  magicLink: (org: OrgFixture, project: ProjectFixture, overrides: Row = {}): Row => ({
    id: idOf(overrides),
    ...byAdmin(org),
    project_id: project.id,
    token_hash: sha256Hex(),
    actor_id: org.adminActorId,
    assignment_id: project.assignmentId,
    expires_at: inHours(1),
    ...overrides,
  }),

  session: (org: OrgFixture, overrides: Row = {}): Row => ({
    id: idOf(overrides),
    ...byAdmin(org),
    actor_id: org.adminActorId,
    token_hash: sha256Hex(),
    expires_at: inHours(1),
    last_seen_at: new Date(),
    ...overrides,
  }),

  pendingUpload: (org: OrgFixture, project: ProjectFixture | null, overrides: Row = {}): Row => {
    const id = idOf(overrides);
    return {
      id,
      ...byAdmin(org),
      project_id: project?.id ?? null,
      document_id: project?.documentId ?? null,
      storage_key: `uploads/${id}`,
      content_type: "application/pdf",
      size_bytes: 12,
      expires_at: inHours(1),
      ...overrides,
    };
  },

  auditPackage: (org: OrgFixture, project: ProjectFixture, overrides: Row = {}): Row => ({
    id: idOf(overrides),
    ...byAdmin(org),
    project_id: project.id,
    case_id: project.caseId,
    as_of: new Date(),
    formats: ["json"],
    ...overrides,
  }),

  /** A second Version of the project's Document on the project's File. */
  documentVersion: (org: OrgFixture, project: ProjectFixture, overrides: Row = {}): Row => ({
    id: idOf(overrides),
    ...byAdmin(org),
    project_id: project.id,
    document_id: project.documentId,
    version_number: 2,
    file_id: project.fileId,
    original_name: "quote-v2.pdf",
    source: "upload",
    channel: "web",
    ...overrides,
  }),

  /** A notice to the Admin about the project's Assignment. */
  notification: (org: OrgFixture, project: ProjectFixture, overrides: Row = {}): Row => {
    const id = idOf(overrides);
    return {
      id,
      ...byAdmin(org),
      project_id: project.id,
      case_id: project.caseId,
      assignment_id: project.assignmentId,
      actor_id: org.adminActorId,
      kind: "assigned",
      key: `assigned:${id}`,
      send_after: new Date(),
      ...overrides,
    };
  },

  /**
   * A Check run by the Admin under the project's Process version that joined no Case and could not
   * run for a missing input.
   */
  checkRun: (
    org: Pick<OrgFixture, "id" | "adminActorId">,
    project: Pick<ProjectFixture, "id" | "processId" | "processVersionId">,
    overrides: Row = {},
  ): Row => ({
    id: idOf(overrides),
    ...byAdmin(org),
    project_id: project.id,
    process_id: project.processId,
    process_version_id: project.processVersionId,
    check_id: "vendor",
    check_snapshot: JSON.stringify({ id: "vendor" }),
    attached_to: "requirement",
    moment: "submit",
    inputs: JSON.stringify([]),
    input_hash: "0".repeat(64),
    questions: JSON.stringify([]),
    result: "unavailable",
    unavailable_reason: "input_missing",
    setting_authored: "advise",
    setting_in_force: "advise",
    threshold: 0.8,
    adapter: "fixture",
    channel: "web",
    ...overrides,
  }),

  /** A Comment by the Admin on the project's Case. */
  comment: (org: OrgFixture, project: ProjectFixture, overrides: Row = {}): Row => ({
    id: idOf(overrides),
    ...byAdmin(org),
    project_id: project.id,
    case_id: project.caseId,
    body: "x",
    author_actor_id: org.adminActorId,
    channel: "web",
    ...overrides,
  }),
};
