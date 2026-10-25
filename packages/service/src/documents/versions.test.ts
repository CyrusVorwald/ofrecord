import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * A Version as its job processes it (docs/documents.md, Processing): the job reads the bytes with
 * no transaction open (quality I-4).
 */
describe.skipIf(!hasDatabase())("a Version's processing and name", () => {
  let h: Harness;
  let documentId: string;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    const created = await h.run<{ id: string }>("create-document", "requester", {
      project_id: h.organization.projectId,
      document_type_slug: "quote",
      name: "Laptop quote",
    });
    documentId = created.id;
  });
  afterAll(async () => {
    await h?.close();
  });

  const upload = async (text: string, name: string) => {
    const bytes = new TextEncoder().encode(text);
    const { file_id } = await h.run<{ file_id: string }>("create-document-version", "requester", {
      document_id: documentId,
      content_type: "text/plain",
      size_bytes: bytes.byteLength,
    });
    await h.ports.storage.put(`${h.organization.organizationId}/${file_id}`, bytes, "text/plain");
    return h.run<{ id: string; file_id: string }>("confirm-document-version", "requester", {
      document_id: documentId,
      file_id,
      original_name: name,
    });
  };

  it("extracts a Version's text in its job with no transaction open while it reads", async () => {
    // Every job queued so far runs first, so the one job running below is this Version's.
    await h.drain();
    h.ports.documentProcessing.failing = true;
    const version = await upload("Unhurried.", "unhurried.txt").finally(() => {
      h.ports.documentProcessing.failing = false;
    });
    const entered = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    h.ports.documentProcessing.hold = async () => {
      entered.resolve();
      await released.promise;
    };
    let draining: Promise<number> = Promise.resolve(0);
    try {
      draining = h.drain();
      await entered.promise;
      const open = await h.db.execute(
        sql`SELECT query FROM pg_stat_activity
             WHERE datname = current_database() AND state LIKE 'idle in transaction%'`,
      );
      expect(open.rows).toEqual([]);
    } finally {
      h.ports.documentProcessing.hold = null;
      released.resolve();
      await draining;
    }
    const ready = await h.sql("admin", (tx) =>
      rows<{ status: string }>(
        tx,
        sql`SELECT status FROM document_versions WHERE id = ${version.id}`,
      ),
    );
    expect(ready).toEqual([{ status: "ready" }]);
  });
});
