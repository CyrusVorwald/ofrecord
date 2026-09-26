import { randomBytes } from "node:crypto";
import type { PolicyClass, TableName } from "../grants.ts";
import { uuidv7 } from "../ids.ts";
import { type Queryable, withRole } from "./session.ts";

/**
 * Two Organizations, A with one Project and B with two, each with a row in every Phase 1 table,
 * written through `ofrecord_app` under the write policies. B also has a Member whose only grant is
 * Project-level on its first Project. Every row is recorded so a test can derive what each session
 * should see (docs/tenancy-and-authorization.md, "Monitoring isolation test", Phase 1 part).
 */
export interface SeededRow {
  table: TableName;
  id: string;
  organizationId: string;
  projectId: string | null;
  createdByActorId: string;
  ownerActorId?: string;
  isShared?: boolean;
  completed?: boolean;
  /** For files: the Projects of the Versions, Renditions, or Audit packages that reference it. */
  referencingProjectIds?: string[];
}

export interface ProjectFixture {
  id: string;
  objectId: string;
  attributeId: string;
  processAttributeId: string;
  recordId: string;
  recordValueId: string;
  caseValueId: string;
  processId: string;
  processVersionId: string;
  formResponseId: string;
  caseId: string;
  startHistoryId: string;
  decideHistoryId: string;
  caseRequirementId: string;
  assignmentId: string;
  documentId: string;
  fileId: string;
  renditionFileId: string;
  documentVersionId: string;
  renditionId: string;
  evidenceId: string;
  decisionId: string;
  commentId: string;
  sharedViewId: string;
  ownViewId: string;
  magicLinkId: string;
  magicLinkHash: string;
  notificationId: string;
  eventId: string;
  openJobId: string;
  completedJobId: string;
  /** A ready Audit package of the Case and its ZIP. */
  auditPackageId: string;
  auditPackageFileId: string;
  /** An unexpired, unconfirmed upload into the Document, reserved by the Admin. */
  pendingUploadId: string;
}

/** B's Member whose only grant is Project-level on B's first Project. */
export interface Limited {
  actorId: string;
  memberId: string;
  projectId: string;
}

export interface OrgFixture<P extends ProjectFixture[] = ProjectFixture[]> {
  id: string;
  slug: string;
  systemActorId: string;
  adminActorId: string;
  adminMemberId: string;
  adminRoleId: string;
  partyObjectId: string;
  partyNameAttributeId: string;
  partyRecordId: string;
  partyNameValueId: string;
  closedValueId: string;
  documentTypeSlug: string;
  formId: string;
  formVersionId: string;
  policyId: string;
  policyVersionId: string;
  auditEventId: string;
  inFlightKeyId: string;
  completedKeyId: string;
  sessionId: string;
  sessionTokenHash: string;
  /** A job-failure notice with no Project, read through the Organization. */
  orgNotificationId: string;
  projects: P;
}

export interface Fixture {
  rows: SeededRow[];
  A: OrgFixture<[ProjectFixture]>;
  B: OrgFixture<[ProjectFixture, ProjectFixture]> & { limited: Limited };
}

const q = (name: string) => `"${name}"`;

class Seeder {
  readonly rows: SeededRow[] = [];
  private readonly client: Queryable;
  constructor(client: Queryable) {
    this.client = client;
  }

