import { uuidv7 } from "@ofrecord/db/ids";
import { refusals, replacesSentence } from "@ofrecord/engine";
import { PortError } from "@ofrecord/ports";
import type { RequirementEvaluation } from "@ofrecord/schemas";
import { documentName } from "@ofrecord/schemas/inputs";
import { UPLOAD_BYTES_MAX } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  isNotPermitted,
  type Person,
  refusedWith,
} from "../testing/harness.ts";

/**
 * Adding a file to a requirement from the web or the API (docs/documents.md, Versions on Cases):
 * `create-upload` reserves the upload before any document exists, and `add-evidence` with its
 * `file_id` records, processes, and binds it by the rule the emailed page uses.
 */
describe.skipIf(!hasDatabase())("adding an uploaded file to a requirement", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  const project = () => h.organization.projectId;
  const invalidAt = (field: string) => (e: unknown) =>
    isServiceError(e, "invalid") &&
    (e.details.issues as { path: string[] }[]).some((i) => i.path.includes(field));

  /** Reserves an upload and puts the bytes where its signed link would. */
  const upload = async (
    text: string,
    { person = "requester", projectId = project() }: { person?: Person; projectId?: string } = {},
  ) => {
    const bytes = new TextEncoder().encode(text);
    const reserved = await h.run<{ file_id: string }>("create-upload", person, {
      project_id: projectId,
      content_type: "text/plain",
      size_bytes: bytes.byteLength,
    });
    await h.ports.storage.put(
      `${h.organization.organizationId}/${reserved.file_id}`,
      bytes,
      "text/plain",
    );
    return reserved.file_id;
  };

  const add = (
    caseId: string,
    fileId: string,
    type: string,
    extra: Record<string, unknown> = {},
    caller: Record<string, unknown> = {},
    person: Person = "requester",
  ) =>
    h.runFull(
      "add-evidence",
      person,
      {
        project_id: project(),
        case_id: caseId,
        kind: "document",
        requirement_id: "documents",
        file_id: fileId,
        document_type_slug: type,
        original_name: "file.txt",
        ...extra,
      },
      caller,
    );
  type Answer = {
    evaluation: { requirements: RequirementEvaluation[] };
    evidence: { document_id: string; document_version_id: string; document_name: string }[];
  };
  const documentsOf = (answer: unknown) =>
    (answer as Answer).evaluation.requirements.find((r) => r.id === "documents")?.evidence;

  const boundOf = (caseId: string) =>
    h.sql("admin", (tx) =>
      rows<{ document_id: string; name: string; version_number: number; superseded: boolean }>(
        tx,
        sql`SELECT d.id AS document_id, d.name, v.version_number,
                   EXISTS (SELECT 1 FROM evidence n WHERE n.supersedes_evidence_id = e.id) AS superseded
              FROM evidence e JOIN document_versions v ON v.id = e.document_version_id
              JOIN documents d ON d.id = v.document_id
             WHERE e.case_id = ${caseId} ORDER BY e.id`,
      ),
    );

  const confirmedAt = async (fileId: string, person: Person = "requester") =>
    (
      await h.sql(person, (tx) =>
        rows<{ confirmed_at: Date | null }>(
          tx,
          sql`SELECT confirmed_at FROM pending_uploads WHERE id = ${fileId}`,
        ),
      )
    )[0]?.confirmed_at;

  it("reserves an upload before any document exists, and refuses an empty file, one too large, or a type storage refuses", async () => {
    const reserved = await h.run<{
      file_id: string;
      upload: { method: string; headers: Record<string, string> };
    }>("create-upload", "requester", { project_id: project(), content_type: "", size_bytes: 10 });
    expect(reserved.upload.method).toBe("PUT");
    expect(reserved.upload.headers).toEqual({ "Content-Type": "application/octet-stream" });
    const pending = await h.sql("requester", (tx) =>
      rows<{ document_id: string | null; project_id: string; content_type: string }>(
        tx,
        sql`SELECT document_id, project_id, content_type FROM pending_uploads WHERE id = ${reserved.file_id}`,
      ),
    );
    expect(pending).toEqual([
      { document_id: null, project_id: project(), content_type: "application/octet-stream" },
    ]);

    const reserve = (size: number, contentType = "application/pdf") =>
      h.run("create-upload", "requester", {
        project_id: project(),
        content_type: contentType,
        size_bytes: size,
      });
    await expect(reserve(0)).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        e.message === "The file is empty." &&
        JSON.stringify(e.details.issues) ===
          JSON.stringify([{ path: ["size_bytes"], message: "The file is empty." }]),
    );
    await expect(reserve(UPLOAD_BYTES_MAX + 1)).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "Choose a file up to 64 MB.",
    );
    // Storage refuses a type it cannot sign for, as the local adapter refuses "text".
    const document = await h.seedDocument({
      name: "Typed",
      typeSlug: "quote",
      projectId: project(),
    });
    const refuses = vi
      .spyOn(h.ports.storage, "signedUploadUrl")
      .mockRejectedValue(new PortError("invalid_input", "That content type is not valid."));
    try {
      await expect(reserve(10, "text")).rejects.toSatisfy(invalidAt("content_type"));
      await expect(
        h.run("create-document-version", "requester", {
          document_id: document.documentId,
          content_type: "text",
          size_bytes: 10,
        }),
      ).rejects.toSatisfy(invalidAt("content_type"));
    } finally {
      refuses.mockRestore();
    }
    // A new version of a document is held to the same limit, and so is an empty file.
    for (const size of [0, UPLOAD_BYTES_MAX + 1])
      await expect(
        h.run("create-document-version", "requester", {
          document_id: document.documentId,
          content_type: "application/pdf",
          size_bytes: size,
        }),
      ).rejects.toSatisfy(
        (e) =>
          isServiceError(e, "invalid") &&
          e.message === (size ? "Choose a file up to 64 MB." : "The file is empty."),
      );
    await expect(
      h.run("create-upload", "requester", {
        project_id: uuidv7(),
        content_type: "text/plain",
        size_bytes: 1,
      }),
    ).rejects.toSatisfy(isNotFound);
  });

  it("makes a short type a new document, ready with its text, and previews no file", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Web upload vendor" });
    const caseId = started.case.id;
    const fileId = await upload("Quote: six laptops.");

    await expect(add(caseId, fileId, "quote", {}, { dryRun: true })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message.includes("dry_run"),
    );
    expect(await boundOf(caseId)).toEqual([]);
    expect(await confirmedAt(fileId)).toBeNull();

    const added = (await add(caseId, fileId, "quote", { name: " Laptop quote " })).body as Answer;
    expect(added).not.toHaveProperty("changes");
    // The quote was all it asked for; a justification is taken, never asked for (wave 7).
    expect(documentsOf(added)?.missing).toEqual([]);
    const [bound] = await boundOf(caseId);
    expect(bound).toMatchObject({ name: "Laptop quote", version_number: 1 });
    const version = added.evidence.find((e) => e.document_name === "Laptop quote");
    const text = await h.run<{ content: string }>("get-rendition", "reviewer", {
      document_version_id: version?.document_version_id,
      kind: "text",
    });
    expect(text.content).toBe("Quote: six laptops.");
    expect(await confirmedAt(fileId)).toEqual(h.clock.now());
  });

  it("refuses a type or a requirement the case does not ask for, in the engine's words, and leaves the upload to send again", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Wrong type vendor" });
    const caseId = started.case.id;
    const fileId = await upload("Why we need it.");
    await expect(add(caseId, fileId, "budget")).rejects.toSatisfy(
      (e) =>
        refusedWith("type-not-needed")(e) &&
        (e as Error).message === refusals.typeNotNeeded("Quote", "Budget").message,
    );
    await expect(add(caseId, fileId, "quote", { requirement_id: "nowhere" })).rejects.toSatisfy(
      (e) =>
        refusedWith("unknown-requirement")(e) &&
        (e as Error).message === refusals.unknownRequirement().message,
    );
    expect(await confirmedAt(fileId)).toBeNull();
    await add(caseId, fileId, "justification");
    expect((await boundOf(caseId)).map((d) => d.name)).toEqual(["file.txt"]);
    await expect(add(caseId, fileId, "quote")).rejects.toSatisfy(refusedWith("upload-missing"));
  });

  it("refuses a person not asked and without route, in the engine's words, and takes the starter and a route holder", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Asked vendor" });
    const caseId = started.case.id;
    // The reviewer may write but is not asked for the quote and does not manage the route.
    const theirs = await upload("Not mine to give.", { person: "reviewer" });
    // Refused before the file is read back.
    const read = vi.spyOn(h.ports.storage, "read");
    await expect(add(caseId, theirs, "quote", {}, {}, "reviewer")).rejects.toSatisfy(
      (e) =>
        refusedWith("not-eligible")(e) &&
        (e as Error).message ===
          refusals.notEligible("Rowan Reviewer", "add evidence toward Quote").message,
    );
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
    expect(await confirmedAt(theirs, "reviewer")).toBeNull();
    await add(caseId, await upload("The quote."), "quote");
    await add(caseId, await upload("Why.", { person: "admin" }), "justification", {}, {}, "admin");
    expect((await boundOf(caseId)).map((d) => d.name)).toEqual(["file.txt", "file.txt"]);
    // Toward no requirement, writing to the project is enough.
    const note = await h.seedDocument({ name: "Note", typeSlug: "quote", projectId: project() });
    await h.run("add-evidence", "reviewer", {
      project_id: project(),
      case_id: caseId,
      kind: "document",
      document_version_id: note.versionIds[0],
    });
    expect(await boundOf(caseId)).toHaveLength(3);
  });

  it("adds a file of a full type as a new version of the document there, which keeps its name, and says so beforehand", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Newer version vendor" });
    const caseId = started.case.id;
    const first = (await add(caseId, await upload("Quote: 700."), "quote", { name: "Desk quote" }))
      .body as Answer;
    const desk = first.evidence.find((e) => e.document_name === "Desk quote");
    expect(documentsOf(first)?.accepts).toEqual([
      {
        slug: "quote",
        name: "Quote",
        missing: false,
        returned: false,
        replaces: {
          id: desk?.document_id,
          name: "Desk quote",
          sentence: replacesSentence("quote", "Desk quote"),
        },
      },
      {
        slug: "justification",
        name: "Justification",
        missing: false,
        returned: false,
        replaces: null,
      },
    ]);
    const second = (await add(caseId, await upload("Quote: 650."), "quote", { name: "Ignored" }))
      .body as Answer;
    expect(second.evidence.map((e) => e.document_name)).not.toContain("Ignored");
    expect((await boundOf(caseId)).map((d) => [d.name, d.version_number, d.superseded])).toEqual([
      ["Desk quote", 1, true],
      ["Desk quote", 2, false],
    ]);
  });

  it("gives an archived document no new version, and makes the file a new document", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Archived vendor" });
    const caseId = started.case.id;
    const first = (await add(caseId, await upload("Quote: 700."), "quote", { name: "Old quote" }))
      .body as Answer;
    const old = first.evidence.find((e) => e.document_name === "Old quote");
    await h.run("archive-document", "requester", { document_id: old?.document_id });
    const read = await h.run<Answer>("get-case", "requester", {
      project_id: project(),
      case_id: caseId,
    });
    expect(documentsOf(read)?.accepts.find((t) => t.slug === "quote")?.replaces).toBeNull();
    await add(caseId, await upload("Quote: 650."), "quote", { name: "New quote" });
    expect((await boundOf(caseId)).map((d) => [d.name, d.version_number])).toEqual([
      ["Old quote", 1],
      ["New quote", 1],
    ]);
  });

  it("binds no version of an archived document", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Archived version vendor" });
    const shelved = await h.seedDocument({
      name: "Shelved",
      typeSlug: "quote",
      projectId: project(),
    });
    await h.run("archive-document", "requester", { document_id: shelved.documentId });
    await expect(
      h.run("add-evidence", "requester", {
        project_id: project(),
        case_id: started.case.id,
        kind: "document",
        requirement_id: "documents",
        document_version_id: shelved.versionIds[0],
      }),
    ).rejects.toSatisfy(refusedWith("document-archived"));
  });

  it("refuses a file toward a removed requirement before the file is read", async () => {
    const caseId = (await h.submittedPurchase({ amount: "700", vendor: "Removed step vendor" })).id;
    await h.run("remove-requirement", "admin", {
      project_id: project(),
      case_id: caseId,
      requirement_id: "budget",
      reason: "Paid from petty cash.",
    });
    const read = vi.spyOn(h.ports.storage, "read");
    try {
      await expect(
        add(caseId, uuidv7(), "quote", { requirement_id: "budget" }, {}, "admin"),
      ).rejects.toSatisfy(refusedWith("requirement-removed"));
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it("refuses a file on an ended case before reading or extracting it", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Ended case vendor" });
    const caseId = started.case.id;
    await h.run("close-case", "admin", {
      project_id: project(),
      case_id: caseId,
      reason: "Bought elsewhere.",
    });
    const fileId = await upload("Quote: too late.");
    const read = vi.spyOn(h.ports.storage, "read");
    const extract = vi.spyOn(h.ports.documentProcessing, "extractText");
    try {
      await expect(add(caseId, fileId, "quote")).rejects.toSatisfy(refusedWith("case-ended"));
      // The end comes first, as `run` puts it: an upload not there is not looked for.
      await expect(add(caseId, uuidv7(), "quote")).rejects.toSatisfy(refusedWith("case-ended"));
      expect(read).not.toHaveBeenCalled();
      expect(extract).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      extract.mockRestore();
    }
    expect(await confirmedAt(fileId)).toBeNull();
  });

  it("refuses an upload another add confirmed while its file was being read", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Raced upload vendor" });
    const fileId = await upload("Quote: read twice.");
    const key = `${h.organization.organizationId}/${fileId}`;
    const real = h.ports.storage.read.bind(h.ports.storage);
    // The other add confirms the upload between this one's check and its transaction.
    const read = vi.spyOn(h.ports.storage, "read").mockImplementation(async (at) => {
      if (at === key)
        await h.sql("system", (tx) =>
          tx.execute(sql`UPDATE pending_uploads SET confirmed_at = now() WHERE id = ${fileId}`),
        );
      return real(at);
    });
    try {
      await expect(add(started.case.id, fileId, "quote")).rejects.toSatisfy(
        refusedWith("upload-confirmed"),
      );
    } finally {
      read.mockRestore();
    }
  });

  it("reads nothing for a case that is not there, another project's upload, or a caller who may not write", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Nothing read vendor" });
    const caseId = started.case.id;
    const elsewhere = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
            VALUES (${elsewhere}, ${h.organization.organizationId}, 'Elsewhere', ${`else-${elsewhere.slice(-6)}`}, ${h.people.admin.id})`,
      ),
    );
    const theirs = await upload("Quote elsewhere.", { person: "admin", projectId: elsewhere });
    const mine = await upload("Quote read by nobody.", { person: "approver" });
    await h.revokeGrants("approver");
    await h.grantRole("approver", "Viewer", project());
    const read = vi.spyOn(h.ports.storage, "read");
    try {
      await expect(add(uuidv7(), mine, "quote", {}, {}, "approver")).rejects.toSatisfy(isNotFound);
      await expect(add(caseId, theirs, "quote", {}, {}, "admin")).rejects.toSatisfy(
        refusedWith("upload-missing"),
      );
      await expect(add(caseId, mine, "quote", {}, {}, "approver")).rejects.toSatisfy(
        isNotPermitted,
      );
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
    expect(await confirmedAt(theirs, "admin")).toBeNull();
  });

  it("refuses a file without its type, name, or requirement, or with a role, before reading it", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Shape vendor" });
    const fileId = await upload("Quote of the wrong shape.");
    const read = vi.spyOn(h.ports.storage, "read");
    try {
      // Each issue names its own field; the shared schema words it, and its own test pins that.
      for (const [field, extra] of [
        ["document_type_slug", { document_type_slug: undefined }],
        ["original_name", { original_name: undefined }],
        ["requirement_id", { requirement_id: undefined }],
        ["role", { role: "quote" }],
      ] as const) {
        await expect(add(started.case.id, fileId, "quote", extra), field).rejects.toSatisfy(
          invalidAt(field),
        );
      }
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it("takes any file name, stored without control characters and cut to 255, and a typed name by its rule", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Names vendor" });
    const caseId = started.case.id;
    const fileId = await upload("Quote named.");
    // The schema's own words for a blank or long name, and the service's for a null character.
    const said = (name: string) => documentName.safeParse(name).error?.issues[0]?.message;
    for (const [name, message] of [
      ["   ", said("   ")],
      ["Quote\u0000", "Text cannot hold a null character."],
      ["q".repeat(256), said("q".repeat(256))],
    ]) {
      await expect(add(caseId, fileId, "quote", { name })).rejects.toSatisfy(
        (e) =>
          invalidAt("name")(e) &&
          (e as { details: { issues: { message: string }[] } }).details.issues[0]?.message ===
            message,
      );
    }
    await add(caseId, fileId, "quote", { original_name: `quote\t${"q".repeat(300)}.txt` });
    const [bound] = await boundOf(caseId);
    expect(bound?.name).toBe(`quote${"q".repeat(246)}.txt`);
    const stored = await h.sql("admin", (tx) =>
      rows<{ original_name: string }>(
        tx,
        sql`SELECT original_name FROM files WHERE id = ${fileId}`,
      ),
    );
    expect(stored).toEqual([{ original_name: bound?.name }]);
  });

  it("replays a repeat under the same key without a second document", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Replay vendor" });
    const caseId = started.case.id;
    const fileId = await upload("Quote once.");
    const key = uuidv7();
    const first = await add(caseId, fileId, "quote", {}, { idempotencyKey: key });
    const again = await add(caseId, fileId, "quote", {}, { idempotencyKey: key });
    expect(again.replayed).toBe(true);
    expect(again.body).toEqual(first.body);
    expect(await boundOf(caseId)).toHaveLength(1);
  });

  it("reads the file before the case is locked, so a decision on the case waits for nothing", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Slow read vendor" });
    const caseId = started.case.id;
    const fileId = await upload("Quote read slowly.");
    const extracting = Promise.withResolvers<void>();
    const latch = Promise.withResolvers<void>();
    h.ports.documentProcessing.hold = async () => {
      extracting.resolve();
      await latch.promise;
    };
    let adding: Promise<unknown> = Promise.resolve();
    try {
      adding = add(caseId, fileId, "quote");
      await extracting.promise;
      await h.sql("admin", async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '1s'`);
        await tx.execute(sql`SELECT id FROM cases WHERE id = ${caseId} FOR UPDATE`);
      });
    } finally {
      h.ports.documentProcessing.hold = null;
      latch.resolve();
    }
    await adding;
    expect(await boundOf(caseId)).toHaveLength(1);
  });
});
