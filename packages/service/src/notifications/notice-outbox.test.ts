import type { OutboundEmail } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * A notice's email leaves only after the transaction that staged it commits (the transactional
 * outbox): its link, and everything else the send wrote, exist before any provider sees the
 * message. When recording the send fails after the provider accepted it, the job runs again and
 * sends the message it staged, the same link and the same `Message-ID`, so every copy a person
 * holds opens and a client that dedupes shows one.
 */
describe.skipIf(!hasDatabase())("a notice's email and its transaction", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    // Fails the first opened-check enqueue once, after the provider has accepted the message: a
    // sequence is not rolled back, so only the first insert fails.
    await h.db.execute(
      sql.raw(`
      CREATE SEQUENCE fail_once_seq;
      CREATE FUNCTION fail_once() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.kind = 'check-notice-opened' AND nextval('fail_once_seq') = 1 THEN
          RAISE EXCEPTION 'failed after the send';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail_once BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION fail_once();
      GRANT ALL ON SEQUENCE fail_once_seq TO ofrecord_app;`),
    );
  });
  afterAll(() => h?.close());

  const opens = async (m: OutboundEmail) =>
    (await h.service.resolveMagicLink(h.linkIn(m))) as { ok: boolean; reason?: string };

  it("never leaves a sent email whose link does not open, and repeats it as it was", async () => {
    await h.submittedPurchase({ vendor: "Rollback" });
    await h.drain();
    // The worker retries after a jittered backoff; the clock moves past it.
    h.clock.advance(10 * 60_000);
    await h.drain();
    const mail = await h.mailTo("reviewer");
    expect(mail.length).toBeGreaterThan(1);
    const links = await Promise.all(mail.map(opens));
    expect(links.filter((l) => !l.ok)).toEqual([]);
    // The notice whose record failed went twice: the same Message-ID and the same link.
    const byId = Map.groupBy(mail, (m) => m.headers?.["Message-ID"]);
    const repeated = [...byId.values()].filter((copies) => copies.length > 1);
    expect(repeated).toHaveLength(1);
    expect(new Set(repeated[0]?.map((m) => h.linkIn(m))).size).toBe(1);
  });

  it("holds no staged message once a notice is sent", async () => {
    const staged = await h.sql("system", (tx) =>
      tx.execute(sql`SELECT count(*)::int AS n FROM notifications WHERE sealed_message IS NOT NULL
                      AND (sent_at IS NOT NULL OR dropped_at IS NOT NULL)`),
    );
    expect(staged.rows[0]?.n).toBe(0);
  });
});
