import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("document operations", () => {
  let h: Harness;
  let documentId: string;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  const upload = async (bytes: Uint8Array, contentType = "text/plain", name = "quote.txt") => {
    const started = await h.run<{
      file_id: string;
      upload: { url: string; headers: Record<string, string> };
    }>("create-document-version", "requester", {
      document_id: documentId,
      content_type: contentType,
      size_bytes: bytes.byteLength,
    });
    // The browser PUTs to the signed URL; here the bytes go straight into the fake store.
    await h.ports.storage.put(
      `${h.organization.organizationId}/${started.file_id}`,
      bytes,
      contentType,
    );
    return h.run<{ id: string; status: string; version_number: number; file_id: string }>(
      "confirm-document-version",
      "requester",
      {
        document_id: documentId,
        file_id: started.file_id,
        original_name: name,
      },
    );
  };

  it("creates types and documents, uploads a version, and processes it to ready", async () => {
    const types = await h.run<{ items: { slug: string }[] }>(
      "list-document-types",
      "requester",
      {},
    );
    expect(types.items.map((t) => t.slug).sort()).toEqual(["budget", "justification", "quote"]);
    const created = await h.run<{ id: string; slug: string }>("create-document-type", "admin", {
      slug: "contract",
      name: "Contract",
    });
    expect(created.slug).toBe("contract");
    await expect(
      h.run("create-document-type", "requester", { slug: "x", name: "X" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_permitted"));

    const document = await h.run<{ id: string; current_version_id: string | null }>(
      "create-document",
      "requester",
      {
        project_id: h.organization.projectId,
        document_type_slug: "quote",
        name: "Laptop quote",
      },
    );
    documentId = document.id;
    expect(document.current_version_id).toBeNull();
    await expect(
      h.run("create-document", "requester", {
        project_id: h.organization.projectId,
        document_type_slug: "nope",
        name: "x",
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));

    const bytes = new TextEncoder().encode("Six laptops at 1200 each.");
    const version = await upload(bytes);
    expect(version.status).toBe("processed");
    expect(version.version_number).toBe(1);
    const stillNotCurrent = await h.run<{ document: { current_version_id: string | null } }>(
      "get-document",
      "requester",
      { document_id: documentId },
    );
    expect(stillNotCurrent.document.current_version_id).toBeNull();
    expect(await h.worker.runOnce()).toBe(1);
    const ready = await h.run<{
      document: { current_version_id: string | null };
      current_version: { status: string };
    }>("get-document", "requester", {
      document_id: documentId,
    });
    expect(ready.document.current_version_id).toBe(version.id);
    expect(ready.current_version?.status).toBe("ready");
    const got = await h.run<{
      version: { id: string };
      file: { sha256: string; size_bytes: number; original_name: string };
      download_url: string;
    }>("get-document-version", "reviewer", { document_version_id: version.id });
    expect(got.file.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(got.file.size_bytes).toBe(bytes.byteLength);
    expect(got.file.original_name).toBe("quote.txt");
    expect(got.download_url).toContain("memory://download/");
    const events = await h.sql("admin", (tx) =>
      rows<{ type: string }>(
        tx,
        sql`SELECT type FROM events WHERE type = 'document_version.ready'`,
      ),
    );
    expect(events).toHaveLength(1);
  });

  it("refuses to confirm before the bytes arrive, and dedupes identical bytes within one organization only", async () => {
    const started = await h.run<{ file_id: string }>("create-document-version", "requester", {
      document_id: documentId,
      content_type: "text/plain",
      size_bytes: 10,
    });
    await expect(
      h.run("confirm-document-version", "requester", {
        document_id: documentId,
        file_id: started.file_id,
        original_name: "x.txt",
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "refused") &&
        (e.details.refusal as { code: string }).code === "upload-missing",
    );

    const bytes = new TextEncoder().encode("Six laptops at 1200 each.");
    const again = await upload(bytes, "text/plain", "quote-copy.txt");
    const first = await h.sql("admin", (tx) =>
      rows<{ file_id: string }>(
        tx,
        sql`SELECT file_id FROM document_versions WHERE document_id = ${documentId} ORDER BY version_number`,
      ),
    );
    expect(again.file_id).toBe(first[0]?.file_id);
    expect(h.ports.storage.objects.size).toBe(1);
    const versions = await h.run<{ items: { version_number: number }[] }>(
      "list-document-versions",
      "requester",
      { document_id: documentId },
    );
    expect(versions.items.map((v) => v.version_number)).toEqual([1, 2]);

    const other = await createHarness();
    try {
      await other.run("enable-template", "admin", {
        project_id: other.organization.projectId,
        template: "purchase-request",
      });
      const theirs = await other.run<{ id: string }>("create-document", "requester", {
        project_id: other.organization.projectId,
        document_type_slug: "quote",
        name: "Their quote",
      });
      const started2 = await other.run<{ file_id: string }>(
        "create-document-version",
        "requester",
        { document_id: theirs.id, content_type: "text/plain", size_bytes: bytes.byteLength },
      );
      await other.ports.storage.put(
        `${other.organization.organizationId}/${started2.file_id}`,
        bytes,
        "text/plain",
      );
      const theirVersion = await other.run<{ file_id: string }>(
        "confirm-document-version",
        "requester",
        { document_id: theirs.id, file_id: started2.file_id, original_name: "q.txt" },
      );
      expect(theirVersion.file_id).toBe(started2.file_id);
      expect(theirVersion.file_id).not.toBe(again.file_id);
    } finally {
      await other.close();
    }
  });

  it("records after-commit work that fails, so an orphaned upload is never silent", async () => {
    const bytes = new TextEncoder().encode("Six laptops at 1200 each.");
    const storage = h.ports.storage;
    const original = storage.delete;
    storage.delete = async () => {
      throw new Error("storage is away");
    };
    try {
      await upload(bytes, "text/plain", "quote-copy-2.txt");
    } finally {
      storage.delete = original;
    }
    const audits = await h.sql("admin", (tx) =>
      rows<{ detail: { operation: string; error: string } }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'after_commit_failed'`,
      ),
    );
    expect(audits.map((a) => a.detail)).toEqual([
      { operation: "confirm-document-version", error: "storage is away" },
    ]);
  });
  it("imports one exact version from a source and refuses a changed one", async () => {
    h.ports.source.files.contract = {
      name: "contract.txt",
      bytes: new TextEncoder().encode("Signed."),
      contentType: "text/plain",
    };
    const items = await h.run<{ items: { id: string; version?: string }[] }>(
      "list-source-items",
      "requester",
      { provider: "memory" },
    );
    const item = items.items.find((i) => i.id === "contract");
    expect(item?.version).toBeTruthy();
    const imported = await h.run<{
      source: string;
      source_item_id: string;
      source_version: string;
      source_account: string;
      status: string;
    }>("import-source-item", "requester", {
      document_id: documentId,
      provider: "memory",
      item_id: "contract",
      version: item?.version,
    });
    expect(imported).toMatchObject({
      source: "memory",
      source_item_id: "contract",
      source_version: item?.version,
      source_account: h.people.requester.id,
      status: "processed",
    });
    h.ports.source.files.contract = {
      name: "contract.txt",
      bytes: new TextEncoder().encode("Signed and amended."),
      contentType: "text/plain",
    };
    await expect(
      h.run("import-source-item", "requester", {
        document_id: documentId,
        provider: "memory",
        item_id: "contract",
        version: item?.version,
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "refused") &&
        (e.details.refusal as { code: string }).code === "source-changed",
    );
    await expect(h.run("list-source-items", "requester", { provider: "nope" })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_found"),
    );
  });

  it("renames, lists, and archives a document; an archived one takes no new versions", async () => {
    const renamed = await h.run<{ name: string }>("update-document", "requester", {
      document_id: documentId,
      name: "Laptop quote (final)",
    });
    expect(renamed.name).toBe("Laptop quote (final)");
    const listed = await h.run<{ items: { id: string }[] }>("list-documents", "reviewer", {
      project_id: h.organization.projectId,
      document_type_slug: "quote",
    });
    expect(listed.items.map((d) => d.id)).toContain(documentId);
    const archived = await h.run<{ archived_at: string | null }>("archive-document", "requester", {
      document_id: documentId,
    });
    expect(archived.archived_at).not.toBeNull();
    await expect(
      h.run("create-document-version", "requester", {
        document_id: documentId,
        content_type: "text/plain",
        size_bytes: 1,
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "refused"));
    const hidden = await h.run<{ items: { id: string }[] }>("list-documents", "reviewer", {
      project_id: h.organization.projectId,
    });
    expect(hidden.items.map((d) => d.id)).not.toContain(documentId);
  });
});
