import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendOnlyTables } from "./grants.ts";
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
