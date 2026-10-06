import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  type PurchaseRequest,
} from "../testing/harness.ts";

/**
 * A command checks the authority it rests on before it reads anything its body names
 * (docs/case-model.md, Execution core): a caller without it is refused `not-permitted` on every
 * path a body can take, never a refusal that tells them about a document, an attribute, or a
 * version, and nothing is stored.
 */
describe.skipIf(!hasDatabase())("authority before the body", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  let caseId: string;
  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
    caseId = (await h.submittedPurchase()).id;
    // The reviewer reads the Project and nothing more.
    await h.revokeGrants("reviewer");
    await h.grantRole("reviewer", "Viewer", purchase.projectId);
  });
  afterAll(async () => {
    await h.close();
  });

  const at = () => ({ project_id: purchase.projectId, case_id: caseId });
  const notPermitted = (e: unknown) =>
    (isServiceError(e, "refused") &&
      (e.details.refusal as { code: string }).code === "not-permitted") ||
    isServiceError(e, "not_permitted");
  /** What any of these commands would store. */
  const stored = () =>
    h.sql(
      "admin",
      async (tx) =>
        (
          await rows<{ n: number }>(
            tx,
            sql`SELECT (SELECT count(*) FROM case_history WHERE case_id = ${caseId})
                   + (SELECT count(*) FROM evidence WHERE case_id = ${caseId})
                   + (SELECT count(*) FROM attribute_values WHERE case_id = ${caseId})
                   + (SELECT count(*) FROM documents) + (SELECT count(*) FROM files)
                   + (SELECT count(*) FROM document_versions)
                   + (SELECT count(*) FROM pending_uploads WHERE confirmed_at IS NOT NULL) AS n`,
          )
        )[0]?.n,
    );

  it.each([
    ["a document version", { kind: "document", document_version_id: uuidv7() }],
    ["a form response", { kind: "form_response", form_response_id: uuidv7() }],
  ])("refuses adding %s as evidence", async (_, body) => {
    const before = await stored();
    await expect(
      h.run("add-evidence", "reviewer", { ...at(), requirement_id: "documents", ...body }),
    ).rejects.toSatisfy(notPermitted);
    expect(await stored()).toBe(before);
  });

  it("refuses an uploaded file and leaves the upload unconfirmed", async () => {
    const bytes = new TextEncoder().encode("Quote, refused.");
    const reserved = await h.run<{ file_id: string }>("create-upload", "requester", {
      project_id: purchase.projectId,
      content_type: "text/plain",
      size_bytes: bytes.byteLength,
    });
    await h.ports.storage.put(
      `${h.organization.organizationId}/${reserved.file_id}`,
      bytes,
      "text/plain",
    );
    const before = await stored();
    await expect(
      h.run("add-evidence", "reviewer", {
        ...at(),
        kind: "document",
        requirement_id: "documents",
        file_id: reserved.file_id,
        document_type_slug: "quote",
        original_name: "quote.txt",
      }),
    ).rejects.toSatisfy(notPermitted);
    expect(await stored()).toBe(before);
  });

  it("refuses setting a record's attribute, not saying it belongs to the record", async () => {
    const before = await stored();
    await expect(
      h.run("set-fact", "reviewer", { ...at(), attribute: "amount", value: "5" }),
    ).rejects.toSatisfy(notPermitted);
    expect(await stored()).toBe(before);
  });

  it("refuses a migration to an older version, not saying it is older", async () => {
    await expect(
      h.run("migrate-case", "reviewer", { ...at(), process_version_id: purchase.processVersionId }),
    ).rejects.toSatisfy(notPermitted);
  });

  it("refuses a decision citing other evidence, not saying it was replaced", async () => {
    const before = await stored();
    await expect(
      h.run("decide", "reviewer", {
        ...at(),
        requirement_id: "budget",
        outcome: "Approve",
        evidence_ids: [uuidv7()],
      }),
    ).rejects.toSatisfy(notPermitted);
    expect(await stored()).toBe(before);
  });
});