  async insert(
    table: TableName,
    row: Record<string, unknown> & {
      id: string;
      organization_id?: string;
      created_by_actor_id: string;
    },
    meta: Partial<SeededRow> = {},
  ): Promise<string> {
    const columns = Object.keys(row);
    const values = columns.map((c) => {
      const v = row[c];
      return v !== null && typeof v === "object" && !Array.isArray(v) ? JSON.stringify(v) : v;
    });
    await this.client.query(
      `INSERT INTO ${q(table)} (${columns.map(q).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
      values,
    );
    this.rows.push({
      table,
      id: row.id,
      organizationId: row.organization_id ?? row.id,
      projectId: (row.project_id as string | null | undefined) ?? null,
      createdByActorId: row.created_by_actor_id,
      ...meta,
    });
    return row.id;
  }
}

export async function seed(client: Queryable): Promise<Fixture> {
  const suffix = randomBytes(3).toString("hex");
  const rows: SeededRow[] = [];
  const { limited: _, ...a } = await seedOrganization(client, `a-${suffix}`, 1, false, rows);
  const { limited, ...b } = await seedOrganization(client, `b-${suffix}`, 2, true, rows);
  const [a1] = a.projects;
  const [b1, b2] = b.projects;
  if (!a1 || !b1 || !b2 || !limited) throw new Error("The fixture was not seeded in full.");
  return {
    rows,
    A: { ...a, projects: [a1] },
    B: { ...b, projects: [b1, b2], limited },
  };
}

async function seedOrganization(
  client: Queryable,
  slug: string,
  projectCount: number,
  withLimitedMember: boolean,
  rows: SeededRow[],
): Promise<OrgFixture & { limited: Limited | undefined }> {
  const organizationId = uuidv7();
  const systemActorId = uuidv7();
  const adminActorId = uuidv7();
  const adminMemberId = uuidv7();
  const adminRoleId = uuidv7();
  const projectIds = Array.from({ length: projectCount }, () => uuidv7());
  const limitedActorId = uuidv7();
  const limitedMemberId = uuidv7();

  // Phase 1, as the system Actor: the Organization, its Actors, Members, Roles, grants, Projects.
  const tenancy = await withRole(
    client,
    "ofrecord_app",
    { actorId: systemActorId, organizationId },
    async (c) => {
      const s = new Seeder(c);
      const base = { organization_id: organizationId, created_by_actor_id: systemActorId };
      await s.insert("organizations", {
        id: organizationId,
        name: `Org ${slug}`,
        slug,
        system_actor_id: systemActorId,
        created_by_actor_id: systemActorId,
      });
      await s.insert("actors", {
        id: systemActorId,
        kind: "system",
        display_name: "System",
        ...base,
      });
      await s.insert("actors", {
        id: adminActorId,
        kind: "member",
        display_name: "Ada Admin",
        ...base,
      });
      await s.insert("members", {
        id: adminMemberId,
        actor_id: adminActorId,
        email: `ada@${slug}.example`,
        idp_issuer: "https://idp.example",
        idp_subject: `ada-${slug}`,
        status: "active",
        ...base,
      });
      await s.insert("roles", {
        id: adminRoleId,
        name: "Admin",
        permissions: ["org.manage", "project.read", "project.write", "project.route"],
        is_builtin: true,
        ...base,
      });
      await s.insert("role_grants", {
        id: uuidv7(),
        member_id: adminMemberId,
        role_id: adminRoleId,
        project_id: null,
        ...base,
      });
      for (const [i, id] of projectIds.entries()) {
        await s.insert("projects", { id, name: `Project ${i + 1}`, slug: `p${i + 1}`, ...base });
      }
      if (withLimitedMember) {
        await s.insert("actors", {
          id: limitedActorId,
          kind: "member",
          display_name: "Lee Limited",
          ...base,
        });
        await s.insert("members", {
          id: limitedMemberId,
          actor_id: limitedActorId,
          email: `lee@${slug}.example`,
          idp_issuer: "https://idp.example",
          idp_subject: `lee-${slug}`,
          status: "active",
          ...base,
        });
        const contributorRoleId = await s.insert("roles", {
          id: uuidv7(),
          name: "Contributor",
          permissions: ["project.read", "project.write"],
          is_builtin: true,
          ...base,
        });
        await s.insert("role_grants", {
          id: uuidv7(),
          member_id: limitedMemberId,
          role_id: contributorRoleId,
          project_id: projectIds[0],
          ...base,
        });
      }
      return s.rows;
    },
  );
  rows.push(...tenancy);

  // Phase 2, as the Admin: everything else.
  const org = await withRole(
    client,
    "ofrecord_app",
    { actorId: adminActorId, organizationId },
    async (c) => {
      const s = new Seeder(c);
      const base = { organization_id: organizationId, created_by_actor_id: adminActorId };
      const partyObjectId = await s.insert("objects", {
        id: uuidv7(),
        project_id: null,
        name: "Party",
        plural_name: "Parties",
        slug: "party",
        is_builtin: true,
        ...base,
      });
      const partyNameAttributeId = await s.insert("attributes", {
        id: uuidv7(),
        project_id: null,
        owner_kind: "object",
        object_id: partyObjectId,
        name: "Name",
        slug: "name",
        type: "text",
        is_builtin: true,
        ...base,
      });
      const partyRecordId = await s.insert("records", {
        id: uuidv7(),
        project_id: null,
        object_id: partyObjectId,
        ...base,
      });
      const partyNameValueId = await s.insert("attribute_values", {
        id: uuidv7(),
        project_id: null,
        attribute_id: partyNameAttributeId,
        record_id: partyRecordId,
        value: JSON.stringify("Acme"),
        channel: "web",
        ...base,
      });
      const closedValueId = await s.insert("attribute_values", {
        id: uuidv7(),
        project_id: null,
        attribute_id: partyNameAttributeId,
        record_id: partyRecordId,
        value: JSON.stringify("Acme Holdings"),
        channel: "web",
        ...base,
      });
      await c.query("UPDATE attribute_values SET active_until = now() WHERE id = $1", [
        closedValueId,
      ]);
      const documentTypeSlug = "quote";
      await s.insert("document_types", {
        id: uuidv7(),
        slug: documentTypeSlug,
        name: "Quote",
        ...base,
      });
      const formId = uuidv7();
      const formVersionId = uuidv7();
      await s.insert("forms", {
        id: formId,
        project_id: null,
        name: "Purchase request",
        slug: "purchase-request",
        ...base,
      });
      await s.insert("form_versions", {
        id: formVersionId,
        project_id: null,
        form_id: formId,
        version_number: 1,
        schema: { fields: [] },
        schema_version: 1,
        saved_by_actor_id: adminActorId,
        ...base,
      });
      await c.query("UPDATE forms SET current_version_id = $1 WHERE id = $2", [
        formVersionId,
        formId,
      ]);
      const policyId = uuidv7();
      const policyVersionId = uuidv7();
      await s.insert("policies", {
        id: policyId,
        project_id: null,
        name: "Procurement policy",
        slug: "procurement-policy",
        citation: "2 CFR 200.318",
        ...base,
      });
      await s.insert("policy_versions", {
        id: policyVersionId,
        project_id: null,
        policy_id: policyId,
        version_number: 1,
        text: "Procure competitively.",
        effective_from: "2024-01-01",
        saved_by_actor_id: adminActorId,
        ...base,
      });
      const auditEventId = await s.insert("audit_events", {
        id: uuidv7(),
        kind: "sign_in.succeeded",
        actor_id: adminActorId,
        channel: "web",
        subject_kind: "member",
        subject_id: adminMemberId,
        detail: {},
        ...base,
      });
      const inFlightKeyId = await s.insert("idempotency_keys", {
        id: uuidv7(),
        actor_id: adminActorId,
        key: `key-${uuidv7()}`,
        operation: "create-record",
        request_hash: "0".repeat(64),
        expires_at: new Date(Date.now() + 86_400_000),
        ...base,
      });
      const completedKeyId = await s.insert("idempotency_keys", {
        id: uuidv7(),
        actor_id: adminActorId,
        key: `key-${uuidv7()}`,
        operation: "create-record",
        request_hash: "1".repeat(64),
        state: "completed",
        status: 201,
        response: { id: "x" },
        expires_at: new Date(Date.now() - 1000),
        ...base,
      });

      const sessionTokenHash = uuidv7();
      const sessionId = await s.insert("sessions", {
        id: uuidv7(),
        actor_id: adminActorId,
        member_id: adminMemberId,
        token_hash: sessionTokenHash,
        expires_at: new Date(Date.now() + 12 * 3_600_000),
        ...base,
      });
      const orgNotificationId = await s.insert("notifications", {
        id: uuidv7(),
        project_id: null,
        case_id: null,
        assignment_id: null,
        actor_id: adminActorId,
        kind: "job_failed",
        key: `job_failed:${uuidv7()}:${adminActorId}`,
        detail: {},
        ...base,
      });

      const projects: ProjectFixture[] = [];
      for (const projectId of projectIds) {
        projects.push(
          await seedProject(s, {
            organizationId,
            projectId,
            adminActorId,
            formVersionId,
            documentTypeSlug,
            policyVersionId,
          }),
        );
      }
      return {
        rows: s.rows,
        fixture: {
          id: organizationId,
          slug,
          systemActorId,
          adminActorId,
          adminMemberId,
          adminRoleId,
          partyObjectId,
          partyNameAttributeId,
          partyRecordId,
          partyNameValueId,
          closedValueId,
          documentTypeSlug,
          formId,
          formVersionId,
          policyId,
          policyVersionId,
          auditEventId,
          inFlightKeyId,
          completedKeyId,
          sessionId,
          sessionTokenHash,
          orgNotificationId,
          projects,
          limited: withLimitedMember
            ? {
                actorId: limitedActorId,
                memberId: limitedMemberId,
                projectId: projectIds[0] as string,
              }
            : undefined,
        } satisfies OrgFixture & { limited: Limited | undefined },
      };
    },
  );
  rows.push(...org.rows);
  return org.fixture;
}

async function seedProject(
  s: Seeder,
  ctx: {
    organizationId: string;
    projectId: string;
    adminActorId: string;
    formVersionId: string;
    documentTypeSlug: string;
    policyVersionId: string;
  },
): Promise<ProjectFixture> {
  const { organizationId, projectId, adminActorId } = ctx;
  const base = {
    organization_id: organizationId,
    project_id: projectId,
    created_by_actor_id: adminActorId,
  };
  const objectId = await s.insert("objects", {
    id: uuidv7(),
    name: "Purchase request",
    plural_name: "Purchase requests",
    slug: "purchase-request",
    ...base,
  });
  const attributeId = await s.insert("attributes", {
    id: uuidv7(),
    owner_kind: "object",
    object_id: objectId,
    name: "Amount",
    slug: "amount",
    type: "number",
    ...base,
  });
  const processId = uuidv7();
  const processVersionId = uuidv7();
  await s.insert("processes", {
    id: processId,
    object_id: objectId,
    name: "Purchase request",
    slug: "purchase-request",
    ...base,
  });
  await s.insert("process_versions", {
    id: processVersionId,
    process_id: processId,
    version_number: 1,
    definition: { schemaVersion: 2, name: "Purchase request", intake: "purchase-request" },
    definition_schema_version: 2,
    verification_report: { findings: [] },
    saved_by_actor_id: adminActorId,
    ...base,
  });
  const processAttributeId = await s.insert("attributes", {
    id: uuidv7(),
    owner_kind: "process",
    process_id: processId,
    name: "Urgency",
    slug: "urgency",
    type: "text",
    ...base,
  });
  const recordId = await s.insert("records", { id: uuidv7(), object_id: objectId, ...base });
  const recordValueId = await s.insert("attribute_values", {
    id: uuidv7(),
    attribute_id: attributeId,
    record_id: recordId,
    value: JSON.stringify(1200),
    channel: "web",
    ...base,
  });
  const formResponseId = await s.insert("form_responses", {
    id: uuidv7(),
    form_version_id: ctx.formVersionId,
    values: { amount: 1200 },
    submitted_by_actor_id: adminActorId,
    channel: "web",
    ...base,
  });
  const caseId = uuidv7();
  await s.insert("cases", {
    id: caseId,
    process_id: processId,
    process_version_id: processVersionId,
    record_id: recordId,
    intake_form_response_id: formResponseId,
    number: 1,
    ...base,
  });
  const caseRequirementId = uuidv7();
  const decisionId = uuidv7();
  const historyBase = {
    case_id: caseId,
    process_version_id: processVersionId,
    actor_id: adminActorId,
    authority: "project.write",
    channel: "web",
    requirement_statuses_before: {},
    requirement_statuses_after: { budget: "open" },
  };
  const startHistoryId = await s.insert("case_history", {
    id: uuidv7(),
    sequence: 1,
    command: "start_case",
    ...historyBase,
    ...base,
  });
  await s.insert("case_requirements", {
    id: caseRequirementId,
    case_id: caseId,
    requirement_id: "budget",
    kind: "review",
    enforcement: "standard",
    status: "open",
    origin: "definition",
    opened_at: new Date(),
    created_by_history_id: startHistoryId,
    ...base,
  });
  const caseValueId = await s.insert("attribute_values", {
    id: uuidv7(),
    attribute_id: processAttributeId,
    case_id: caseId,
    value: JSON.stringify("routine"),
    channel: "web",
    history_id: startHistoryId,
    ...base,
  });
  const assignmentId = await s.insert("assignments", {
    id: uuidv7(),
    case_id: caseId,
    case_requirement_id: caseRequirementId,
    assignee_actor_id: adminActorId,
    status: "open",
    ...base,
  });
  const fileId = await s.insert(
    "files",
    {
      id: uuidv7(),
      organization_id: organizationId,
      storage_key: `files/${uuidv7()}`,
      sha256: "0".repeat(64),
      size_bytes: 12,
      content_type: "application/pdf",
      original_name: "quote.pdf",
      channel: "web",
      created_by_actor_id: adminActorId,
    },
    { referencingProjectIds: [projectId] },
  );
  const documentId = uuidv7();
  const documentVersionId = uuidv7();
  await s.insert("documents", {
    id: documentId,
    document_type_slug: ctx.documentTypeSlug,
    name: "Vendor quote",
    ...base,
  });
  await s.insert("document_versions", {
    id: documentVersionId,
    document_id: documentId,
    version_number: 1,
    file_id: fileId,
    status: "received",
    source: "upload",
    channel: "web",
    ...base,
  });
  const renditionFileId = await s.insert(
    "files",
    {
      id: uuidv7(),
      organization_id: organizationId,
      storage_key: `files/${uuidv7()}`,
      sha256: "1".repeat(64),
      size_bytes: 10,
      content_type: "text/plain",
      original_name: "quote.txt",
      channel: "system",
      created_by_actor_id: adminActorId,
    },
    { referencingProjectIds: [projectId] },
  );
  const renditionId = await s.insert("renditions", {
    id: uuidv7(),
    document_version_id: documentVersionId,
    kind: "text",
    file_id: renditionFileId,
    ...base,
  });
  const decideHistoryId = await s.insert("case_history", {
    id: uuidv7(),
    sequence: 2,
    command: "decide",
    case_requirement_id: caseRequirementId,
    decision_id: decisionId,
    ...historyBase,
    authority: "eligibility",
    requirement_statuses_before: { budget: "open" },
    requirement_statuses_after: { budget: "satisfied" },
    policy_version_ids: [ctx.policyVersionId],
    ...base,
  });
  const evidenceId = await s.insert("evidence", {
    id: uuidv7(),
    case_id: caseId,
    case_requirement_id: caseRequirementId,
    kind: "document",
    document_version_id: documentVersionId,
    role: "quote",
    channel: "web",
    history_id: startHistoryId,
    ...base,
  });
  await s.insert("decisions", {
    id: decisionId,
    case_id: caseId,
    case_requirement_id: caseRequirementId,
    history_id: decideHistoryId,
    requirement_name_snapshot: "Budget review",
    outcome: "Approve",
    effect: "satisfies",
    actor_id: adminActorId,
    actor_display_name_snapshot: "Ada Admin",
    authority: "eligibility",
    channel: "web",
    evidence_ids: [evidenceId],
    policy_version_ids: [ctx.policyVersionId],
    ...base,
  });
  const commentId = await s.insert("comments", {
    id: uuidv7(),
    case_id: caseId,
    body: "Looks fine.",
    author_actor_id: adminActorId,
    channel: "web",
    ...base,
  });
  const sharedViewId = await s.insert(
    "views",
    {
      id: uuidv7(),
      name: "Open cases",
      target: "cases",
      process_id: processId,
      definition: { filters: [] },
      definition_schema_version: 1,
      owner_actor_id: adminActorId,
      is_shared: true,
      ...base,
    },
    { isShared: true, ownerActorId: adminActorId },
  );
  const ownViewId = await s.insert(
    "views",
    {
      id: uuidv7(),
      name: "My cases",
      target: "cases",
      process_id: processId,
      definition: { filters: [] },
      definition_schema_version: 1,
      owner_actor_id: adminActorId,
      is_shared: false,
      ...base,
    },
    { isShared: false, ownerActorId: adminActorId },
  );
  const magicLinkHash = uuidv7();
  const magicLinkId = await s.insert("magic_links", {
    id: uuidv7(),
    token_hash: magicLinkHash,
    actor_id: adminActorId,
    assignment_id: assignmentId,
    expires_at: new Date(Date.now() + 3_600_000),
    ...base,
  });
  const notificationId = await s.insert("notifications", {
    id: uuidv7(),
    case_id: caseId,
    assignment_id: assignmentId,
    actor_id: adminActorId,
    kind: "assigned",
    key: `assigned:${assignmentId}:${adminActorId}`,
    ...base,
  });
  const eventId = await s.insert("events", {
    id: uuidv7(),
    organization_id: organizationId,
    type: "case.command_applied",
    subject_id: caseId,
    case_id: caseId,
    payload: { history_id: startHistoryId },
    created_by_actor_id: adminActorId,
  });
  const openJobId = await s.insert(
    "jobs",
    {
      id: uuidv7(),
      organization_id: organizationId,
      kind: "deadline",
      payload: { case_id: caseId },
      key: `deadline:${caseId}`,
      created_by_actor_id: adminActorId,
    },
    { completed: false },
  );
  const completedJobId = await s.insert(
    "jobs",
    {
      id: uuidv7(),
      organization_id: organizationId,
      kind: "deadline",
      payload: { case_id: caseId },
      completed_at: new Date(),
      created_by_actor_id: adminActorId,
    },
    { completed: true },
  );
  const auditPackageFileId = await s.insert(
    "files",
    {
      id: uuidv7(),
      organization_id: organizationId,
      storage_key: `files/${uuidv7()}`,
      sha256: "2".repeat(64),
      size_bytes: 2048,
      content_type: "application/zip",
      original_name: "case-1-audit-2026-05-03.zip",
      channel: "system",
      created_by_actor_id: adminActorId,
    },
    { referencingProjectIds: [projectId] },
  );
  const auditPackageId = await s.insert("audit_packages", {
    id: uuidv7(),
    case_id: caseId,
    as_of: new Date(),
    formats: ["json", "pdf", "csv"],
    status: "ready",
    file_id: auditPackageFileId,
    package_hash: "2".repeat(64),
    manifest_hash: "3".repeat(64),
    generator_version: "ofrecord-audit-package/1",
    generated_at: new Date(),
    generated_by_actor_id: adminActorId,
    ...base,
  });
  const pendingUploadId = uuidv7();
  await s.insert("pending_uploads", {
    id: pendingUploadId,
    document_id: documentId,
    storage_key: `uploads/${pendingUploadId}`,
    content_type: "application/pdf",
    size_bytes: 12,
    expires_at: new Date(Date.now() + 3_600_000),
    ...base,
  });
  return {
    id: projectId,
    objectId,
    attributeId,
    processAttributeId,
    recordId,
    recordValueId,
    caseValueId,
    processId,
    processVersionId,
    formResponseId,
    caseId,
    startHistoryId,
    decideHistoryId,
    caseRequirementId,
    assignmentId,
    documentId,
    fileId,
    renditionFileId,
    documentVersionId,
    renditionId,
    evidenceId,
    decisionId,
    commentId,
    sharedViewId,
    ownViewId,
    magicLinkId,
    magicLinkHash,
    notificationId,
    eventId,
    openJobId,
    completedJobId,
    auditPackageId,
    auditPackageFileId,
    pendingUploadId,
  };
}

/** What a session should see, derived from the recorded rows by the same rules the policies state. */
export function expectedVisible(
  rows: SeededRow[],
  table: TableName,
  session: {
    actorId: string;
    organizationId: string;
    visibleProjectIds: string[];
    worker?: boolean;
  },
  policy: PolicyClass,
): SeededRow[] {
  const home = (r: SeededRow) => r.organizationId === session.organizationId;
  const inProject = (r: SeededRow) =>
    r.projectId !== null && session.visibleProjectIds.includes(r.projectId);
  return rows.filter((r) => {
    if (r.table !== table) return false;
    switch (policy) {
      case "self":
      case "actors":
      case "settings":
      case "organization":
        return home(r);
      case "organization_or_worker":
        return home(r) || session.worker === true;
      case "nullable_project":
        return (r.projectId === null && home(r)) || inProject(r);
      case "project":
        return inProject(r);
      case "project_or_link":
        // The hash branch needs no bound Actor and the worker branch only expired rows; the fixture
        // link is unexpired and these sessions are bound, so each is tested on its own in rls.test.ts.
        return inProject(r);
      case "views":
        return inProject(r) && (r.isShared === true || r.ownerActorId === session.actorId);
      case "files":
        return (
          home(r) &&
          (r.createdByActorId === session.actorId ||
            (r.referencingProjectIds ?? []).some((p) => session.visibleProjectIds.includes(p)))
        );
      case "jobs":
        return home(r) || session.worker === true;
      case "creator_or_worker":
        // The worker branch sees only expired unconfirmed rows and the fixture rows are unexpired,
        // so it is tested on its own in rls.test.ts.
        return home(r) && r.createdByActorId === session.actorId;
      default:
        throw new Error(`unknown policy class ${policy satisfies never}`);
    }
  });
}
