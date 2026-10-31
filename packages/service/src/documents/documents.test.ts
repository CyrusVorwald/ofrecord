import { uuidv7 } from "@ofrecord/db/ids";
import { staleWords } from "@ofrecord/engine";
import { minimalPdf } from "@ofrecord/ports/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { caseCommands, runCaseCommand } from "../cases/command.ts";
import { isServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { runAs } from "../registry/context.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  isNotPermitted,
  refusedWith,
  untilWaiting,
} from "../testing/harness.ts";
import { PROCESSING_FAILED_REASON, processDocumentVersion } from "./processing.ts";

describe.skipIf(!hasDatabase())("document operations", () => {
  let h: Harness;
  let documentId: string;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h?.close();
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
    return h.run<{
      id: string;
      status: string;
      version_number: number;
      file_id: string;
      ready_at: string | null;
    }>("confirm-document-version", "requester", {
      document_id: documentId,
      file_id: started.file_id,
      original_name: name,
    });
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
    // A type is offered to outside parties only once marked so, which can change (ET-10).
    expect((created as { outside?: boolean }).outside).toBe(false);
    const offered = await h.run<{ outside: boolean }>("update-document-type", "admin", {
      slug: "contract",
      outside: true,
    });
    expect(offered.outside).toBe(true);
    const marked = await h.run<{ outside: boolean }>("create-document-type", "admin", {
      slug: "report",
      name: "Report",
      outside: true,
    });
    expect(marked.outside).toBe(true);
    await expect(
      h.run("update-document-type", "requester", { slug: "contract", outside: true }),
    ).rejects.toSatisfy(isNotPermitted);
    await expect(
      h.run("update-document-type", "admin", { slug: "no-such-type", outside: true }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    await expect(
      h.run("create-document-type", "requester", { slug: "x", name: "X" }),
    ).rejects.toSatisfy(isNotPermitted);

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

    // Read back and its text extracted before the transaction, so the Version is ready at once.
    const bytes = new TextEncoder().encode("Six laptops at 1200 each.");
    const version = await upload(bytes);
    expect(version.status).toBe("ready");
    expect(version.version_number).toBe(1);
    const ready = await h.run<{
      document: { current_version_id: string | null };
      current_version: { status: string; ready_at: string | null };
    }>("get-document", "requester", {
      document_id: documentId,
    });
    expect(ready.document.current_version_id).toBe(version.id);
    expect(ready.current_version?.status).toBe("ready");
    // The as-of reads take the current Version at an instant from when each became ready.
    expect(new Date(ready.current_version?.ready_at ?? 0).getTime()).toBe(h.clock.now().getTime());
    const got = await h.run<{
      version: { id: string };
      file: { sha256: string; size_bytes: number; original_name: string };
      download_url: string;
    }>("get-document-version", "reviewer", { document_version_id: version.id });
    expect(got.file.sha256).toBe(sha256Hex(bytes));
    expect(got.file.size_bytes).toBe(bytes.byteLength);
    expect(got.file.original_name).toBe("quote.txt");
    expect(got.download_url).toContain("memory://download/");
    // The link says when it lapses, never later than its own expiry, even mid-second.
    h.clock.advance(750);
    const signed = await h.run<{ download_url: string; download_url_expires_at: string }>(
      "get-document-version",
      "reviewer",
      { document_version_id: version.id },
    );
    const exp = Number(new URL(signed.download_url).searchParams.get("exp")) * 1000;
    const expiresAt = new Date(signed.download_url_expires_at).getTime();
    expect(expiresAt).toBeLessThanOrEqual(exp);
    expect(expiresAt).toBeGreaterThan(h.clock.now().getTime());
    const rendition = await h.run<{
      rendition: { id: string; kind: string; created_at: string };
      content: string | null;
      download_url: string | null;
      download_url_expires_at: string | null;
    }>("get-rendition", "reviewer", { document_version_id: version.id, kind: "text" });
    expect(rendition.download_url_expires_at).toBeNull();
    expect(rendition.rendition.kind).toBe("text");
    expect(rendition.content).toBe("Six laptops at 1200 each.");
    expect(rendition.download_url).toBeNull();
    const stored = await h.sql("admin", (tx) =>
      rows<{ kind: string; content: string; project_id: string }>(
        tx,
        sql`SELECT kind, content, project_id FROM renditions WHERE document_version_id = ${version.id}`,
      ),
    );
    expect(stored).toEqual([
      { kind: "text", content: "Six laptops at 1200 each.", project_id: h.organization.projectId },
    ]);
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
    ).rejects.toSatisfy(refusedWith("upload-missing"));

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
      await other.enable("purchase-request");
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

  it("stores a file's name without control characters, cut to 255 keeping its extension", async () => {
    const version = await upload(
      new TextEncoder().encode("A quote with a long name."),
      "text/plain",
      `quote\u0007${"q".repeat(300)}.txt`,
    );
    const [file] = await h.sql("admin", (tx) =>
      rows<{ original_name: string }>(
        tx,
        sql`SELECT original_name FROM files WHERE id = ${version.file_id}`,
      ),
    );
    expect(file?.original_name).toBe(`quote${"q".repeat(246)}.txt`);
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
    await expect(
      h.run("import-source-item", "requester", {
        document_id: documentId,
        provider: "memory",
        item_id: "contract",
        version: item?.version,
        note: "n".repeat(1001),
      }),
    ).rejects.toSatisfy(
      // The shared schema words the issue, and its own test pins it: here, where it lands.
      (e) =>
        isServiceError(e, "invalid") &&
        JSON.stringify(
          (e.details.issues as { path: unknown[]; code: string }[]).map(({ path, code }) => ({
            path,
            code,
          })),
        ) === JSON.stringify([{ path: ["note"], code: "invalid_value" }]),
    );
    const imported = await h.run<{
      id: string;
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
      note: "Signed copy.",
    });
    expect(imported).toMatchObject({ note: "Signed copy." });
    expect(imported).toMatchObject({
      source: "memory",
      source_item_id: "contract",
      source_version: item?.version,
      source_account: h.people.requester.id,
      status: "ready",
    });
    // The import's reserved upload, its creator's to see, is confirmed with its Version, so the
    // sweep leaves its bytes.
    expect(
      await h.sql("requester", (tx) =>
        rows<{ confirmed_at: Date | null }>(
          tx,
          sql`SELECT p.confirmed_at FROM pending_uploads p
               JOIN document_versions v ON v.file_id = p.id WHERE v.id = ${imported.id}`,
        ),
      ),
    ).toEqual([{ confirmed_at: expect.any(Date) }]);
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
    ).rejects.toSatisfy(refusedWith("source-changed"));
    await expect(h.run("list-source-items", "requester", { provider: "nope" })).rejects.toSatisfy(
      isNotFound,
    );
  });

  it("streams an imported file to storage and hashes it from the stored bytes", async () => {
    // Four MiB in 64 KiB chunks, each a different byte, so a reordered or dropped chunk shows.
    const chunk = 64 * 1024;
    const bytes = new Uint8Array(4 * 1024 * 1024).map((_, i) => Math.floor(i / chunk) % 251);
    h.ports.source.files.large = {
      name: "large.bin",
      bytes,
      contentType: "application/octet-stream",
    };
    const items = await h.run<{ items: { id: string; version?: string }[] }>(
      "list-source-items",
      "requester",
      { provider: "memory" },
    );
    const version = items.items.find((i) => i.id === "large")?.version;
    const source = h.ports.source;
    const fetch = source.fetch;
    const put = h.ports.storage.put;
    const bodies: string[] = [];
    source.fetch = async (input) => {
      const fetched = await fetch(input);
      const chunked = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let at = 0; at < bytes.byteLength; at += chunk)
            controller.enqueue(bytes.slice(at, at + chunk));
          controller.close();
        },
      });
      // A body read whole into memory would call this; a streamed one never does.
      Object.assign(chunked, {
        arrayBuffer: () => {
          throw new Error("The import read the whole file into memory.");
        },
      });
      return { ...fetched, body: chunked };
    };
    h.ports.storage.put = async (key, body, contentType) => {
      bodies.push(body instanceof Uint8Array ? "bytes" : "stream");
      return put(key, body, contentType);
    };
    try {
      const imported = await h.run<{ id: string }>("import-source-item", "requester", {
        document_id: documentId,
        provider: "memory",
        item_id: "large",
        version,
      });
      expect(bodies).toEqual(["stream"]);
      const got = await h.run<{ file: { sha256: string; size_bytes: number } }>(
        "get-document-version",
        "requester",
        { document_version_id: imported.id },
      );
      expect(got.file).toMatchObject({
        sha256: sha256Hex(bytes),
        size_bytes: bytes.byteLength,
      });
    } finally {
      source.fetch = fetch;
      h.ports.storage.put = put;
      delete h.ports.source.files.large;
    }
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
    ).rejects.toSatisfy(refusedWith("document-archived"));
    const hidden = await h.run<{ items: { id: string }[] }>("list-documents", "reviewer", {
      project_id: h.organization.projectId,
    });
    expect(hidden.items.map((d) => d.id)).not.toContain(documentId);
  });

  it("answers a taken document type slug at the slug", async () => {
    await h.run("create-document-type", "admin", { slug: "memo", name: "Memo" });
    await expect(
      h.run("create-document-type", "admin", { slug: "memo", name: "Other" }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "conflict") &&
        JSON.stringify(e.details.issues) ===
          JSON.stringify([
            {
              path: ["slug"],
              message: "Another document type in the organization has the slug memo.",
            },
          ]),
    );
  });

  it("creates and changes no document in an archived project; the organization's still change", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Doc shop" });
    const create = (projectId: string | null, name: string) =>
      h.run<{ id: string }>("create-document", "admin", {
        project_id: projectId,
        document_type_slug: "quote",
        name,
      });
    const before = await create(project.id, "Before");
    const shared = await create(null, "Shared");
    await h.run("archive-project", "admin", { project_id: project.id });
    const archived = refusedWith("project-archived");
    await expect(create(project.id, "After")).rejects.toSatisfy(archived);
    await expect(
      h.run("update-document", "admin", { document_id: before.id, name: "Renamed" }),
    ).rejects.toSatisfy(archived);
    await expect(h.run("archive-document", "admin", { document_id: before.id })).rejects.toSatisfy(
      archived,
    );
    await expect(
      h.run("create-document-version", "admin", {
        document_id: before.id,
        content_type: "text/plain",
        size_bytes: 5,
      }),
    ).rejects.toSatisfy(archived);
    await expect(
      h.run("create-upload", "admin", {
        project_id: project.id,
        content_type: "text/plain",
        size_bytes: 5,
      }),
    ).rejects.toSatisfy(archived);
    const names = await h.sql("admin", (tx) =>
      rows<{ name: string; archived_at: Date | null }>(
        tx,
        sql`SELECT name, archived_at FROM documents WHERE project_id = ${project.id}`,
      ),
    );
    expect(names).toEqual([{ name: "Before", archived_at: null }]);
    const renamed = await h.run<{ name: string }>("update-document", "admin", {
      document_id: shared.id,
      name: "Shared, renamed",
    });
    expect(renamed.name).toBe("Shared, renamed");
  });

  it("dates a file, its document and version, and the evidence on the clock, so evidence reads as its history entry does", async () => {
    const real = h.clock.now();
    const then = new Date(real.getTime() - 30 * 86_400_000);
    h.clock.set(then);
    const { case: c } = await h.startPurchase({ amount: "1000", vendor: "Dated" });
    const { quote } = await h.bindQuoteAndJustification(c.id);
    h.clock.set(real);
    const dated = await h.sql("admin", (tx) =>
      rows<{ evidence: Date; occurred: Date; document: Date; version: Date; file: Date }>(
        tx,
        sql`SELECT e.created_at AS evidence, hi.occurred_at AS occurred, d.created_at AS document,
                   v.created_at AS version, f.created_at AS file
              FROM evidence e JOIN case_history hi ON hi.id = e.history_id
              JOIN document_versions v ON v.id = e.document_version_id
              JOIN documents d ON d.id = v.document_id JOIN files f ON f.id = v.file_id
             WHERE v.id = ${quote.versionIds[0]}`,
      ),
    );
    expect(dated).toEqual([
      { evidence: then, occurred: then, document: then, version: then, file: then },
    ]);
  });
});

