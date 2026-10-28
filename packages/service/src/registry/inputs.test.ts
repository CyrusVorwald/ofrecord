import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { invalid, isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  type PurchaseRequest,
} from "../testing/harness.ts";

/**
 * What the registry adds to a contract's own reading of its input: a Project or Case the caller
 * cannot reach is not found before anything is written, and a reason is stored as the sentence
 * shows it. The schemas package pins each field's own rule and message.
 */
describe.skipIf(!hasDatabase())("text inputs at the registry", () => {
  let h: Harness;
  let pr: PurchaseRequest;
  beforeAll(async () => {
    h = await createHarness();
    pr = await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h?.close();
  });

  const refusedAt = (field: string, message?: string) => (e: unknown) =>
    isServiceError(e, "invalid") &&
    (e.details.issues as { path: PropertyKey[]; message: string }[]).some(
      (i) => i.path.join(".") === field && (message === undefined || i.message === message),
    );
  const count = (table: string, where = sql`true`) =>
    h.sql("admin", async (tx) =>
      Number(
        (
          await rows<{ n: string }>(
            tx,
            sql`SELECT count(*) AS n FROM ${sql.raw(table)} WHERE ${where}`,
          )
        )[0]?.n,
      ),
    );
  const counts = (tables: string[]) => Promise.all(tables.map((t) => count(t)));

  it("answers a project that does not exist not found to an organization administrator, writing nothing", async () => {
    const project_id = uuidv7();
    const written = ["objects", "forms", "policies"];
    const before = await counts(written);
    for (const [operation, input] of [
      ["create-object", { project_id, name: "Ghost", plural_name: "Ghosts", slug: "ghost" }],
      ["create-form", { project_id, name: "Ghost", slug: "ghost" }],
      ["create-policy", { project_id, name: "Ghost", slug: "ghost" }],
    ] as const) {
      await expect(h.run(operation, "admin", input), operation).rejects.toMatchObject({
        code: "not_found",
        message: "That project was not found.",
      });
    }
    expect(await counts(written)).toEqual(before);
  });

  it("answers a project the caller cannot see not found, whatever they hold across the organization", async () => {
    // An Organization-wide Viewer sees every Project and may define in none.
    await h.grantRole("approver", "Viewer", null);
    try {
      await expect(
        h.run("create-object", "approver", {
          project_id: uuidv7(),
          name: "Ghost",
          plural_name: "Ghosts",
          slug: "ghost",
        }),
      ).rejects.toMatchObject({ code: "not_found", message: "That project was not found." });
      await expect(
        h.run("create-object", "approver", {
          project_id: pr.projectId,
          name: "Ghost",
          plural_name: "Ghosts",
          slug: "ghost",
        }),
      ).rejects.toMatchObject({ code: "not_permitted" });
    } finally {
      await h.revokeGrants("approver", { role: "Viewer", projectId: null });
    }
  });

  it("runs an operation's outside work only once its scope admits the Project and the Case", async () => {
    // The work before the transaction (a fetch, a model's call) is the operation's own; the
    // registry checks the caller's Project and Case first (quality E-7), so a caller it refuses
    // causes none of it.
    const op = h.service.registry.get("draft-case-brief");
    if (!op?.prepare) throw new Error("draft-case-brief has outside work to run.");
    const original = op.prepare;
    let prepared = 0;
    op.prepare = async () => {
      prepared += 1;
      throw invalid("Prepared.");
    };
    try {
      const started = await h.submittedPurchase();
      const notFound = (message: string) => ({ code: "not_found", message });
      await expect(
        h.run("draft-case-brief", "admin", { project_id: uuidv7(), case_id: started.id }),
      ).rejects.toMatchObject(notFound("That project was not found."));
      await expect(
        h.run("draft-case-brief", "admin", { project_id: pr.projectId, case_id: uuidv7() }),
      ).rejects.toMatchObject({ code: "not_found" });
      expect(prepared).toBe(0);
      await expect(
        h.run("draft-case-brief", "admin", { project_id: pr.projectId, case_id: started.id }),
      ).rejects.toMatchObject({ message: "Prepared." });
      expect(prepared).toBe(1);
    } finally {
      op.prepare = original;
    }
  });

  it("records a reason as trimmed as the sentence shows it, and refuses a blank or over-long one", async () => {
    const c = await h.startPurchase({ amount: "500" });
    const at = { project_id: pr.projectId, case_id: c.case.id };
    const preview = await h.run<{ confirmation: string }>(
      "waive-requirement",
      "admin",
      { ...at, requirement_id: "documents", reason: "  Covered.  " },
      { dryRun: true },
    );
    expect(preview.confirmation).toMatch(/ Reason: Covered\.$/);
    for (const [reason, message] of [
      ["   ", "Enter a reason."],
      ["r".repeat(10_001), "A reason is at most 10,000 characters."],
    ]) {
      await expect(
        h.run("remove-requirement", "admin", { ...at, requirement_id: "documents", reason }),
      ).rejects.toSatisfy(refusedAt("reason", message));
    }
    await h.run("remove-requirement", "admin", {
      ...at,
      requirement_id: "documents",
      reason: "  padded  ",
    });
    const history = await h.run<{
      items: { command: string; reason: string | null; sentence: string }[];
    }>("get-case-history", "requester", at);
    const removed = history.items.find((e) => e.command === "remove_requirement");
    expect(removed?.reason).toBe("padded");
    expect(removed?.sentence).toContain(": padded.");
  });

  it("still reads a process version and a form version stored before names and sizes had their rules", async () => {
    const long = "n".repeat(300);
    const processVersionId = uuidv7();
    const formVersionId = uuidv7();
    await h.sql("admin", async (tx) => {
      await tx.execute(
        sql`INSERT INTO process_versions (id, organization_id, project_id, process_id, version_number, definition, definition_schema_version, verification_report, sentences, changes, source, created_by_actor_id)
            SELECT ${processVersionId}, organization_id, project_id, process_id, version_number + 100,
                   jsonb_set(jsonb_set(definition, '{name}', '"   "'), '{requirements,1,name}', to_jsonb(${long}::text)),
                   definition_schema_version, verification_report, sentences, changes, source, created_by_actor_id
            FROM process_versions WHERE id = ${pr.processVersionId}`,
      );
      await tx.execute(
        sql`UPDATE processes SET current_version_id = ${processVersionId} WHERE id = ${pr.processId}`,
      );
      await tx.execute(
        sql`INSERT INTO form_versions (id, organization_id, project_id, form_id, version_number, schema, schema_version, created_by_actor_id)
            SELECT ${formVersionId}, organization_id, project_id, form_id, version_number + 100,
                   jsonb_set(schema, '{fields,0,label}', to_jsonb(${long}::text)), schema_version, created_by_actor_id
            FROM form_versions WHERE form_id = ${pr.formId} ORDER BY version_number DESC LIMIT 1`,
      );
      await tx.execute(
        sql`UPDATE forms SET current_version_id = ${formVersionId} WHERE id = ${pr.formId}`,
      );
    });
    const process = await h.run<{
      current_version: { definition: { name: string; requirements: { name: string }[] } };
      intake_form: { schema: { fields: { label: string }[] } };
    }>("get-process", "requester", { project_id: pr.projectId, process_id: pr.processId });
    expect(process.current_version.definition.name).toBe("   ");
    expect(process.current_version.definition.requirements[1]?.name).toBe(long);
    expect(process.intake_form.schema.fields[0]?.label).toBe(long);
    const form = await h.run<{ current_version: { schema: { fields: { label: string }[] } } }>(
      "get-form",
      "requester",
      { form_id: pr.formId },
    );
    expect(form.current_version.schema.fields[0]?.label).toBe(long);
    const c = await h.startPurchase({ amount: "500" });
    const read = await h.run<{ case: { process_version_id: string } }>("get-case", "requester", {
      project_id: pr.projectId,
      case_id: c.case.id,
    });
    expect(read.case.process_version_id).toBe(processVersionId);
    await h.run("get-case-history", "requester", { project_id: pr.projectId, case_id: c.case.id });
  });
});
