import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TableName, tableGrants, tableNames } from "./grants.ts";
import { uuidv7 } from "./ids.ts";
import { appendOnlyTables } from "./policies.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { inHours, rowOf } from "./testing/rows.ts";
import { type ActingAs, actingAs, type Row } from "./testing/session.ts";

const DENIED = "42501";
const REFUSED = "23514";

/**
 * Written out, so granting an update or delete on one of these edits a reviewed line. Only the
 * removal is held: the per-table refusals below and the grant comparison both follow tableGrants,
 * so nothing else would see one of these become updatable. A table newly made append-only passes
 * (quality sweep, db T-5).
 */
it("keeps every reviewed append-only table append-only", () => {
  // `organizations` left the list in wave 7 (SA-8): whoever manages one renames it, its name alone.
  // `document_types` left it in wave 7 (review B2): whether outside participants may send one, alone.
  // `roles` left it in wave 7 (owner, 27 October): `project.export` switched on a Role, by trigger alone.
  const reviewed: TableName[] = [
    "process_versions",
    "case_participants",
    "renditions",
    "files",
    "form_versions",
    "form_responses",
    "evidence",
    "policy_versions",
    "case_history",
    "delivery_failures",
    "audit_package_cases",
    "audit_package_renewals",
    "comment_versions",
    "comment_resolutions",
    "audit_events",
    "events",
    "chat_interactions",
    "oauth_retired_tokens",
    "draft_events",
    "draft_outcomes",
    "query_runs",
    "permission_rules",
    "case_opens",
    "assignment_notices",
    "page_revisions",
    "text_references",
    "meeting_cases",
    "meeting_consent_events",
    "transcript_segments",
    "platform_summaries",
    "disposals",
    "held_copies",
  ];
  expect(reviewed.filter((t) => !appendOnlyTables.includes(t))).toEqual([]);
});