describe.skipIf(!hasDatabase())("document processing and uploads", () => {
  let h: Harness;
  let other: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    other = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await other?.close();
  });

  const newDocument = async (name: string, type = "quote") =>
    (
      await h.run<{ id: string }>("create-document", "requester", {
        project_id: h.organization.projectId,
        document_type_slug: type,
        name,
      })
    ).id;

  /** Starts an upload and stores its bytes, as the browser would; answers the file id. */
  const start = async (documentId: string, bytes: Uint8Array, contentType: string) => {
    const started = await h.run<{ file_id: string }>("create-document-version", "requester", {
      document_id: documentId,
      content_type: contentType,
      size_bytes: bytes.byteLength,
    });
    await h.ports.storage.put(
      `${h.organization.organizationId}/${started.file_id}`,
      bytes,
      contentType,
    );
    return started.file_id;
  };

  const confirm = (documentId: string, fileId: string, name = "file.bin") =>
    h.run<{ id: string; status: string; version_number: number }>(
      "confirm-document-version",
      "requester",
      { document_id: documentId, file_id: fileId, original_name: name },
    );

  const upload = async (documentId: string, bytes: Uint8Array, contentType: string) =>
    confirm(documentId, await start(documentId, bytes, contentType));

  /** An upload whose text could not be read in the request, so it waits, processed, for the job. */
  const uploadForTheJob = async (documentId: string, text: string) => {
    h.ports.documentProcessing.failing = true;
    try {
      return await upload(documentId, new TextEncoder().encode(text), "text/plain");
    } finally {
      h.ports.documentProcessing.failing = false;
    }
  };

  const versionRow = (id: string) =>
    h.sql(
      "admin",
      async (tx) =>
        (
          await rows<{ status: string; failure_reason: string | null }>(
            tx,
            sql`SELECT status, failure_reason FROM document_versions WHERE id = ${id}`,
          )
        )[0],
    );

  const pendingRow = (id: string) =>
    h.sql(
      "requester",
      async (tx) =>
        (
          await rows<{
            document_id: string | null;
            project_id: string | null;
            storage_key: string;
            content_type: string;
            size_bytes: string;
            expires_at: Date;
            confirmed_at: Date | null;
          }>(tx, sql`SELECT * FROM pending_uploads WHERE id = ${id}`)
        )[0],
    );

  it("extracts a PDF's text into a text Rendition", async () => {
    const documentId = await newDocument("Scanned quote");
    const version = await upload(
      documentId,
      minimalPdf([["Quote for six laptops", "Total 7200 USD"]]),
      "application/pdf",
    );
    await h.drain();
    expect((await versionRow(version.id))?.status).toBe("ready");
    const text = await h.run<{ content: string }>("get-rendition", "requester", {
      document_version_id: version.id,
      kind: "text",
    });
    expect(text.content).toBe("Quote for six laptops\nTotal 7200 USD");
  });

  it("makes a format with no text ready with no Rendition", async () => {
    const documentId = await newDocument("Signed contract");
    const version = await upload(
      documentId,
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    await h.drain();
    expect((await versionRow(version.id))?.status).toBe("ready");
    const document = await h.run<{ document: { current_version_id: string } }>(
      "get-document",
      "requester",
      { document_id: documentId },
    );
    expect(document.document.current_version_id).toBe(version.id);
    const renditions = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id FROM renditions WHERE document_version_id = ${version.id}`),
    );
    expect(renditions).toEqual([]);
    await expect(
      h.run("get-rendition", "requester", { document_version_id: version.id, kind: "text" }),
    ).rejects.toSatisfy(isNotFound);
  });

  it("answers a Rendition only to someone who can see its Version", async () => {
    const documentId = await newDocument("Private quote");
    const version = await upload(documentId, new TextEncoder().encode("Private."), "text/plain");
    await h.drain();
    for (const person of ["admin", "reviewer"] as const) {
      await expect(
        other.run("get-rendition", person, { document_version_id: version.id, kind: "text" }),
      ).rejects.toSatisfy(isNotFound);
    }
    await expect(
      h.run("get-rendition", "reviewer", { document_version_id: version.id, kind: "summary" }),
    ).rejects.toSatisfy(isNotFound);
    await expect(
      h.run("get-rendition", "reviewer", { document_version_id: version.id, kind: "nope" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("fails a Version whose stored bytes are gone at the job's first attempt, not its last", async () => {
    const documentId = await newDocument("Vanished quote");
    h.ports.documentProcessing.failing = true;
    let version: { id: string };
    try {
      version = await upload(documentId, new TextEncoder().encode("Gone soon."), "text/plain");
    } finally {
      h.ports.documentProcessing.failing = false;
    }
    expect((await versionRow(version.id))?.status).toBe("processed");
    const [file] = await h.sql("admin", (tx) =>
      rows<{ storage_key: string }>(
        tx,
        sql`SELECT f.storage_key FROM files f JOIN document_versions v ON v.file_id = f.id
             WHERE v.id = ${version.id}`,
      ),
    );
    h.ports.storage.objects.delete(file?.storage_key ?? "");
    await h.drain();
    expect((await versionRow(version.id))?.status).toBe("failed");
    const attempts = await h.sql("admin", (tx) =>
      rows<{ attempts: number }>(
        tx,
        sql`SELECT (a.detail->>'attempts')::int AS attempts FROM audit_events a
             JOIN jobs j ON j.id = a.subject_id
             WHERE a.kind = 'job_failed' AND j.payload->>'document_version_id' = ${version.id}`,
      ),
    );
    expect(attempts).toEqual([{ attempts: 1 }]);
  });

  it("fails a Version whose processing runs out of attempts, and tells its uploader", async () => {
    const documentId = await newDocument("Unreadable quote");
    h.ports.documentProcessing.failing = true;
    let version: { id: string };
    try {
      version = await upload(documentId, new TextEncoder().encode("Bytes."), "text/plain");
      // Five attempts with a backoff between them, then the follow-up that records the failure.
      for (let i = 0; i < 8; i++) {
        h.clock.advance(2 * 3_600_000);
        await h.drain();
      }
    } finally {
      h.ports.documentProcessing.failing = false;
    }
    expect(await versionRow(version.id)).toEqual({
      status: "failed",
      failure_reason: "The file could not be processed. Add it again as a new version.",
    });
    const document = await h.run<{ document: { current_version_id: string | null } }>(
      "get-document",
      "requester",
      { document_id: documentId },
    );
    expect(document.document.current_version_id).toBeNull();
    const events = await h.sql("admin", (tx) =>
      rows<{ payload: { document_version_id: string; reason: string } }>(
        tx,
        sql`SELECT payload FROM events WHERE type = 'document_version.failed' AND subject_id = ${version.id}`,
      ),
    );
    expect(events.map((e) => e.payload)).toEqual([
      {
        document_version_id: version.id,
        document_id: documentId,
        reason: PROCESSING_FAILED_REASON,
      },
    ]);
    const audits = await h.sql("admin", (tx) =>
      rows<{ detail: { kind: string; attempts: number } }>(
        tx,
        sql`SELECT a.detail FROM audit_events a JOIN jobs j ON j.id = a.subject_id
             WHERE a.kind = 'job_failed' AND j.payload->>'document_version_id' = ${version.id}`,
      ),
    );
    expect(audits.map((a) => [a.detail.kind, a.detail.attempts])).toEqual([
      ["process-document-version", 5],
    ]);
    const notices = await h.sql("system", (tx) =>
      rows<{ actor_id: string; kind: string }>(
        tx,
        sql`SELECT n.actor_id, n.kind FROM notifications n
             JOIN jobs j ON n.key = 'job_failed:' || j.id || ':' || n.actor_id
             WHERE j.payload->>'document_version_id' = ${version.id}`,
      ),
    );
    expect(notices).toEqual([{ actor_id: h.people.requester.id, kind: "job_failed" }]);
  });

  it("never moves the current Version back when an older one finishes last", async () => {
    const documentId = await newDocument("Quote in two drafts");
    const first = await uploadForTheJob(documentId, "Draft one.");
    const second = await uploadForTheJob(documentId, "Draft two.");
    // The newer Version is processed first, outside the worker.
    await runAs(h.deps, h.caller("admin"), "test", (ctx) =>
      processDocumentVersion(ctx, second.id, { text: "Draft two." }),
    );
    expect((await versionRow(second.id))?.status).toBe("ready");
    await h.drain();
    expect((await versionRow(first.id))?.status).toBe("ready");
    const document = await h.run<{ document: { current_version_id: string } }>(
      "get-document",
      "requester",
      { document_id: documentId },
    );
    expect(document.document.current_version_id).toBe(second.id);
  });

  it("marks Evidence bound to an earlier Version stale on open Cases only, once per item", async () => {
    const open = await h.startPurchase({ amount: "500", vendor: "Open vendor" });
    const closed = await h.startPurchase({ amount: "500", vendor: "Closed vendor" });
    const quote = await h.seedDocument({
      name: "Shared quote",
      typeSlug: "quote",
      projectId: h.organization.projectId,
    });
    const v1 = quote.versionIds[0] as string;
    for (const c of [open, closed]) {
      await h.run("add-evidence", "requester", {
        project_id: h.organization.projectId,
        case_id: c.case.id,
        kind: "document",
        document_version_id: v1,
        requirement_id: "documents",
      });
    }
    await h.run("close-case", "admin", {
      project_id: h.organization.projectId,
      case_id: closed.case.id,
      reason: "No longer needed",
    });
    const started = await h.run<{ file_id: string }>("create-document-version", "admin", {
      document_id: quote.documentId,
      content_type: "text/plain",
      size_bytes: 9,
    });
    await h.ports.storage.put(
      `${h.organization.organizationId}/${started.file_id}`,
      new TextEncoder().encode("Version 2"),
      "text/plain",
    );
    const v2 = await h.run<{ id: string }>("confirm-document-version", "admin", {
      document_id: quote.documentId,
      file_id: started.file_id,
      original_name: "quote-2.txt",
    });
    await h.drain();
    const stale = await h.sql("admin", (tx) =>
      rows<{ case_id: string; payload: Record<string, string> }>(
        tx,
        sql`SELECT case_id, payload FROM events WHERE type = 'document_version.stale' AND payload->>'document_id' = ${quote.documentId}`,
      ),
    );
    const bound = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM evidence WHERE case_id = ${open.case.id} AND document_version_id = ${v1}`,
      ),
    );
    expect(stale).toEqual([
      {
        case_id: open.case.id,
        payload: {
          evidence_id: bound[0]?.id,
          case_id: open.case.id,
          document_id: quote.documentId,
          document_version_id: v1,
          current_version_id: v2.id,
          reason: "newer_version",
        },
      },
    ]);
    const read = await h.run<{
      evaluation: { requirements: { id: string; evidence: { stale: string[] } }[] };
    }>("get-case", "reviewer", { project_id: h.organization.projectId, case_id: open.case.id });
    expect(read.evaluation.requirements.find((r) => r.id === "documents")?.evidence.stale).toEqual([
      staleWords("Shared quote", "newer_version", "Quote"),
    ]);
  });

  it("tells Evidence bound while a newer Version is processed that it is stale, exactly once", async () => {
    const open = await h.startPurchase({ amount: "500", vendor: "Raced vendor" });
    const documentId = await newDocument("Raced quote");
    const first = await upload(documentId, new TextEncoder().encode("Raced one."), "text/plain");
    await h.drain();
    const second = await uploadForTheJob(documentId, "Raced two.");
    // The binding runs and holds its transaction open; processing the newer Version starts then.
    const isBound = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const binding = runAs(h.deps, h.caller("requester"), "test-bind", async (ctx) => {
      await runCaseCommand(ctx, caseCommands["add-evidence"], {
        projectId: h.organization.projectId,
        caseId: open.case.id,
        body: { kind: "document", document_version_id: first.id, requirement_id: "documents" },
      });
      isBound.resolve();
      await released.promise;
    });
    await isBound.promise;
    const processing = runAs(h.deps, h.caller("admin"), "test-process", (ctx) =>
      processDocumentVersion(ctx, second.id, { text: "Raced two." }),
    );
    // Processing waits on the Document lock the binding holds. The single stale event below proves
    // it: without that lock, processing looks for stale Evidence before the binding commits and
    // finds none.
    released.resolve();
    await binding;
    await processing;
    expect((await versionRow(second.id))?.status).toBe("ready");
    const evidence = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM evidence WHERE case_id = ${open.case.id} AND document_version_id = ${first.id}`,
      ),
    );
    expect(evidence).toHaveLength(1);
    const stale = await h.sql("admin", (tx) =>
      rows<{ payload: Record<string, string> }>(
        tx,
        sql`SELECT payload FROM events WHERE type = 'document_version.stale' AND payload->>'evidence_id' = ${evidence[0]?.id ?? ""}`,
      ),
    );
    expect(stale.map((e) => e.payload.current_version_id)).toEqual([second.id]);
  });

  it("refuses a Version still being processed at once, without waiting for its extraction", async () => {
    const open = await h.startPurchase({ amount: "500", vendor: "Patient vendor" });
    const documentId = await newDocument("Slow quote");
    const version = await uploadForTheJob(documentId, "Slow.");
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
      let timer: NodeJS.Timeout | undefined;
      const binding = h.run("add-evidence", "requester", {
        project_id: h.organization.projectId,
        case_id: open.case.id,
        kind: "document",
        document_version_id: version.id,
        requirement_id: "documents",
      });
      // Settled either way before the extraction is released below.
      binding.catch(() => undefined);
      await expect(
        Promise.race([
          binding,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("The binding waited for the extraction.")),
              5000,
            );
          }),
        ]).finally(() => clearTimeout(timer)),
      ).rejects.toSatisfy(refusedWith("version-not-ready"));
    } finally {
      h.ports.documentProcessing.hold = null;
      released.resolve();
      await draining;
    }
    expect((await versionRow(version.id))?.status).toBe("ready");
  });

  it("refuses to confirm an empty upload, whatever size was reserved", async () => {
    const documentId = await newDocument("Empty quote");
    const fileId = await start(documentId, new Uint8Array(5), "text/plain");
    await h.ports.storage.put(
      `${h.organization.organizationId}/${fileId}`,
      new Uint8Array(0),
      "text/plain",
    );
    await expect(confirm(documentId, fileId)).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "The file is empty.",
    );
    const left = await h.sql("admin", (tx) =>
      rows<{ current_version_id: string | null; versions: number }>(
        tx,
        sql`SELECT current_version_id, (SELECT count(*)::int FROM document_versions WHERE document_id = d.id) AS versions
              FROM documents d WHERE id = ${documentId}`,
      ),
    );
    expect(left).toEqual([{ current_version_id: null, versions: 0 }]);
  });

  it("asks the source for nothing when the caller may not add a version to the document", async () => {
    h.ports.source.files.unasked = {
      name: "unasked.txt",
      bytes: new TextEncoder().encode("Never fetched."),
      contentType: "text/plain",
    };
    const items = await h.run<{ items: { id: string; version?: string }[] }>(
      "list-source-items",
      "requester",
      { provider: "memory" },
    );
    const version = items.items.find((i) => i.id === "unasked")?.version;
    const archived = await newDocument("Archived before its import");
    await h.run("archive-document", "requester", { document_id: archived });
    const source = h.ports.source;
    const original = source.fetch;
    let fetched = 0;
    source.fetch = (input) => {
      fetched += 1;
      return original.call(source, input);
    };
    try {
      const asked = { provider: "memory", item_id: "unasked", version };
      await expect(
        h.run("import-source-item", "requester", { ...asked, document_id: uuidv7() }),
      ).rejects.toSatisfy(isNotFound);
      await expect(
        h.run("import-source-item", "requester", { ...asked, document_id: archived }),
      ).rejects.toSatisfy(refusedWith("document-archived"));
      expect(fetched).toBe(0);
    } finally {
      source.fetch = original;
      delete h.ports.source.files.unasked;
    }
  });

  it("refuses a new version of a document archived after its bytes were read, and adds none", async () => {
    const versionsOf = (documentId: string) =>
      h.sql("admin", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM document_versions WHERE document_id = ${documentId}`,
        ),
      );
    // An upload: archived once its bytes are read back in `prepare`, before its transaction.
    const uploaded = await newDocument("Archived while read");
    const fileId = await start(
      uploaded,
      new TextEncoder().encode("Read, then archived."),
      "text/plain",
    );
    h.ports.documentProcessing.hold = async () => {
      h.ports.documentProcessing.hold = null;
      await h.run("archive-document", "requester", { document_id: uploaded });
    };
    await expect(confirm(uploaded, fileId)).rejects.toSatisfy(refusedWith("document-archived"));
    expect(await versionsOf(uploaded)).toEqual([]);
    expect((await pendingRow(fileId))?.confirmed_at).toBeNull();
    // An import: archived once the item is fetched, stored, and read back. Its bytes stay under
    // an unconfirmed reserved upload, which the sweep of abandoned uploads removes with them.
    h.ports.source.files.archived = {
      name: "archived.txt",
      bytes: new TextEncoder().encode("Fetched, then archived."),
      contentType: "text/plain",
    };
    const items = await h.run<{ items: { id: string; version?: string }[] }>(
      "list-source-items",
      "requester",
      { provider: "memory" },
    );
    const imported = await newDocument("Archived while fetched");
    const stored = h.ports.storage.objects.size;
    h.ports.documentProcessing.hold = async () => {
      h.ports.documentProcessing.hold = null;
      await h.run("archive-document", "requester", { document_id: imported });
    };
    // Reserved two hours before the database's clock, so the sweep below finds it expired.
    const resume = h.clock.now();
    const [db] = await h.sql("admin", (tx) => rows<{ now: Date }>(tx, sql`SELECT now()`));
    h.clock.set(new Date((db as { now: Date }).now.getTime() - 2 * 3_600_000));
    await expect(
      h.run("import-source-item", "requester", {
        document_id: imported,
        provider: "memory",
        item_id: "archived",
        version: items.items.find((i) => i.id === "archived")?.version,
      }),
    ).rejects.toSatisfy(refusedWith("document-archived"));
    h.clock.set(resume);
    expect(await versionsOf(imported)).toEqual([]);
    const reserved = await h.sql("requester", (tx) =>
      rows<{ storage_key: string; confirmed_at: Date | null }>(
        tx,
        sql`SELECT storage_key, confirmed_at FROM pending_uploads WHERE document_id = ${imported}`,
      ),
    );
    expect(reserved).toEqual([{ storage_key: expect.any(String), confirmed_at: null }]);
    const importedKey = reserved[0]?.storage_key ?? "";
    expect(h.ports.storage.objects.has(importedKey)).toBe(true);
    await h.worker.maintenance();
    expect(h.ports.storage.objects.has(importedKey)).toBe(false);
    expect(h.ports.storage.objects.size).toBe(stored);
    delete h.ports.source.files.archived;
  });

  it("keeps the newest Version current when an older one waited on the Document's lock", async () => {
    const documentId = await newDocument("Quote in four drafts");
    const drafts = [];
    for (const n of [1, 2, 3, 4]) {
      drafts.push(await uploadForTheJob(documentId, `Draft ${n}.`));
    }
    const [first, , , fourth] = drafts as [{ id: string }, unknown, unknown, { id: string }];
    // The newest Version's run holds the Document while an older one reaches it.
    const held = Promise.withResolvers<void>();
    const holding = Promise.withResolvers<void>();
    const newest = runAs(h.deps, h.caller("admin"), "test", async (ctx) => {
      await processDocumentVersion(ctx, fourth.id, { text: "Draft 4." });
      holding.resolve();
      await held.promise;
    });
    await holding.promise;
    const older = runAs(h.deps, h.caller("admin"), "test", (ctx) =>
      processDocumentVersion(ctx, first.id, { text: "Draft 1." }),
    );
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    held.resolve();
    await Promise.all([newest, older]);
    const got = await h.run<{ current_version: { version_number: number } }>(
      "get-document",
      "requester",
      { document_id: documentId },
    );
    expect(got.current_version.version_number).toBe(4);
  });

  it("refuses to confirm an upload whose reservation has expired", async () => {
    const documentId = await newDocument("Late quote");
    const fileId = await start(documentId, new TextEncoder().encode("Late."), "text/plain");
    // Fifteen minutes for the link and an hour of grace, then a minute more.
    h.clock.advance(76 * 60_000);
    await expect(confirm(documentId, fileId, "late.txt")).rejects.toSatisfy(
      refusedWith("upload-missing"),
    );
    expect((await pendingRow(fileId))?.confirmed_at).toBeNull();
  });

  it("reserves an upload, confirms it once, and refuses another person's", async () => {
    const documentId = await newDocument("Reserved quote");
    const bytes = new TextEncoder().encode("Reserved.");
    const fileId = await start(documentId, bytes, "text/plain");
    const reserved = await pendingRow(fileId);
    expect(reserved).toMatchObject({
      document_id: documentId,
      project_id: h.organization.projectId,
      storage_key: `${h.organization.organizationId}/${fileId}`,
      content_type: "text/plain",
      size_bytes: String(bytes.byteLength),
      confirmed_at: null,
    });
    // Fifteen minutes for the signed URL and an hour of grace.
    expect(reserved?.expires_at.getTime()).toBe(h.clock.now().getTime() + 75 * 60_000);
    await expect(
      h.run("confirm-document-version", "reviewer", {
        document_id: documentId,
        file_id: fileId,
        original_name: "theirs.txt",
      }),
    ).rejects.toSatisfy(refusedWith("upload-missing"));
    const otherDocument = await newDocument("Another quote");
    await expect(confirm(otherDocument, fileId)).rejects.toSatisfy(refusedWith("upload-missing"));
    const version = await confirm(documentId, fileId, "reserved.txt");
    expect(version.version_number).toBe(1);
    expect((await pendingRow(fileId))?.confirmed_at).toEqual(h.clock.now());
    await expect(confirm(documentId, fileId)).rejects.toSatisfy(refusedWith("upload-confirmed"));
    const versions = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id FROM document_versions WHERE document_id = ${documentId}`),
    );
    expect(versions).toHaveLength(1);
  });

  it("purges expired uploads by their rows: unconfirmed bytes go, confirmed and live ones stay", async () => {
    const documentId = await newDocument("Purged quote");
    // Expiry is judged by the database's clock: these two were reserved two hours before it.
    const resume = h.clock.now();
    const [db] = await h.sql("admin", (tx) => rows<{ now: Date }>(tx, sql`SELECT now()`));
    h.clock.set(new Date((db as { now: Date }).now.getTime() - 2 * 3_600_000));
    const abandoned = await start(documentId, new TextEncoder().encode("Abandoned."), "text/plain");
    const kept = await start(documentId, new TextEncoder().encode("Kept."), "text/plain");
    await confirm(documentId, kept, "kept.txt");
    h.clock.set(resume);
    // A live row is placed against it too.
    const live = uuidv7();
    const liveKey = `${h.organization.organizationId}/${live}`;
    await h.sql("requester", (tx) =>
      tx.execute(
        sql`INSERT INTO pending_uploads (id, organization_id, project_id, document_id, storage_key, content_type, size_bytes, expires_at, created_by_actor_id)
            VALUES (${live}, ${h.organization.organizationId}, ${h.organization.projectId}, ${documentId}, ${liveKey}, 'text/plain', 4, now() + interval '1 day', ${h.people.requester.id})`,
      ),
    );
    await h.ports.storage.put(liveKey, new TextEncoder().encode("Live"), "text/plain");
    const report = await h.worker.maintenance();
    expect(report?.uploads).toBeGreaterThanOrEqual(2);
    expect(await pendingRow(abandoned)).toBeUndefined();
    expect(await pendingRow(kept)).toBeUndefined();
    expect(await pendingRow(live)).toBeDefined();
    const key = (id: string) => `${h.organization.organizationId}/${id}`;
    expect(h.ports.storage.objects.has(key(abandoned))).toBe(false);
    expect(h.ports.storage.objects.has(key(kept))).toBe(true);
    expect(h.ports.storage.objects.has(liveKey)).toBe(true);
    // The confirmed upload's Version still reads its bytes.
    const files = await h.sql("admin", (tx) =>
      rows<{ storage_key: string }>(tx, sql`SELECT storage_key FROM files WHERE id = ${kept}`),
    );
    expect(files).toEqual([{ storage_key: key(kept) }]);
  });
});
