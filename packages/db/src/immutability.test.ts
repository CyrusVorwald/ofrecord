import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendOnlyTables } from "./grants.ts";
import { uuidv7 } from "./ids.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { actingAs, type Session } from "./testing/session.ts";

const DENIED = "42501";
const REFUSED = "23514";

/** The immutability test in docs/security.md, first in the suite. */
describe.skipIf(!databaseUrl())("immutability as ofrecord_app", () => {
  let client: Client;
  let fx: Fixture;
  const as = (s: Session) => actingAs(client, s);
  const admin = () => as({ actorId: fx.A.adminActorId, organizationId: fx.A.id });
  const worker = () => as({ worker: true });
  const project = () => fx.A.projects[0];
  const count = async (table: string, id: string) =>
    (await admin().rows(`SELECT id FROM "${table}" WHERE id = $1`, [id])).length;
  const removed = async (s: ReturnType<typeof as>, table: string, id: string) =>
    (await s.query(`DELETE FROM "${table}" WHERE id = $1`, [id])).rowCount;

  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client.end();
  });

  /** A stored response of A's Admin; `expiresIn` is a Postgres interval. */
  async function freshKey(state: "in_flight" | "completed", expiresIn: string) {
    const id = uuidv7();
    await admin().query(
      state === "completed"
        ? `INSERT INTO idempotency_keys (id, organization_id, actor_id, key, operation, request_hash, state, status, response, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, 'create-record', $5, 'completed', 200, '{}', now() + interval '${expiresIn}', $3)`
        : `INSERT INTO idempotency_keys (id, organization_id, actor_id, key, operation, request_hash, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, 'create-record', $5, now() + interval '${expiresIn}', $3)`,
      [id, fx.A.id, fx.A.adminActorId, `key-${id}`, "2".repeat(64)],
    );
    return id;
  }

  async function freshSession(expiresIn: string) {
    const id = uuidv7();
    await admin().query(
      `INSERT INTO sessions (id, organization_id, actor_id, member_id, token_hash, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, now() + interval '${expiresIn}', $3)`,
      [id, fx.A.id, fx.A.adminActorId, fx.A.adminMemberId, uuidv7()],
    );
    return id;
  }

  async function freshLink(expiresIn: string) {
    const id = uuidv7();
    await admin().query(
      `INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id) VALUES ($1, $2, $6, $3, $4, $5, now() + interval '${expiresIn}', $4)`,
      [id, fx.A.id, uuidv7(), fx.A.adminActorId, project().assignmentId, project().id],
    );
    return id;
  }

  it("completes a stored idempotency response once and never changes it", async () => {
    const set = (sql: string) =>
      admin().state(`UPDATE idempotency_keys SET ${sql} WHERE id = $1`, [fx.A.inFlightKeyId]);
    expect(await set("state = 'completed', status = 200, response = '{}'")).toBeNull();
    expect(await set("status = 500")).toBe(REFUSED);
    expect(await set("state = 'in_flight', status = NULL, response = NULL")).toBe(REFUSED);
    expect(await set("request_hash = 'x'")).toBe(DENIED);
    expect(await set("expires_at = now()")).toBe(DENIED);
  });

  it("lets an Organization delete its in-flight and expired responses, and the worker only expired ones", async () => {
    const inFlight = await freshKey("in_flight", "1 day");
    const completed = await freshKey("completed", "1 day");
    const expired = await freshKey("completed", "-2 days");
    // An unexpired completed row is outside the delete policy, so nothing is deleted and nothing fails.
    expect(await removed(admin(), "idempotency_keys", completed)).toBe(0);
    expect(await removed(worker(), "idempotency_keys", completed)).toBe(0);
    expect(await removed(worker(), "idempotency_keys", inFlight)).toBe(0);
    expect(await count("idempotency_keys", completed)).toBe(1);
    expect(await removed(admin(), "idempotency_keys", inFlight)).toBe(1);
    expect(await removed(admin(), "idempotency_keys", fx.A.completedKeyId)).toBe(1);
    expect(await removed(worker(), "idempotency_keys", expired)).toBe(1);
    expect(await count("idempotency_keys", expired)).toBe(0);
  });

  it("touches and revokes a session, never un-revokes it, and changes nothing else", async () => {
    const set = (sql: string) =>
      admin().state(`UPDATE sessions SET ${sql} WHERE id = $1`, [fx.A.sessionId]);
    expect(await set("last_seen_at = now()")).toBeNull();
    expect(await set("last_seen_at = now() - interval '1 day'")).toBe(REFUSED);
    expect(await set("token_hash = 'other'")).toBe(DENIED);
    expect(await set("expires_at = now() + interval '1 year'")).toBe(DENIED);
    expect(await set("revoked_at = now()")).toBeNull();
    expect(await set("revoked_at = NULL")).toBe(REFUSED);
  });

  it("lets only the worker delete a session, and only an expired one", async () => {
    const live = await freshSession("1 hour");
    const expired = await freshSession("-2 days");
    expect(await removed(admin(), "sessions", live)).toBe(0);
    expect(await removed(worker(), "sessions", live)).toBe(0);
    expect(await removed(admin(), "sessions", expired)).toBe(0);
    expect(await count("sessions", live)).toBe(1);
    expect(await removed(worker(), "sessions", expired)).toBe(1);
    expect(await count("sessions", expired)).toBe(0);
  });

  it("uses and revokes a link once, and changes nothing else", async () => {
    const set = (sql: string, id = project().magicLinkId) =>
      admin().state(`UPDATE magic_links SET ${sql} WHERE id = $1`, [id]);
    expect(await set("used_at = now()")).toBeNull();
    expect(await set("used_at = now()")).toBe(REFUSED);
    expect(await set("used_at = NULL")).toBe(REFUSED);
    expect(await set("token_hash = 'x'")).toBe(DENIED);
    expect(await set("expires_at = now() + interval '1 year'")).toBe(DENIED);
    expect(await set("assignment_id = NULL")).toBe(DENIED);
    expect(await set("revoked_at = now()")).toBeNull();
    expect(await set("revoked_at = NULL")).toBe(REFUSED);

    const revoked = await freshLink("1 hour");
    expect(await set("revoked_at = now()", revoked)).toBeNull();
    expect(await set("used_at = now()", revoked)).toBe(REFUSED);

    const expired = await freshLink("-2 days");
    expect(await set("used_at = now()", expired)).toBe(REFUSED);
  });

  it("lets only the worker delete a link, and only an expired one", async () => {
    const live = await freshLink("1 hour");
    const expired = await freshLink("-2 days");
    // A bound session deletes nothing, and the worker deletes nothing unexpired.
    expect(await removed(admin(), "magic_links", live)).toBe(0);
    expect(await removed(worker(), "magic_links", live)).toBe(0);
    expect(await removed(admin(), "magic_links", expired)).toBe(0);
    expect(await count("magic_links", live)).toBe(1);
    expect(await removed(worker(), "magic_links", expired)).toBe(1);
    expect(await count("magic_links", expired)).toBe(0);
  });

  it("sends or drops a notice once and never deletes it", async () => {
    const id = project().notificationId;
    const set = (sql: string) =>
      admin().state(`UPDATE notifications SET ${sql} WHERE id = $1`, [id]);
    expect(await set("sent_at = now(), provider_message_id = 'm'")).toBeNull();
    expect(await set("dropped_at = now(), drop_reason = 'closed'")).toBe(REFUSED);
    expect(await set("sent_at = NULL")).toBe(REFUSED);
    expect(await set("key = 'x'")).toBe(DENIED);
    expect(await admin().state("DELETE FROM notifications WHERE id = $1", [id])).toBe(DENIED);
  });

  it("drops a fresh notice once, and holds the delivery columns together", async () => {
    const fresh = async () => {
      const id = uuidv7();
      await admin().query(
        "INSERT INTO notifications (id, organization_id, project_id, case_id, assignment_id, actor_id, kind, key, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, 'overdue', $7, $6)",
        [
          id,
          fx.A.id,
          project().id,
          project().caseId,
          project().assignmentId,
          fx.A.adminActorId,
          `overdue:${id}`,
        ],
      );
      return id;
    };
    const set = (sql: string, id: string) =>
      admin().state(`UPDATE notifications SET ${sql} WHERE id = $1`, [id]);

    const dropped = await fresh();
    expect(await set("dropped_at = now(), drop_reason = 'closed'", dropped)).toBeNull();
    expect(await set("dropped_at = now(), drop_reason = 'case_ended'", dropped)).toBe(REFUSED);

    const other = await fresh();
    expect(await set("drop_reason = 'closed'", other)).toBe(REFUSED);
    expect(await set("dropped_at = now()", other)).toBe(REFUSED);
    expect(await set("provider_message_id = 'm'", other)).toBe(REFUSED);
    expect(await set("sent_at = now(), dropped_at = now(), drop_reason = 'closed'", other)).toBe(
      REFUSED,
    );
    // Each refusal rolled back, so the row can still be sent.
    expect(await set("sent_at = now(), provider_message_id = 'm'", other)).toBeNull();
  });

  it("lets a job change its lease but never its key", async () => {
    const set = (sql: string) =>
      admin().state(`UPDATE jobs SET ${sql} WHERE id = $1`, [project().openJobId]);
    expect(
      await set("locked_at = now(), locked_by = 'worker-1', attempts = attempts + 1"),
    ).toBeNull();
    expect(await set("key = 'other'")).toBe(REFUSED);
  });

  it("cannot update or delete the case history", async () => {
    const id = project().startHistoryId;
    expect(
      await admin().state("UPDATE case_history SET reason = 'edited' WHERE id = $1", [id]),
    ).toBe(DENIED);
    expect(await admin().state("DELETE FROM case_history WHERE id = $1", [id])).toBe(DENIED);
  });

  it("cannot change an attribute value's contents", async () => {
    expect(
      await admin().state(`UPDATE attribute_values SET value = '"x"' WHERE id = $1`, [
        fx.A.partyNameValueId,
      ]),
    ).toBe(DENIED);
  });

  it("closes an open attribute value once and never reopens one", async () => {
    const set = (sql: string, id: string) =>
      admin().state(`UPDATE attribute_values SET ${sql} WHERE id = $1`, [id]);
    expect(await set("active_until = now()", fx.A.partyNameValueId)).toBeNull();
    expect(await set("active_until = now()", fx.A.partyNameValueId)).toBe(REFUSED);
    expect(await set("active_until = NULL", fx.A.closedValueId)).toBe(REFUSED);
  });

  it.each(appendOnlyTables)("cannot update or delete %s", async (table) => {
    const row = fx.rows.find((r) => r.table === table && r.organizationId === fx.A.id);
    if (!row) throw new Error(`no fixture row for ${table}`);
    expect(
      await admin().state(`UPDATE "${table}" SET created_at = now() WHERE id = $1`, [row.id]),
    ).toBe(DENIED);
    expect(await admin().state(`DELETE FROM "${table}" WHERE id = $1`, [row.id])).toBe(DENIED);
  });

  it("supersedes a decision once and changes nothing else on it", async () => {
    const { decisionId, decideHistoryId } = project();
    const set = (sql: string, values: unknown[] = []) =>
      admin().state(`UPDATE decisions SET ${sql} WHERE id = $1`, [decisionId, ...values]);
    expect(await set("outcome = 'x'")).toBe(DENIED);
    expect(await set("superseded_by_history_id = $2", [decideHistoryId])).toBeNull();
    expect(await set("superseded_by_history_id = $2", [decideHistoryId])).toBe(REFUSED);
    expect(await set("superseded_by_history_id = NULL")).toBe(REFUSED);
  });

  it("moves a document version's status forward only", async () => {
    const set = (sql: string) =>
      admin().state(`UPDATE document_versions SET ${sql} WHERE id = $1`, [
        project().documentVersionId,
      ]);
    expect(await set("note = 'x'")).toBe(DENIED);
    expect(await set("status = 'ready'")).toBe(REFUSED);
    expect(await set("status = 'processed'")).toBeNull();
    expect(await set("status = 'received'")).toBe(REFUSED);
    expect(await set("status = 'failed'")).toBe(REFUSED);
    expect(await set("status = 'ready'")).toBeNull();
    expect(await set("status = 'failed', failure_reason = 'late'")).toBe(REFUSED);
  });

  it("records a change at the source once, and the status still moves forward", async () => {
    const id = uuidv7();
    await admin().query(
      "INSERT INTO document_versions (id, organization_id, project_id, document_id, version_number, file_id, source, source_item_id, channel, created_by_actor_id) VALUES ($1, $2, $3, $4, 2, $5, 'drive', 'item-1', 'system', $6)",
      [id, fx.A.id, project().id, project().documentId, project().fileId, fx.A.adminActorId],
    );
    const set = (sql: string, versionId = id) =>
      admin().state(`UPDATE document_versions SET ${sql} WHERE id = $1`, [versionId]);
    expect(await set("source_changed_at = now()", project().documentVersionId)).toBe(REFUSED);
    expect(await set("status = status")).toBe(REFUSED);
    expect(await set("source_changed_at = NULL")).toBe(REFUSED);
    expect(await set("source_changed_at = now()")).toBeNull();
    expect(await set("source_changed_at = now()")).toBe(REFUSED);
    expect(await set("source_changed_at = NULL")).toBe(REFUSED);
    expect(await set("status = 'processed'")).toBeNull();
    expect(await set("status = 'ready'")).toBeNull();
    expect(await set("status = 'processed'")).toBe(REFUSED);
  });

  it("sets ready_at once, in the move to ready", async () => {
    const id = uuidv7();
    await admin().query(
      "INSERT INTO document_versions (id, organization_id, project_id, document_id, version_number, file_id, source, channel, created_by_actor_id) VALUES ($1, $2, $3, $4, 3, $5, 'upload', 'web', $6)",
      [id, fx.A.id, project().id, project().documentId, project().fileId, fx.A.adminActorId],
    );
    const set = (sql: string) =>
      admin().state(`UPDATE document_versions SET ${sql} WHERE id = $1`, [id]);
    expect(await set("ready_at = now()")).toBe(REFUSED);
    expect(await set("status = 'processed', ready_at = now()")).toBe(REFUSED);
    expect(await set("status = 'processed'")).toBeNull();
    expect(await set("ready_at = now()")).toBe(REFUSED);
    expect(await set("status = 'failed', failure_reason = 'x', ready_at = now()")).toBe(REFUSED);
    expect(await set("status = 'ready', ready_at = now()")).toBeNull();
    expect(await set("ready_at = now()")).toBe(REFUSED);
    expect(await set("ready_at = NULL")).toBe(REFUSED);
    expect(
      (
        await admin().one<{ ready: boolean }>(
          "SELECT ready_at IS NOT NULL AS ready FROM document_versions WHERE id = $1",
          [id],
        )
      ).ready,
    ).toBe(true);
  });

  describe("audit packages", () => {
    async function freshPackage() {
      const id = uuidv7();
      await admin().query(
        "INSERT INTO audit_packages (id, organization_id, project_id, case_id, as_of, formats, generated_by_actor_id, created_by_actor_id) VALUES ($1, $2, $3, $4, now(), '{json}', $5, $5)",
        [id, fx.A.id, project().id, project().caseId, fx.A.adminActorId],
      );
      return id;
    }
    const set = (id: string, sql: string, values: unknown[] = []) =>
      admin().state(`UPDATE audit_packages SET ${sql} WHERE id = $1`, [id, ...values]);
    const results =
      "package_hash = repeat('a', 64), manifest_hash = repeat('b', 64), generator_version = 'ofrecord-audit-package/1', generated_at = now()";
    const ready = (id: string) =>
      set(id, `status = 'ready', file_id = $2, ${results}`, [project().auditPackageFileId]);
    const failed = (id: string) =>
      set(id, "status = 'failed', failure_reason = 'The package could not be generated.'");

    it("finishes once as ready with its results, and changes nothing after", async () => {
      const id = await freshPackage();
      expect(await set(id, "status = 'queued'")).toBe(REFUSED);
      expect(await ready(id)).toBeNull();
      expect(await failed(id)).toBe(REFUSED);
      expect(
        await set(
          id,
          "status = 'failed', failure_reason = 'x', file_id = NULL, package_hash = NULL, manifest_hash = NULL, generator_version = NULL, generated_at = NULL",
        ),
      ).toBe(REFUSED);
      expect(await set(id, "package_hash = repeat('c', 64)")).toBe(REFUSED);
    });

    it("finishes once as failed with a reason, and never becomes ready", async () => {
      const id = await freshPackage();
      expect(await failed(id)).toBeNull();
      expect(await ready(id)).toBe(REFUSED);
      expect(
        await set(id, `status = 'ready', failure_reason = NULL, file_id = $2, ${results}`, [
          project().auditPackageFileId,
        ]),
      ).toBe(REFUSED);
    });

    it("holds the results together with the status", async () => {
      const id = await freshPackage();
      expect(await set(id, `status = 'ready', ${results}`)).toBe(REFUSED);
      expect(await set(id, "status = 'ready', file_id = $2", [project().auditPackageFileId])).toBe(
        REFUSED,
      );
      expect(await set(id, "status = 'failed'")).toBe(REFUSED);
      expect(await set(id, `status = 'failed', failure_reason = 'x', ${results}`)).toBe(REFUSED);
      expect(
        await set(
          id,
          `status = 'ready', file_id = $2, ${results.replace("repeat('a', 64)", "'x'")}`,
          [project().auditPackageFileId],
        ),
      ).toBe(REFUSED);
      // Each refusal rolled back, so the row can still finish.
      expect(await ready(id)).toBeNull();
    });

    it("never changes the request and is never deleted", async () => {
      const id = project().auditPackageId;
      expect(await set(id, "as_of = now()")).toBe(DENIED);
      expect(await set(id, "case_id = case_id")).toBe(DENIED);
      expect(await set(id, "formats = '{pdf}'")).toBe(DENIED);
      expect(await set(id, "generated_by_actor_id = created_by_actor_id")).toBe(DENIED);
      expect(await set(id, "job_id = $2", [uuidv7()])).toBe(DENIED);
      expect(await admin().state("DELETE FROM audit_packages WHERE id = $1", [id])).toBe(DENIED);
    });

    it("refuses formats outside the list or none", async () => {
      const insert = (formats: string) =>
        admin().state(
          "INSERT INTO audit_packages (id, organization_id, project_id, case_id, as_of, formats, generated_by_actor_id, created_by_actor_id) VALUES ($1, $2, $3, $4, now(), $5, $6, $6)",
          [uuidv7(), fx.A.id, project().id, project().caseId, formats, fx.A.adminActorId],
        );
      expect(await insert("{}")).toBe(REFUSED);
      expect(await insert("{json,docx}")).toBe(REFUSED);
      expect(await insert("{json,pdf,csv}")).toBeNull();
    });
  });

  describe("pending uploads", () => {
    async function freshUpload(expiresIn: string, confirmed = false) {
      const id = uuidv7();
      await admin().query(
        `INSERT INTO pending_uploads (id, organization_id, project_id, document_id, storage_key, content_type, size_bytes, expires_at, confirmed_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, 'application/pdf', 12, now() + interval '${expiresIn}', ${confirmed ? "now()" : "NULL"}, $6)`,
        [id, fx.A.id, project().id, project().documentId, `uploads/${id}`, fx.A.adminActorId],
      );
      return id;
    }

    it("confirms an upload once and changes nothing else", async () => {
      const set = (sql: string) =>
        admin().state(`UPDATE pending_uploads SET ${sql} WHERE id = $1`, [
          project().pendingUploadId,
        ]);
      expect(await set("confirmed_at = NULL")).toBe(REFUSED);
      expect(await set("confirmed_at = now()")).toBeNull();
      expect(await set("confirmed_at = now()")).toBe(REFUSED);
      expect(await set("confirmed_at = NULL")).toBe(REFUSED);
      expect(await set("expires_at = now() + interval '1 year'")).toBe(DENIED);
      expect(await set("storage_key = 'elsewhere'")).toBe(DENIED);
      expect(await set("document_id = NULL")).toBe(DENIED);
      expect(await set("size_bytes = 1")).toBe(DENIED);
    });

    it("lets only the worker delete an upload, and only an expired one", async () => {
      const live = await freshUpload("1 hour");
      const abandoned = await freshUpload("-1 hour");
      const confirmed = await freshUpload("-1 hour", true);
      expect(await removed(admin(), "pending_uploads", abandoned)).toBe(0);
      expect(await removed(worker(), "pending_uploads", live)).toBe(0);
      // A confirmed row past expiry goes too; its bytes belong to a File, so only the row is removed.
      expect(await removed(worker(), "pending_uploads", confirmed)).toBe(1);
      expect(await removed(worker(), "pending_uploads", abandoned)).toBe(1);
      expect(await count("pending_uploads", live)).toBe(1);
      expect(await count("pending_uploads", confirmed)).toBe(0);
      expect(await count("pending_uploads", abandoned)).toBe(0);
    });
  });

  it("deletes a comment once and never edits it", async () => {
    const id = project().commentId;
    const set = (sql: string) => admin().state(`UPDATE comments SET ${sql} WHERE id = $1`, [id]);
    expect(await set("body = 'x'")).toBe(DENIED);
    expect(await set("deleted_at = now()")).toBeNull();
    expect(await set("deleted_at = now()")).toBe(REFUSED);
    expect(await admin().state("DELETE FROM comments WHERE id = $1", [id])).toBe(DENIED);
  });

  it("deletes only completed jobs", async () => {
    const { openJobId, completedJobId } = project();
    expect(await removed(admin(), "jobs", openJobId)).toBe(0);
    expect(await removed(admin(), "jobs", completedJobId)).toBe(1);
  });
});