/** The immutability test in docs/security.md, first in the suite. */
describe.skipIf(!databaseUrl())("immutability as ofrecord_app", () => {
  let client: Client;
  let fx: Fixture;
  const admin = () => actingAs(client, fx.A.admin);
  const worker = () => actingAs(client, { worker: true });
  const project = () => fx.A.projects[0];
  const count = async (table: TableName, id: string) =>
    (await admin().rows(`SELECT id FROM "${table}" WHERE id = $1`, [id])).length;
  const removed = async (s: ActingAs, table: TableName, id: string) =>
    (await s.query(`DELETE FROM "${table}" WHERE id = $1`, [id])).rowCount;
  /** Inserts `row` as A's Admin and returns its id. */
  const fresh = async (table: TableName, row: Row) => {
    expect(await admin().insert(table, row)).toBeNull();
    return row.id as string;
  };

  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client?.end();
  });

  /** A stored response of A's Admin expiring `hours` from now. */
  function freshKey(state: "in_flight" | "completed", hours: number) {
    const id = uuidv7();
    return fresh("idempotency_keys", {
      id,
      organization_id: fx.A.id,
      actor_id: fx.A.adminActorId,
      key: `key-${id}`,
      operation: "create-record",
      request_hash: "2".repeat(64),
      started_at: new Date(),
      ...(state === "completed" ? { state, status: 200, response: {} } : {}),
      expires_at: inHours(hours),
      created_by_actor_id: fx.A.adminActorId,
    });
  }

  const freshLink = (hours: number) =>
    fresh("magic_links", rowOf.magicLink(fx.A, project(), { expires_at: inHours(hours) }));

  // policies.test.ts holds each table's guard to grants.ts; here the guard refuses the owner. First,
  // before any test deletes a fixture row.
  it.each(tableNames.filter((t) => "freeze" in tableGrants[t]))(
    "freezes %s but the granted columns, whatever the role",
    async (table) => {
      const row = fx.rows.find((r) => r.table === table && r.organizationId === fx.A.id);
      if (!row) throw new Error(`no fixture row for ${table}`);
      const { owner } = await admin().one<{ owner: string }>("SELECT session_user AS owner");
      // The owner lifts row security, so only the guard can refuse the change.
      const changed = actingAs(client, fx.A.admin, owner).tx(
        async (c) => {
          await c.query(`ALTER TABLE "${table}" NO FORCE ROW LEVEL SECURITY`);
          const updated = await c.query(
            `UPDATE "${table}" SET created_at = created_at - interval '1 second' WHERE id = $1`,
            [row.id],
          );
          expect(updated.rowCount).toBe(1);
        },
        { commit: false },
      );
      await expect(changed).rejects.toMatchObject({
        code: REFUSED,
        message: expect.stringMatching(new RegExp(`row of ${table}\\b`)),
      });
    },
  );

  it("completes a stored idempotency response once and never changes it", async () => {
    const set = admin().updater("idempotency_keys", fx.A.inFlightKeyId);
    expect(await set("state = 'completed', status = 200, response = '{}'")).toBeNull();
    expect(await set("status = 500")).toBe(REFUSED);
    expect(await set("state = 'in_flight', status = NULL, response = NULL")).toBe(REFUSED);
    expect(await set("request_hash = 'x'")).toBe(DENIED);
    expect(await set("expires_at = now()")).toBe(DENIED);
  });

  it("lets an Organization delete its in-flight and expired responses, and the worker only expired ones", async () => {
    const inFlight = await freshKey("in_flight", 24);
    const completed = await freshKey("completed", 24);
    const expired = await freshKey("completed", -48);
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
    const set = admin().updater("sessions", fx.A.sessionId);
    expect(await set("last_seen_at = now()")).toBeNull();
    expect(await set("last_seen_at = now() - interval '1 day'")).toBe(REFUSED);
    expect(await set("token_hash = 'other'")).toBe(DENIED);
    expect(await set("expires_at = now() + interval '1 year'")).toBe(DENIED);
    expect(await set("revoked_at = now()")).toBeNull();
    expect(await set("revoked_at = NULL")).toBe(REFUSED);
  });

  it("opens, uses, and revokes a link once, and changes nothing else", async () => {
    const set = admin().updater("magic_links", project().magicLinkId);
    expect(await set("opened_at = now()")).toBeNull();
    expect(await set("opened_at = now() + interval '1 hour'")).toBe(REFUSED);
    expect(await set("opened_at = NULL")).toBe(REFUSED);
    expect(await set("used_at = now()")).toBeNull();
    expect(await set("used_at = now()")).toBe(REFUSED);
    expect(await set("used_at = NULL")).toBe(REFUSED);
    expect(await set("token_hash = 'x'")).toBe(DENIED);
    expect(await set("expires_at = now() + interval '1 year'")).toBe(DENIED);
    expect(await set("assignment_id = NULL")).toBe(DENIED);
    expect(await set("revoked_at = now()")).toBeNull();
    expect(await set("revoked_at = NULL")).toBe(REFUSED);

    const revoked = admin().updater("magic_links", await freshLink(1));
    expect(await revoked("revoked_at = now()")).toBeNull();
    expect(await revoked("used_at = now()")).toBe(REFUSED);

    const expired = admin().updater("magic_links", await freshLink(-48));
    expect(await expired("used_at = now()")).toBe(REFUSED);
  });

  const expiring: Record<"sessions" | "magic_links" | "pending_uploads", (hours: number) => Row> = {
    sessions: (hours) => rowOf.session(fx.A, { expires_at: inHours(hours) }),
    magic_links: (hours) => rowOf.magicLink(fx.A, project(), { expires_at: inHours(hours) }),
    pending_uploads: (hours) =>
      rowOf.pendingUpload(fx.A, project(), { expires_at: inHours(hours) }),
  };

  it.each(Object.keys(expiring) as (keyof typeof expiring)[])(
    "lets only the worker see and delete %s, and only expired ones",
    async (table) => {
      const live = await fresh(table, expiring[table](1));
      const expired = await fresh(table, expiring[table](-48));
      const seen = await worker().ids(table);
      expect(seen).toContain(expired);
      expect(seen).not.toContain(live);
      // A bound session deletes nothing, and the worker deletes nothing unexpired.
      expect(await removed(admin(), table, live)).toBe(0);
      expect(await removed(worker(), table, live)).toBe(0);
      expect(await removed(admin(), table, expired)).toBe(0);
      expect(await count(table, live)).toBe(1);
      expect(await removed(worker(), table, expired)).toBe(1);
      expect(await count(table, expired)).toBe(0);
    },
  );

  it("sends or drops a notice once and never deletes it", async () => {
    const id = project().notificationId;
    const set = admin().updater("notifications", id);
    expect(await set("sent_at = now(), provider_message_id = 'm'")).toBeNull();
    expect(await set("dropped_at = now(), drop_reason = 'closed'")).toBe(REFUSED);
    expect(await set("sent_at = NULL")).toBe(REFUSED);
    expect(await set("key = 'x'")).toBe(DENIED);
    expect(await admin().state("DELETE FROM notifications WHERE id = $1", [id])).toBe(DENIED);
  });

  it("drops a fresh notice once, and holds the delivery columns together", async () => {
    const freshNotice = async () => {
      const id = uuidv7();
      const row = rowOf.notification(fx.A, project(), {
        id,
        kind: "overdue",
        key: `overdue:${id}`,
      });
      // Written by the System Actor alone, as every notice is.
      expect(await actingAs(client, fx.A.system).insert("notifications", row)).toBeNull();
      return admin().updater("notifications", id);
    };

    const dropped = await freshNotice();
    expect(await dropped("dropped_at = now(), drop_reason = 'closed'")).toBeNull();
    expect(await dropped("dropped_at = now(), drop_reason = 'case_ended'")).toBe(REFUSED);

    const other = await freshNotice();
    expect(await other("drop_reason = 'closed'")).toBe(REFUSED);
    expect(await other("dropped_at = now()")).toBe(REFUSED);
    expect(await other("provider_message_id = 'm'")).toBe(REFUSED);
    expect(await other("sent_at = now(), dropped_at = now(), drop_reason = 'closed'")).toBe(
      REFUSED,
    );
    // Each refusal rolled back, so the row can still be sent.
    expect(await other("sent_at = now(), provider_message_id = 'm'")).toBeNull();
  });

  it("lets a job change its lease, and its key only to none", async () => {
    const set = admin().updater("jobs", project().openJobId);
    expect(
      await set("locked_at = now(), locked_by = 'worker-1', attempts = attempts + 1"),
    ).toBeNull();
    expect(await set("key = 'other'")).toBe(REFUSED);
    expect(await set("key = NULL")).toBeNull();
    expect(await set("key = 'again'")).toBe(REFUSED);
  });

  it("cannot update or delete the case history", async () => {
    const id = project().startHistoryId;
    expect(await admin().updater("case_history", id)("reason = 'edited'")).toBe(DENIED);
    expect(await admin().updater("case_history", id)("check_overrides = '[]'")).toBe(DENIED);
    expect(await admin().state("DELETE FROM case_history WHERE id = $1", [id])).toBe(DENIED);
  });

  it("cannot change an attribute value's contents", async () => {
    expect(await admin().updater("attribute_values", fx.A.partyNameValueId)(`value = '"x"'`)).toBe(
      DENIED,
    );
  });

  it("closes an open attribute value once and never reopens one", async () => {
    const open = admin().updater("attribute_values", fx.A.partyNameValueId);
    expect(await open("active_until = now()")).toBeNull();
    expect(await open("active_until = now()")).toBe(REFUSED);
    expect(
      await admin().updater("attribute_values", fx.A.closedValueId)("active_until = NULL"),
    ).toBe(REFUSED);
  });

  it.each(appendOnlyTables)("cannot update or delete %s", async (table) => {
    const row = fx.rows.find((r) => r.table === table && r.organizationId === fx.A.id);
    if (!row) throw new Error(`no fixture row for ${table}`);
    expect(await admin().updater(table, row.id)("created_at = now()")).toBe(DENIED);
    expect(await admin().state(`DELETE FROM "${table}" WHERE id = $1`, [row.id])).toBe(DENIED);
  });

  // The owner, whom privileges do not bind, meets the append-only guard too (db C-13).
  it.each(appendOnlyTables)(
    "refuses the owner an update, delete or truncate of %s",
    async (table) => {
      const row = fx.rows.find((r) => r.table === table && r.organizationId === fx.A.id);
      if (!row) throw new Error(`no fixture row for ${table}`);
      const { owner } = await admin().one<{ owner: string }>("SELECT session_user AS owner");
      const asOwner = (statement: string, values: unknown[] = []) =>
        actingAs(client, fx.A.admin, owner).tx(
          async (c) => {
            await c.query(`ALTER TABLE "${table}" NO FORCE ROW LEVEL SECURITY`);
            await c.query(statement, values);
          },
          { commit: false },
        );
      const refused = { code: REFUSED, message: `A row of ${table} is never changed or removed.` };
      await expect(
        asOwner(`UPDATE "${table}" SET created_at = created_at WHERE id = $1`, [row.id]),
      ).rejects.toMatchObject(refused);
      await expect(asOwner(`DELETE FROM "${table}" WHERE id = $1`, [row.id])).rejects.toMatchObject(
        refused,
      );
      // CASCADE, so a table another references reaches its guard rather than the reference check.
      await expect(asOwner(`TRUNCATE "${table}" CASCADE`)).rejects.toMatchObject(refused);
    },
  );

  it("supersedes a decision once and changes nothing else on it", async () => {
    const { decisionId, decideHistoryId } = project();
    const set = admin().updater("decisions", decisionId);
    expect(await set("outcome = 'x'")).toBe(DENIED);
    expect(await set("check_run_ids = '{}'")).toBe(DENIED);
    expect(await set("asks = '[]'::jsonb")).toBe(DENIED);
    expect(await set("superseded_by_history_id = $2", [decideHistoryId])).toBeNull();
    expect(await set("superseded_by_history_id = $2", [decideHistoryId])).toBe(REFUSED);
    expect(await set("superseded_by_history_id = NULL")).toBe(REFUSED);
  });

  it("joins a check run to a case once and changes nothing else", async () => {
    const id = await fresh("check_runs", rowOf.checkRun(fx.A, project()));
    const set = admin().updater("check_runs", id);
    expect(await set("result = 'clear'")).toBe(DENIED);
    expect(await set("case_id = $2", [project().caseId])).toBeNull();
    expect(await set("case_id = $2", [project().caseId])).toBe(REFUSED);
    expect(await set("case_id = NULL")).toBe(REFUSED);
    expect(await admin().state('DELETE FROM "check_runs" WHERE id = $1', [id])).toBe(DENIED);
  });

  it("moves a document version's status forward only", async () => {
    const set = admin().updater("document_versions", project().documentVersionId);
    expect(await set("note = 'x'")).toBe(DENIED);
    expect(await set("status = 'ready'")).toBe(REFUSED);
    expect(await set("status = 'processed'")).toBeNull();
    expect(await set("status = 'received'")).toBe(REFUSED);
    expect(await set("status = 'failed'")).toBe(REFUSED);
    expect(await set("status = 'ready'")).toBeNull();
    expect(await set("status = 'failed', failure_reason = 'late'")).toBe(REFUSED);
  });

  it("records a change at the source once, and the status still moves forward", async () => {
    const id = await fresh(
      "document_versions",
      rowOf.documentVersion(fx.A, project(), {
        source: "drive",
        source_item_id: "item-1",
        channel: "system",
      }),
    );
    const set = admin().updater("document_versions", id);
    expect(
      await admin().updater(
        "document_versions",
        project().documentVersionId,
      )("source_changed_at = now()"),
    ).toBe(REFUSED);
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
    const id = await fresh(
      "document_versions",
      rowOf.documentVersion(fx.A, project(), { version_number: 3 }),
    );
    const set = admin().updater("document_versions", id);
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
    type Set = ReturnType<ActingAs["updater"]>;
    const freshPackage = async () =>
      admin().updater(
        "audit_packages",
        await fresh("audit_packages", rowOf.auditPackage(fx.A, project())),
      );
    const results =
      "package_hash = repeat('a', 64), manifest_hash = repeat('b', 64), generator_version = 'ofrecord-audit-package/6', generated_at = now()";
    const ready = (set: Set) =>
      set(`status = 'ready', file_id = $2, ${results}`, [project().auditPackageFileId]);
    const failed = (set: Set) =>
      set("status = 'failed', failure_reason = 'The package could not be generated.'");

    it("finishes once as ready with its results, and changes nothing after", async () => {
      const set = await freshPackage();
      expect(await set("status = 'queued'")).toBe(REFUSED);
      expect(await ready(set)).toBeNull();
      expect(await failed(set)).toBe(REFUSED);
      expect(
        await set(
          "status = 'failed', failure_reason = 'x', file_id = NULL, package_hash = NULL, manifest_hash = NULL, generator_version = NULL, generated_at = NULL",
        ),
      ).toBe(REFUSED);
      expect(await set("package_hash = repeat('c', 64)")).toBe(REFUSED);
    });

    it("finishes once as failed with a reason, and never becomes ready", async () => {
      const set = await freshPackage();
      expect(await failed(set)).toBeNull();
      expect(await ready(set)).toBe(REFUSED);
      expect(
        await set(`status = 'ready', failure_reason = NULL, file_id = $2, ${results}`, [
          project().auditPackageFileId,
        ]),
      ).toBe(REFUSED);
    });

    it("holds the results together with the status", async () => {
      const set = await freshPackage();
      expect(await set(`status = 'ready', ${results}`)).toBe(REFUSED);
      expect(await set("status = 'ready', file_id = $2", [project().auditPackageFileId])).toBe(
        REFUSED,
      );
      expect(await set("status = 'failed'")).toBe(REFUSED);
      expect(await set(`status = 'failed', failure_reason = 'x', ${results}`)).toBe(REFUSED);
      expect(
        await set(`status = 'ready', file_id = $2, ${results.replace("repeat('a', 64)", "'x'")}`, [
          project().auditPackageFileId,
        ]),
      ).toBe(REFUSED);
      // Each refusal rolled back, so the row can still finish.
      expect(await ready(set)).toBeNull();
    });

    it("never changes the request and is never deleted", async () => {
      const id = project().auditPackageId;
      const set = admin().updater("audit_packages", id);
      expect(await set("as_of = now()")).toBe(DENIED);
      expect(await set("case_id = case_id")).toBe(DENIED);
      expect(await set("case_filter = NULL")).toBe(DENIED);
      expect(await set("formats = '{pdf}'")).toBe(DENIED);
      expect(await admin().state("DELETE FROM audit_packages WHERE id = $1", [id])).toBe(DENIED);
    });

    it("refuses formats outside the list or none", async () => {
      const insert = (formats: string[]) =>
        admin().insert("audit_packages", rowOf.auditPackage(fx.A, project(), { formats }));
      expect(await insert([])).toBe(REFUSED);
      expect(await insert(["json", "docx"])).toBe(REFUSED);
      expect(await insert(["json", "pdf", "csv"])).toBeNull();
    });
  });

  it("confirms an upload once and changes nothing else", async () => {
    const set = admin().updater("pending_uploads", project().pendingUploadId);
    // Kept longer only while a new case's form holds it, unconfirmed (wave 7); this one is not.
    expect(await set("expires_at = now() + interval '1 year'")).toBe(REFUSED);
    // Read once: its hash, size and text are set together, then never again.
    expect(await set("sha256 = $2, read_size = 1, read_at = now()", ["a".repeat(64)])).toBeNull();
    expect(await set("sha256 = $2", ["b".repeat(64)])).toBe(REFUSED);
    expect(await set("confirmed_at = now()")).toBeNull();
    expect(await set("confirmed_at = now()")).toBe(REFUSED);
    expect(await set("confirmed_at = NULL")).toBe(REFUSED);
    expect(await set("expires_at = now() + interval '1 year'")).toBe(REFUSED);
    expect(await set("storage_key = 'elsewhere'")).toBe(DENIED);
    expect(await set("document_id = NULL")).toBe(DENIED);
    expect(await set("size_bytes = 1")).toBe(DENIED);
  });

  it("deletes a comment once, naming who deleted it, and never edits it", async () => {
    const id = project().commentId;
    const set = admin().updater("comments", id);
    const by = [fx.A.adminActorId];
    expect(await set("deleted_at = now()")).toBe(REFUSED);
    expect(await set("deleted_by_actor_id = $2", by)).toBe(REFUSED);
    expect(await set("deleted_at = now(), deleted_by_actor_id = $2", by)).toBeNull();
    expect(await set("deleted_at = now(), deleted_by_actor_id = $2", by)).toBe(REFUSED);
    expect(await admin().state("DELETE FROM comments WHERE id = $1", [id])).toBe(DENIED);
  });

  it("keeps every version of a comment's body as written", async () => {
    const id = project().commentVersionId;
    expect(await admin().updater("comment_versions", id)("body = 'x'")).toBe(DENIED);
    expect(await admin().state("DELETE FROM comment_versions WHERE id = $1", [id])).toBe(DENIED);
  });

  it("keeps every resolve and reopen of a thread as written", async () => {
    const id = project().commentResolutionId;
    expect(await admin().updater("comment_resolutions", id)("resolved = false")).toBe(DENIED);
    expect(await admin().state("DELETE FROM comment_resolutions WHERE id = $1", [id])).toBe(DENIED);
  });

  it("revokes a role grant once and changes nothing else", async () => {
    const seeded = fx.rows.find((r) => r.table === "role_grants" && r.organizationId === fx.A.id);
    if (!seeded) throw new Error("no fixture row for role_grants");
    const held = await admin().one<{ member_id: string; role_id: string }>(
      "SELECT member_id, role_id FROM role_grants WHERE id = $1",
      [seeded.id],
    );
    const id = await fresh("role_grants", {
      id: uuidv7(),
      organization_id: fx.A.id,
      ...held,
      project_id: project().id,
      created_by_actor_id: fx.A.adminActorId,
    });
    const set = admin().updater("role_grants", id);
    expect(await set("revoked_at = NULL")).toBe(REFUSED);
    expect(await set("role_id = role_id")).toBe(DENIED);
    expect(await set("project_id = NULL")).toBe(DENIED);
    expect(await set("revoked_at = now()")).toBeNull();
    expect(await set("revoked_at = now()")).toBe(REFUSED);
    expect(await set("revoked_at = NULL")).toBe(REFUSED);
    expect(await admin().state("DELETE FROM role_grants WHERE id = $1", [id])).toBe(DENIED);
  });

  it("revokes an actor grant once and changes nothing else", async () => {
    // The Check Actor's grant in the Project, the one in force there.
    const id = fx.rows.find(
      (r) => r.table === "actor_grants" && r.values.actor_id === fx.A.checkActorId,
    )?.id as string;
    const set = admin().updater("actor_grants", id);
    expect(await set("revoked_at = NULL")).toBe(REFUSED);
    expect(await set("permission = 'project.write'")).toBe(DENIED);
    expect(await set("revoked_at = now()")).toBeNull();
    expect(await set("revoked_at = now()")).toBe(REFUSED);
    expect(await admin().state("DELETE FROM actor_grants WHERE id = $1", [id])).toBe(DENIED);
  });

  it("revokes a delegation once and changes nothing else", async () => {
    const set = admin().updater("delegations", project().delegationId);
    expect(await set("revoked_at = NULL")).toBe(REFUSED);
    expect(await set("revoked_at = created_at - interval '1 second'")).toBe(REFUSED);
    expect(await set("ends_at = now()")).toBe(DENIED);
    expect(await set("to_actor_id = from_actor_id")).toBe(DENIED);
    expect(await set("revoked_at = now()")).toBeNull();
    expect(await set("revoked_at = now()")).toBe(REFUSED);
    expect(await set("revoked_at = NULL")).toBe(REFUSED);
    expect(
      await admin().state("DELETE FROM delegations WHERE id = $1", [project().delegationId]),
    ).toBe(DENIED);
  });

  /** A fixture row of A's in `table`. */
  const seeded = (table: TableName) => {
    const row = fx.rows.find((r) => r.table === table && r.organizationId === fx.A.id);
    if (!row) throw new Error(`no fixture row for ${table}`);
    return row.id;
  };

  it("never restores a revoked credential (db C-5)", async () => {
    const grant = admin().updater("oauth_grants", seeded("oauth_grants"));
    expect(await grant("code_used_at = now()")).toBe(REFUSED);
    expect(await grant("revoked_at = now()")).toBeNull();
    expect(await grant("revoked_at = NULL")).toBe(REFUSED);
    expect(await grant("revoked_at = now()")).toBe(REFUSED);
    const token = admin().updater("installation_tokens", seeded("installation_tokens"));
    expect(await token("revoked_at = now()")).toBeNull();
    expect(await token("revoked_at = NULL")).toBe(REFUSED);
  });

  it("sets a page's Document once and never replaces or clears it (db C-7)", async () => {
    const { pageId, documentId, id: projectId } = project();
    const other = await fresh("documents", {
      id: uuidv7(),
      organization_id: fx.A.id,
      project_id: projectId,
      document_type_slug: fx.A.documentTypeSlug,
      name: "Another",
      created_by_actor_id: fx.A.adminActorId,
    });
    const set = admin().updater("pages", pageId);
    expect(await set("document_id = $2", [documentId])).toBeNull();
    expect(await set("document_id = $2", [other])).toBe(REFUSED);
    expect(await set("document_id = NULL")).toBe(REFUSED);
  });

  // As the owner, so the guard alone refuses, as `guard_frozen_columns` does above. Each column on
  // its own: every one is set, then that one alone is cleared (review S4).
  const setOnceColumns = tableNames.flatMap((table) =>
    ((tableGrants[table] as { setOnce?: readonly string[] }).setOnce ?? []).map(
      (column) => [table, column] as const,
    ),
  );
  it.each(setOnceColumns)(
    "never changes %s.%s once set, whatever the role",
    async (table, column) => {
      const columns: readonly string[] = (tableGrants[table] as { setOnce: readonly string[] })
        .setOnce;
      // An Actor's column is set to the row's author, a page's Document to one of its Project's,
      // any other to an instant.
      const value = (c: string) =>
        c.endsWith("_actor_id")
          ? "created_by_actor_id"
          : c === "document_id"
            ? `(SELECT d.id FROM documents d WHERE d.project_id = "${table}".project_id LIMIT 1)`
            : "now()";
      const id = seeded(table);
      const { owner } = await admin().one<{ owner: string }>("SELECT session_user AS owner");
      const changed = actingAs(client, fx.A.admin, owner).tx(
        async (c) => {
          await c.query(`ALTER TABLE "${table}" NO FORCE ROW LEVEL SECURITY`);
          // The table's own guards stay out of the way, so the refusal is the set-once guard's.
          await c.query(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
          await c.query(`ALTER TABLE "${table}" ENABLE TRIGGER ${table}_set_once`);
          const set = columns.map((col) => `${col} = COALESCE(${col}, ${value(col)})`).join(", ");
          await c.query(`UPDATE "${table}" SET ${set} WHERE id = $1`, [id]);
          await c.query(`UPDATE "${table}" SET ${column} = NULL WHERE id = $1`, [id]);
        },
        { commit: false },
      );
      await expect(changed).rejects.toMatchObject({
        code: REFUSED,
        message: `${column} is set once on a row of ${table}.`,
      });
    },
  );

  describe("a resolved Draft (db C-6)", () => {
    /** A Draft of A's Admin on the Case, discarded with a reason; its outcome not yet counted. */
    const discarded = () =>
      fresh("drafts", {
        id: uuidv7(),
        organization_id: fx.A.id,
        project_id: project().id,
        case_id: project().caseId,
        owner_actor_id: fx.A.adminActorId,
        operation: "create-comment",
        input: { case_id: project().caseId, body: "Discarded words." },
        // Its own input, so two of these undone are two open Drafts.
        input_hash: uuidv7().replaceAll("-", "").padEnd(64, "0"),
        base_version: 2,
        drafted_via: "mcp:example",
        why: ["text"],
        decision: {
          effect: "draft",
          rule: { layer: "builtin", id: "text", version: 1 },
          matched: [],
        },
        confirmation: "Add a comment.",
        status: "discarded",
        discard_reason: "Not needed.",
        resolved_at: new Date(),
        resolved_by_actor_id: fx.A.adminActorId,
        created_by_actor_id: fx.A.adminActorId,
      });
    const UNDO =
      "status = 'open', discard_reason = NULL, resolved_at = NULL, resolved_by_actor_id = NULL";

    it("keeps who sent it, when, and through which channel", async () => {
      const sent = fx.rows.find(
        (r) => r.table === "drafts" && r.organizationId === fx.A.id && r.values.status === "sent",
      );
      if (!sent) throw new Error("no sent Draft of A's");
      const set = admin().updater("drafts", sent.id);
      expect(await set("resolved_at = now()")).toBe(REFUSED);
      expect(await set("resolved_by_actor_id = $2", [fx.A.systemActorId])).toBe(REFUSED);
      expect(await set("sent_channel = 'api'")).toBe(REFUSED);
    });

    it("keeps why it was discarded, and is undone only as it was", async () => {
      const set = admin().updater("drafts", await discarded());
      expect(await set("discard_reason = 'Rewritten.'")).toBe(REFUSED);
      expect(await set("resolved_at = now()")).toBe(REFUSED);
      expect(await set(UNDO)).toBeNull();
      // Undoing changes nothing else: the Undo's own branch refuses before any constraint does.
      const other = await discarded();
      expect(
        await admin().error(`UPDATE drafts SET ${UNDO}, sent_channel = 'web' WHERE id = $1`, [
          other,
        ]),
      ).toMatch(/discarded draft does not change/);
      expect(
        await admin().updater("drafts", other)(`${UNDO}, amended_input = '{"body": "x"}'`),
      ).toBe(REFUSED);
      expect(await admin().updater("drafts", other)(UNDO)).toBeNull();
    });
  });

  describe("an assistant turn and a case brief change only while they run (quality F-1, F-7)", () => {
    const conversation = () =>
      fx.rows.find((r) => r.table === "conversations" && r.organizationId === fx.A.id)?.id ?? "";
    /** An answer of A's Admin in the fixture's conversation, `running` or ended. */
    const turn = (status: string) =>
      fresh("conversation_turns", {
        id: uuidv7(),
        organization_id: fx.A.id,
        conversation_id: conversation(),
        role: "assistant",
        text: status === "running" ? "" : "An answer.",
        status,
        adapter: status === "running" ? null : "fixture",
        started_at: new Date(),
        created_by_actor_id: fx.A.adminActorId,
      });
    /** A brief of A's Admin on the Case, `drafting` or ended. */
    const brief = (status: string) =>
      fresh("case_briefs", {
        id: uuidv7(),
        organization_id: fx.A.id,
        project_id: project().id,
        case_id: project().caseId,
        owner_actor_id: fx.A.adminActorId,
        trigger: "person",
        status,
        ...(status === "ready"
          ? {
              basis: { case_version: 2, items: 0 },
              basis_hash: "5".repeat(64),
              adapter: "fixture",
              model_name: "fixture",
              model_version: "1",
              made_at: new Date(),
            }
          : {}),
        created_by_actor_id: fx.A.adminActorId,
      });

    it("lets a running turn take its answer, and an ended one change nothing", async () => {
      const running = admin().updater("conversation_turns", await turn("running"));
      expect(await running('work_log = \'[{"operation": "set-fact"}]\'')).toBeNull();
      expect(await running("text = 'Done.', status = 'completed', adapter = 'fixture'")).toBeNull();
      expect(await running("text = 'Again.'")).toBe(REFUSED);
      for (const status of ["stopped", "failed"]) {
        const ended = admin().updater("conversation_turns", await turn(status));
        expect(await ended("text = 'Changed.'")).toBe(REFUSED);
        expect(await ended("status = 'running'")).toBe(REFUSED);
      }
      // Never its conversation, its author, or when it started, even while it runs.
      expect(
        await admin().updater("conversation_turns", await turn("running"))("started_at = now()"),
      ).toBe(DENIED);
    });

    it("lets a drafting brief name its Drafts and end, and an ended one change nothing", async () => {
      const drafting = admin().updater("case_briefs", await brief("drafting"));
      expect(await drafting("dropped_lines = 1")).toBeNull();
      expect(await drafting("status = 'failed'")).toBeNull();
      expect(await drafting("status = 'drafting'")).toBe(REFUSED);
      const ready = admin().updater("case_briefs", await brief("ready"));
      expect(await ready("dropped_lines = 2")).toBe(REFUSED);
      expect(await ready("made_at = now()")).toBe(REFUSED);
    });

    it("keeps an ended turn and a ready brief from the owner too, and lets the owner remove neither", async () => {
      const { owner } = await admin().one<{ owner: string }>("SELECT session_user AS owner");
      const asOwner = (table: string, statement: string, id: string) =>
        actingAs(client, fx.A.admin, owner).tx(
          async (c) => {
            await c.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`);
            await c.query(statement, statement.includes("$1") ? [id] : []);
          },
          { commit: false },
        );
      const turnId = await turn("completed");
      await expect(
        asOwner(
          "conversation_turns",
          `UPDATE conversation_turns SET text = 'Rewritten.' WHERE id = $1`,
          turnId,
        ),
      ).rejects.toMatchObject({ code: REFUSED, message: "A completed turn does not change." });
      const briefId = await brief("ready");
      await expect(
        asOwner("case_briefs", `UPDATE case_briefs SET dropped_lines = 9 WHERE id = $1`, briefId),
      ).rejects.toMatchObject({ code: REFUSED, message: "A ready brief does not change." });
      for (const [table, id] of [
        ["conversation_turns", turnId],
        ["case_briefs", briefId],
      ] as const) {
        await expect(
          asOwner(table, `DELETE FROM ${table} WHERE id = $1`, id),
        ).rejects.toMatchObject({ code: REFUSED });
        await expect(asOwner(table, `TRUNCATE ${table} CASCADE`, id)).rejects.toMatchObject({
          code: REFUSED,
        });
      }
    });
  });

  it("moves a read marker forward only", async () => {
    const marker = fx.rows.find(
      (r) => r.table === "case_reads" && r.values.actor_id === fx.A.adminActorId,
    );
    if (!marker) throw new Error("no read marker of A's Admin");
    const set = admin().updater("case_reads", marker.id);
    expect(await set("read_through = read_through + interval '1 minute'")).toBeNull();
    expect(await set("read_through = read_through")).toBeNull();
    expect(await set("read_through = read_through - interval '1 second'")).toBe(REFUSED);
  });

  it("leaves a Case's version to its history", async () => {
    expect(await admin().updater("cases", project().caseId)("version = version + 1")).toBe(DENIED);
  });

  it("never updates a webhook delivery's try, and lets the worker alone delete a try made 30 days ago (DB3)", async () => {
    const attempt = fx.rows.find(
      (r) => r.table === "webhook_delivery_attempts" && r.organizationId === fx.A.id,
    )?.id as string;
    // A try is what was sent and answered: no role changes it.
    expect(await admin().updater("webhook_delivery_attempts", attempt)("status_code = 200")).toBe(
      DENIED,
    );
    expect(await worker().updater("webhook_delivery_attempts", attempt)("status_code = 200")).toBe(
      DENIED,
    );
    // A fresh try is no one's to delete; the Organization's own session never deletes one.
    expect(await removed(admin(), "webhook_delivery_attempts", attempt)).toBe(0);
    expect(await removed(worker(), "webhook_delivery_attempts", attempt)).toBe(0);
    const { owner } = await admin().one<{ owner: string }>("SELECT session_user AS owner");
    const aged = await actingAs(client, { worker: true }, owner).tx(
      async (c) => {
        await c.query(`ALTER TABLE "webhook_delivery_attempts" NO FORCE ROW LEVEL SECURITY`);
        await c.query(
          "UPDATE webhook_delivery_attempts SET created_at = now() - interval '31 days' WHERE id = $1",
          [attempt],
        );
        await c.query(`ALTER TABLE "webhook_delivery_attempts" FORCE ROW LEVEL SECURITY`);
        await c.query("SET LOCAL ROLE ofrecord_app");
        return (await c.query("DELETE FROM webhook_delivery_attempts WHERE id = $1", [attempt]))
          .rowCount;
      },
      { commit: false },
    );
    expect(aged).toBe(1);
  });

  it("lets the worker delete a settled delivery last tried 30 days ago, never one still being tried (DB3)", async () => {
    const [delivery] = fx.rows.filter(
      (r) => r.table === "webhook_deliveries" && r.organizationId === fx.A.id,
    );
    const id = delivery?.id as string;
    expect(await removed(admin(), "webhook_deliveries", id)).toBe(0);
    const { owner } = await admin().one<{ owner: string }>("SELECT session_user AS owner");
    const purge = (status: "pending" | "failed") =>
      actingAs(client, { worker: true }, owner).tx(
        async (c) => {
          await c.query(`ALTER TABLE "webhook_deliveries" NO FORCE ROW LEVEL SECURITY`);
          await c.query(
            "ALTER TABLE webhook_deliveries DISABLE TRIGGER webhook_deliveries_set_updated_at",
          );
          await c.query(
            "UPDATE webhook_deliveries SET status = $2, updated_at = now() - interval '31 days' WHERE id = $1",
            [id, status],
          );
          await c.query(
            "ALTER TABLE webhook_deliveries ENABLE TRIGGER webhook_deliveries_set_updated_at",
          );
          await c.query(`ALTER TABLE "webhook_deliveries" FORCE ROW LEVEL SECURITY`);
          await c.query(`ALTER TABLE "webhook_delivery_attempts" NO FORCE ROW LEVEL SECURITY`);
          await c.query(
            "UPDATE webhook_delivery_attempts SET created_at = now() - interval '31 days' WHERE delivery_id = $1",
            [id],
          );
          await c.query(`ALTER TABLE "webhook_delivery_attempts" FORCE ROW LEVEL SECURITY`);
          // Then as the worker purges (packages/service/src/sql.ts, purgeDeliveryLog).
          await c.query("SET LOCAL ROLE ofrecord_app");
          await c.query("DELETE FROM webhook_delivery_attempts WHERE delivery_id = $1", [id]);
          return (await c.query("DELETE FROM webhook_deliveries WHERE id = $1", [id])).rowCount;
        },
        { commit: false },
      );
    expect(await purge("pending")).toBe(0);
    expect(await purge("failed")).toBe(1);
  });

  it("deletes only completed jobs", async () => {
    const { openJobId, completedJobId } = project();
    expect(await removed(admin(), "jobs", openJobId)).toBe(0);
    expect(await removed(admin(), "jobs", completedJobId)).toBe(1);
  });
});
