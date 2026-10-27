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
 * Text a person types reaches the database only as the contract reads it: a name on one line and
 * bounded, a reason trimmed and bounded, and never a NUL, which Postgres text cannot hold. Each
 * refusal answers invalid at the field and writes nothing.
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
  const lineBreaks = "A name cannot hold tabs or line breaks.";
  const nul = "Text cannot hold a null character.";

  it("refuses a name holding a NUL or a line break wherever a name is given, and writes nothing", async () => {
    const forms = await count("forms");
    await expect(
      h.run("create-form", "admin", {
        project_id: pr.projectId,
        name: "x\u0000y",
        slug: "nul-form",
      }),
    ).rejects.toSatisfy(refusedAt("name", nul));
    expect(await count("forms")).toBe(forms);
    await expect(h.run("create-project", "admin", { name: "a\u0000b" })).rejects.toSatisfy(
      refusedAt("name", nul),
    );
    await expect(
      h.run("create-process", "admin", {
        project_id: pr.projectId,
        object_id: pr.objectId,
        name: "line\nbreak",
        slug: "line-break",
      }),
    ).rejects.toSatisfy(refusedAt("name", lineBreaks));
    const definition = {
      sort: "created",
      direction: "asc",
      group: "none",
      columns: ["number"],
    };
    await expect(
      h.run("create-view", "requester", { project_id: pr.projectId, name: "a\u0000b", definition }),
    ).rejects.toSatisfy(refusedAt("name", nul));
  });

  it("refuses a NUL in any text, at its field, before any operation runs, and writes nothing", async () => {
    const c = await h.startPurchase({ amount: "500" });
    const comment = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: c.case.id,
      body: "Fine.",
    });
    const policy = await h.run<{ id: string }>("create-policy", "admin", {
      project_id: pr.projectId,
      name: "Nul policy",
      slug: "nul-policy",
    });
    const document = await h.run<{ id: string }>("create-document", "requester", {
      project_id: pr.projectId,
      document_type_slug: "quote",
      name: "Nul quote",
    });
    const written = [
      "objects",
      "records",
      "form_versions",
      "policy_versions",
      "pending_uploads",
      "form_responses",
    ];
    const before = await counts(written);
    const cases: [string, "admin" | "requester", object, string][] = [
      ["create-object", "admin", { name: "a\u0000", plural_name: "As", slug: "nul-a" }, "name"],
      ["create-policy", "admin", { name: "a\u0000b", slug: "nul-b" }, "name"],
      [
        "save-policy-version",
        "admin",
        { policy_id: policy.id, text: "a\u0000b", effective_from: "2026-01-01" },
        "text",
      ],
      [
        "create-record",
        "requester",
        { object_id: pr.objectId, values: { vendor: "a\u0000b" } },
        "values.vendor",
      ],
      [
        "create-record",
        "requester",
        { object_id: pr.objectId, values: { tags: ["ok", "a\u0000b"] } },
        "values.tags.1",
      ],
      [
        "submit-form",
        "requester",
        { form_id: pr.formId, project_id: pr.projectId, values: { vendor: "a\u0000b" } },
        "values.vendor",
      ],
      [
        "save-form-version",
        "admin",
        { form_id: pr.formId, schema: { fields: [{ label: "x\u0000y" }] } },
        "schema.fields.0.label",
      ],
      [
        "save-form-version",
        "admin",
        { form_id: pr.formId, schema: { fields: [{ description: "x\u0000y" }] } },
        "schema.fields.0.description",
      ],
      ["create-comment", "requester", { case_id: c.case.id, body: "a\u0000b" }, "body"],
      ["update-comment", "requester", { comment_id: comment.id, body: "a\u0000b" }, "body"],
      [
        "create-upload",
        "requester",
        { project_id: pr.projectId, content_type: "text/plain\u0000", size_bytes: 10 },
        "content_type",
      ],
      [
        "create-document-version",
        "requester",
        { document_id: document.id, content_type: "text/plain\u0000", size_bytes: 10 },
        "content_type",
      ],
      [
        "close-case",
        "admin",
        { project_id: pr.projectId, case_id: c.case.id, reason: "a\u0000b" },
        "reason",
      ],
      [
        "save-process-version",
        "admin",
        {
          project_id: pr.projectId,
          process_id: pr.processId,
          base_version_id: null,
          definition: { name: "ok", requirements: [{ name: "bad\u0000name" }] },
        },
        "definition.requirements.0.name",
      ],
      [
        "update-record",
        "requester",
        { record_id: c.case.record_id, values: { "a\u0000": "b" } },
        "values.a\u0000",
      ],
    ];
    for (const [operation, person, input, field] of cases) {
      await expect(h.run(operation, person, input), operation).rejects.toSatisfy(
        refusedAt(field, nul),
      );
    }
    await expect(
      h.run(
        "close-case",
        "admin",
        { project_id: pr.projectId, case_id: c.case.id, reason: "a\u0000b" },
        { dryRun: true },
      ),
    ).rejects.toSatisfy(refusedAt("reason", nul));
    expect(await counts(written)).toEqual(before);
    expect(await count("comments", sql`id = ${comment.id} AND body = 'Fine.'`)).toBe(1);
  });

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

  it("names a value of the wrong type in plain language", async () => {
    const upload = (input: object) =>
      h.run("create-upload", "requester", { project_id: pr.projectId, ...input });
    await expect(upload({ content_type: "text/plain", size_bytes: 1.5 })).rejects.toSatisfy(
      refusedAt("size_bytes", "Enter a whole number."),
    );
    await expect(upload({ content_type: "text/plain", size_bytes: "5" })).rejects.toSatisfy(
      refusedAt("size_bytes", "Enter a number."),
    );
    await expect(upload({ size_bytes: 5 })).rejects.toSatisfy(
      refusedAt("content_type", "Enter a value."),
    );
    await expect(upload({ content_type: 5, size_bytes: 5 })).rejects.toSatisfy(
      refusedAt("content_type", "Enter text."),
    );
  });

  it("names a value out of bounds or not among the options in plain language", async () => {
    const list = (input: object) =>
      h.run("list-cases", "requester", { project_id: pr.projectId, ...input });
    await expect(list({ limit: 201 })).rejects.toSatisfy(
      refusedAt("limit", "Enter a number of at most 200."),
    );
    await expect(list({ sort: "nope" })).rejects.toSatisfy(
      refusedAt("sort", "Choose one of the options."),
    );
    await expect(
      h.run("generate-cases-audit-package", "admin", {
        project_id: pr.projectId,
        case_ids: [uuidv7()],
        formats: [],
      }),
    ).rejects.toSatisfy(refusedAt("formats", "Choose at least 1."));
  });

  it("holds a slug to 100 characters", async () => {
    const long = `a${"b".repeat(100)}`;
    await expect(
      h.run("create-object", "admin", { name: "Long", plural_name: "Longs", slug: long }),
    ).rejects.toSatisfy(refusedAt("slug", "A slug is at most 100 characters."));
    await expect(
      h.run("create-attribute", "admin", {
        object_id: pr.objectId,
        name: "Long",
        slug: long,
        type: "text",
      }),
    ).rejects.toSatisfy(refusedAt("slug", "A slug is at most 100 characters."));
  });

  it("names a view like anything else, on create and on change", async () => {
    const definition = {
      sort: "created",
      direction: "asc",
      group: "none",
      columns: ["number"],
    };
    const view = await h.run<{ id: string; name: string }>("create-view", "requester", {
      project_id: pr.projectId,
      name: "n".repeat(200),
      definition,
    });
    const tooLong = "A name is at most 200 characters.";
    await expect(
      h.run("create-view", "requester", {
        project_id: pr.projectId,
        name: "n".repeat(201),
        definition,
      }),
    ).rejects.toSatisfy(refusedAt("name", tooLong));
    await expect(
      h.run("update-view", "requester", {
        project_id: pr.projectId,
        view_id: view.id,
        name: "n".repeat(201),
      }),
    ).rejects.toSatisfy(refusedAt("name", tooLong));
    const kept = await h.run<{ name: string }>("get-view", "requester", {
      project_id: pr.projectId,
      view_id: view.id,
    });
    expect(kept.name).toBe(view.name);
  });

  it("names a document as add-evidence does, on create and on rename", async () => {
    const doc = await h.run<{ id: string; name: string }>("create-document", "requester", {
      project_id: pr.projectId,
      document_type_slug: "quote",
      name: "  Quote  ",
    });
    expect(doc.name).toBe("Quote");
    const documents = await count("documents");
    for (const [name, message] of [
      ["Quote\u0000", nul],
      ["Quote\tx", lineBreaks],
      ["   ", "Enter a name."],
      ["q".repeat(256), "A name is at most 255 characters."],
    ]) {
      await expect(
        h.run("create-document", "requester", {
          project_id: pr.projectId,
          document_type_slug: "quote",
          name,
        }),
      ).rejects.toSatisfy(refusedAt("name", message));
      await expect(
        h.run("update-document", "requester", { document_id: doc.id, name }),
      ).rejects.toSatisfy(refusedAt("name", message));
    }
    expect(await count("documents")).toBe(documents);
    const renamed = await h.run<{ name: string }>("update-document", "requester", {
      document_id: doc.id,
      name: "  Renamed R  ",
    });
    expect(renamed.name).toBe("Renamed R");
  });

  it("stores a policy's citation trimmed, refuses blank text, and links only to a web address", async () => {
    await expect(
      h.run("create-policy", "admin", { name: "Blank", slug: "blank-citation", citation: "" }),
    ).rejects.toSatisfy(refusedAt("citation", "Enter a citation."));
    await expect(
      h.run("create-policy", "admin", {
        name: "Long",
        slug: "long-citation",
        citation: "c".repeat(201),
      }),
    ).rejects.toSatisfy(refusedAt("citation", "A citation is at most 200 characters."));
    const policy = await h.run<{ id: string; citation: string }>("create-policy", "admin", {
      name: "Padded",
      slug: "padded-citation",
      citation: "  2 CFR 200  ",
    });
    expect(policy.citation).toBe("2 CFR 200");
    const save = (input: object) =>
      h.run("save-policy-version", "admin", {
        policy_id: policy.id,
        text: "x",
        effective_from: "2026-01-01",
        ...input,
      });
    await expect(save({ text: "  \n\t " })).rejects.toSatisfy(refusedAt("text", "Enter the text."));
    for (const source_url of ["javascript:alert(1)", "ftp://a"]) {
      await expect(save({ source_url })).rejects.toSatisfy(
        refusedAt("source_url", "Enter a web address, such as https://example.gov/policy."),
      );
    }
    const read = await h.run<{ policy: { current_version_id: string | null } }>(
      "get-policy",
      "admin",
      {
        policy_id: policy.id,
      },
    );
    expect(read.policy.current_version_id).toBeNull();
    await save({ source_url: "https://example.gov/policy" });
    await save({ source_url: "http://example.gov/policy" });
  });

  it("refuses a blank part name in a saved process version", async () => {
    const current = await h.run<{
      current_version: { id: string; definition: { requirements: object[] } };
    }>("get-process", "admin", { project_id: pr.projectId, process_id: pr.processId });
    const { definition } = current.current_version;
    await expect(
      h.run("save-process-version", "admin", {
        project_id: pr.projectId,
        process_id: pr.processId,
        base_version_id: current.current_version.id,
        definition: {
          ...definition,
          requirements: definition.requirements.map((r, i) => (i ? r : { ...r, name: "   " })),
        },
      }),
    ).rejects.toSatisfy(refusedAt("definition.requirements.0.name", "Enter a name."));
  });

  it("refuses a blank inline requirement name and an over-long decision reason, and records nothing", async () => {
    const c = await h.startPurchase({ amount: "500" });
    const history = () => count("case_history", sql`case_id = ${c.case.id}`);
    const before = await history();
    await expect(
      h.run("add-requirement", "admin", {
        project_id: pr.projectId,
        case_id: c.case.id,
        reason: "Needed.",
        requirement: {
          id: "security",
          name: "   ",
          kind: "review",
          satisfiedBy: { any: true },
          assignment: { role: "Legal" },
        },
      }),
    ).rejects.toSatisfy(refusedAt("requirement.name", "Enter a name."));
    await expect(
      h.run("decide", "reviewer", {
        project_id: pr.projectId,
        case_id: c.case.id,
        requirement_id: "budget",
        outcome: "Return",
        rationale: "x".repeat(10_001),
      }),
    ).rejects.toSatisfy(refusedAt("rationale", "A reason is at most 10,000 characters."));
    expect(await history()).toBe(before);
    expect(await count("decisions", sql`case_id = ${c.case.id}`)).toBe(0);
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

  it("asks list-comments for one subject the way create-comment does", async () => {
    const c = await h.startPurchase({ amount: "500" });
    for (const input of [{}, { case_id: c.case.id, record_id: c.case.record_id }]) {
      const listed = h.run("list-comments", "requester", input);
      await expect(listed).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
      await expect(listed).rejects.toHaveProperty("details.issues", [
        { path: [], message: "Name a case or a record.", code: "invalid_value" },
      ]);
    }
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
