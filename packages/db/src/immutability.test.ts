import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendOnlyTables } from "./grants.ts";
import { uuidv7 } from "./ids.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { rows, sqlState, withRole } from "./testing/session.ts";

const APP = "ofrecord_app";
const DENIED = "42501";
const REFUSED = "23514";

/** The immutability test in docs/security.md, first in the suite. */
describe.skipIf(!databaseUrl())("immutability as ofrecord_app", () => {
  let client: Client;
  let fx: Fixture;
  const session = () => ({ actorId: fx.A.adminActorId, organizationId: fx.A.id });
  const project = () => fx.A.projects[0] as Fixture["A"]["projects"][number];

  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client.end();
  });

  it("completes a stored idempotency response once and never changes it", async () => {
    const id = fx.A.inFlightKeyId;
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE idempotency_keys SET state = 'completed', status = 200, response = '{}' WHERE id = $1",
        [id],
      ),
    ).toBeNull();
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE idempotency_keys SET status = 500 WHERE id = $1",
        [id],
      ),
    ).toBe(REFUSED);
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE idempotency_keys SET request_hash = 'x' WHERE id = $1",
        [id],
      ),
    ).toBe(DENIED);
    expect(
      await sqlState(client, APP, session(), "DELETE FROM idempotency_keys WHERE id = $1", [id]),
    ).toBeNull();
    // Unexpired rows are outside the delete policy, so nothing is deleted and nothing fails.
    expect(
      await rows(client, APP, session(), "SELECT id FROM idempotency_keys WHERE id = $1", [id]),
    ).toHaveLength(1);
    expect(
      await sqlState(client, APP, session(), "DELETE FROM idempotency_keys WHERE id = $1", [
        fx.A.completedKeyId,
      ]),
    ).toBeNull();
    expect(
      await rows(client, APP, session(), "SELECT id FROM idempotency_keys WHERE id = $1", [
        fx.A.completedKeyId,
      ]),
    ).toHaveLength(0);
  });

  it("touches and revokes a session, never un-revokes it, and changes nothing else", async () => {
    const id = fx.A.sessionId;
    const set = (sql: string) =>
      sqlState(client, APP, session(), `UPDATE sessions SET ${sql} WHERE id = $1`, [id]);
    expect(await set("last_seen_at = now()")).toBeNull();
    expect(await set("last_seen_at = now() - interval '1 day'")).toBe(REFUSED);
    expect(await set("token_hash = 'other'")).toBe(DENIED);
    expect(await set("expires_at = now() + interval '1 year'")).toBe(DENIED);
    expect(await set("revoked_at = now()")).toBeNull();
    expect(await set("revoked_at = NULL")).toBe(REFUSED);
    // Only the worker deletes, and only an expired session; a bound session's delete touches nothing.
    expect(
      await sqlState(client, APP, session(), "DELETE FROM sessions WHERE id = $1", [id]),
    ).toBeNull();
    expect(
      await rows(client, APP, session(), "SELECT id FROM sessions WHERE id = $1", [id]),
    ).toHaveLength(1);
    expect(
      await sqlState(client, APP, { worker: true }, "DELETE FROM sessions WHERE id = $1", [id]),
    ).toBeNull();
    expect(
      await rows(client, APP, session(), "SELECT id FROM sessions WHERE id = $1", [id]),
    ).toHaveLength(1);
  });

  it("uses and revokes a link once, and only the worker deletes an expired one", async () => {
    const id = project().magicLinkId;
    const set = (sql: string, linkId = id) =>
      sqlState(client, APP, session(), `UPDATE magic_links SET ${sql} WHERE id = $1`, [linkId]);
    const count = (linkId: string) =>
      rows(client, APP, session(), "SELECT id FROM magic_links WHERE id = $1", [linkId]).then(
        (r) => r.length,
      );
    const remove = (s: Parameters<typeof withRole>[2], linkId: string) =>
      withRole(client, APP, s, async (c) => {
        const r = await c.query("DELETE FROM magic_links WHERE id = $1", [linkId]);
        return r.rowCount;
      });
    const insertLink = async (expiresIn: string) => {
      const linkId = uuidv7();
      await withRole(client, APP, session(), (c) =>
        c.query(
          `INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id) VALUES ($1, $2, $6, $3, $4, $5, now() + interval '${expiresIn}', $4)`,
          [linkId, fx.A.id, uuidv7(), fx.A.adminActorId, project().assignmentId, project().id],
        ),
      );
      return linkId;
    };

    expect(await set("used_at = now()")).toBeNull();
    expect(await set("used_at = now()")).toBe(REFUSED);
    expect(await set("used_at = NULL")).toBe(REFUSED);
    expect(await set("token_hash = 'x'")).toBe(DENIED);
    expect(await set("expires_at = now() + interval '1 year'")).toBe(DENIED);
    expect(await set("assignment_id = NULL")).toBe(DENIED);
    expect(await set("revoked_at = now()")).toBeNull();
    expect(await set("revoked_at = NULL")).toBe(REFUSED);

    const revoked = await insertLink("1 hour");
    expect(await set("revoked_at = now()", revoked)).toBeNull();
    expect(await set("used_at = now()", revoked)).toBe(REFUSED);

    // A bound session deletes nothing, and the worker deletes nothing unexpired.
    expect(await remove(session(), id)).toBe(0);
    expect(await remove({ worker: true }, id)).toBe(0);
    expect(await count(id)).toBe(1);

    const expired = await insertLink("-2 days");
    expect(await set("used_at = now()", expired)).toBe(REFUSED);
    expect(await remove(session(), expired)).toBe(0);
    expect(await remove({ worker: true }, expired)).toBe(1);
    expect(await count(expired)).toBe(0);
  });

  it("sends or drops a notice once and never deletes it", async () => {
    const id = project().notificationId;
    const set = (sql: string) =>
      sqlState(client, APP, session(), `UPDATE notifications SET ${sql} WHERE id = $1`, [id]);
    expect(await set("sent_at = now(), provider_message_id = 'm'")).toBeNull();
    expect(await set("dropped_at = now(), drop_reason = 'closed'")).toBe(REFUSED);
    expect(await set("sent_at = NULL")).toBe(REFUSED);
    expect(await set("key = 'x'")).toBe(DENIED);
    expect(
      await sqlState(client, APP, session(), "DELETE FROM notifications WHERE id = $1", [id]),
    ).toBe(DENIED);
  });

  it("drops a fresh notice once, and holds the delivery columns together", async () => {
    const fresh = async () => {
      const id = uuidv7();
      await withRole(client, APP, session(), (c) =>
        c.query(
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
        ),
      );
      return id;
    };
    const set = (sql: string, id: string) =>
      sqlState(client, APP, session(), `UPDATE notifications SET ${sql} WHERE id = $1`, [id]);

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

  it("lets the worker purge expired sessions and stored responses", async () => {
    const sessionId = uuidv7();
    const keyId = uuidv7();
    await withRole(client, APP, session(), async (c) => {
      await c.query(
        "INSERT INTO sessions (id, organization_id, actor_id, member_id, token_hash, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, now() - interval '2 days', $3)",
        [sessionId, fx.A.id, fx.A.adminActorId, fx.A.adminMemberId, uuidv7()],
      );
      await c.query(
        "INSERT INTO idempotency_keys (id, organization_id, actor_id, key, operation, request_hash, state, status, response, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, 'create-record', $5, 'completed', 200, '{}', now() - interval '2 days', $3)",
        [keyId, fx.A.id, fx.A.adminActorId, `key-${keyId}`, "2".repeat(64)],
      );
    });
    const purge = (table: string, id: string) =>
      withRole(client, APP, { worker: true }, async (c) => {
        const r = await c.query(`DELETE FROM "${table}" WHERE id = $1 AND expires_at < now()`, [
          id,
        ]);
        return r.rowCount;
      });
    expect(await purge("sessions", sessionId)).toBe(1);
    expect(await purge("idempotency_keys", keyId)).toBe(1);
    expect(
      await rows(client, APP, session(), "SELECT id FROM sessions WHERE id = $1", [sessionId]),
    ).toHaveLength(0);
    expect(
      await rows(client, APP, session(), "SELECT id FROM idempotency_keys WHERE id = $1", [keyId]),
    ).toHaveLength(0);
  });

  it("lets a job change its lease but never its key", async () => {
    const id = project().openJobId;
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE jobs SET locked_at = now(), locked_by = 'worker-1', attempts = attempts + 1 WHERE id = $1",
        [id],
      ),
    ).toBeNull();
    expect(
      await sqlState(client, APP, session(), "UPDATE jobs SET key = 'other' WHERE id = $1", [id]),
    ).toBe(REFUSED);
  });

  it("cannot update or delete the case history", async () => {
    const id = project().startHistoryId;
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE case_history SET reason = 'edited' WHERE id = $1",
        [id],
      ),
    ).toBe(DENIED);
    expect(
      await sqlState(client, APP, session(), "DELETE FROM case_history WHERE id = $1", [id]),
    ).toBe(DENIED);
  });

  it("cannot change an attribute value's contents", async () => {
    expect(
      await sqlState(
        client,
        APP,
        session(),
        `UPDATE attribute_values SET value = '"x"' WHERE id = $1`,
        [fx.A.partyNameValueId],
      ),
    ).toBe(DENIED);
  });

  it("closes an open attribute value once and never reopens one", async () => {
    const open = fx.A.partyNameValueId;
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE attribute_values SET active_until = now() WHERE id = $1",
        [open],
      ),
    ).toBeNull();
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE attribute_values SET active_until = now() WHERE id = $1",
        [open],
      ),
    ).toBe(REFUSED);
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE attribute_values SET active_until = NULL WHERE id = $1",
        [fx.A.closedValueId],
      ),
    ).toBe(REFUSED);
  });

  it.each(appendOnlyTables)("cannot update or delete %s", async (table) => {
    const row = fx.rows.find((r) => r.table === table && r.organizationId === fx.A.id);
    expect(row, `fixture row for ${table}`).toBeDefined();
    expect(
      await sqlState(
        client,
        APP,
        session(),
        `UPDATE "${table}" SET created_at = now() WHERE id = $1`,
        [row?.id],
      ),
    ).toBe(DENIED);
    expect(
      await sqlState(client, APP, session(), `DELETE FROM "${table}" WHERE id = $1`, [row?.id]),
    ).toBe(DENIED);
  });

  it("supersedes a decision once and changes nothing else on it", async () => {
    const { decisionId, decideHistoryId } = project();
    expect(
      await sqlState(client, APP, session(), "UPDATE decisions SET outcome = 'x' WHERE id = $1", [
        decisionId,
      ]),
    ).toBe(DENIED);
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE decisions SET superseded_by_history_id = $2 WHERE id = $1",
        [decisionId, decideHistoryId],
      ),
    ).toBeNull();
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE decisions SET superseded_by_history_id = $2 WHERE id = $1",
        [decisionId, decideHistoryId],
      ),
    ).toBe(REFUSED);
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE decisions SET superseded_by_history_id = NULL WHERE id = $1",
        [decisionId],
      ),
    ).toBe(REFUSED);
  });

  it("moves a document version's status forward only", async () => {
    const id = project().documentVersionId;
    const set = (sql: string) =>
      sqlState(client, APP, session(), `UPDATE document_versions SET ${sql} WHERE id = $1`, [id]);
    expect(await set("note = 'x'")).toBe(DENIED);
    expect(await set("status = 'ready'")).toBe(REFUSED);
    expect(await set("status = 'processed'")).toBeNull();
    expect(await set("status = 'received'")).toBe(REFUSED);
    expect(await set("status = 'failed'")).toBe(REFUSED);
    expect(await set("status = 'ready'")).toBeNull();
    expect(await set("status = 'failed', failure_reason = 'late'")).toBe(REFUSED);
  });

  it("deletes a comment once and never edits it", async () => {
    const id = project().commentId;
    expect(
      await sqlState(client, APP, session(), "UPDATE comments SET body = 'x' WHERE id = $1", [id]),
    ).toBe(DENIED);
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE comments SET deleted_at = now() WHERE id = $1",
        [id],
      ),
    ).toBeNull();
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE comments SET deleted_at = now() WHERE id = $1",
        [id],
      ),
    ).toBe(REFUSED);
    expect(await sqlState(client, APP, session(), "DELETE FROM comments WHERE id = $1", [id])).toBe(
      DENIED,
    );
  });

  it("deletes only completed jobs", async () => {
    const { openJobId, completedJobId } = project();
    const remove = (id: string) =>
      withRole(client, APP, session(), async (c) => {
        const r = await c.query("DELETE FROM jobs WHERE id = $1", [id]);
        return r.rowCount;
      });
    expect(await remove(openJobId)).toBe(0);
    expect(await remove(completedJobId)).toBe(1);
  });
});
