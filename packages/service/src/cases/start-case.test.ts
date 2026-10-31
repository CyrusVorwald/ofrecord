import { uuidv7 } from "@ofrecord/db/ids";
import type { FormSchema } from "@ofrecord/schemas";
import {
  attributeProblem,
  type CheckedAttribute,
  checkFormValues,
} from "@ofrecord/schemas/value-checks";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { one } from "../session/index.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type PurchaseRequest,
  untilWaiting,
} from "../testing/harness.ts";

type Started = {
  case: { id: string; record_id: string };
  evaluation: { requirements: { id: string; status: string }[] };
};

describe.skipIf(!hasDatabase())("start-case, field by field", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h?.close();
  });

  /**
   * What the shared value checks say of the intake's amount, urgent, and reason fields, as the
   * purchase form sets them; their own tests pin the words.
   */
  const intakeFields: FormSchema["fields"] = [
    { slug: "amount", label: "Amount", type: "currency", currency: "USD", required: true },
    { slug: "urgent", label: "Urgent", type: "checkbox" },
    { slug: "reason", label: "Reason for the purchase", type: "text", required: true },
  ];
  const owner = (values: Record<string, unknown>) =>
    checkFormValues({ fields: intakeFields }, values, "intake_values").issues;
  const ownerSays = (values: Record<string, unknown>) => owner(values)[0]?.message;
  /** What the shared value checks say of one record value, for a literal attribute. */
  const attributeSays = (
    slug: string,
    value: unknown,
    attribute?: Partial<CheckedAttribute> & Pick<CheckedAttribute, "name" | "type">,
  ) =>
    attributeProblem(
      attribute && {
        slug,
        config: {},
        is_required: false,
        is_multi_value: false,
        archived_at: null,
        ...attribute,
      },
      slug,
      value,
    );

  const start = (intake_values: Record<string, unknown>) =>
    h.run<Started>("start-case", "requester", {
      project_id: purchase.projectId,
      process_id: purchase.processId,
      intake_values,
    });

  it("names every bad field at its intake value, in the form's order", async () => {
    const error = await failure(
      start({
        item: "Mugs",
        urgent: "yes",
        vendor: "Mugs",
        amount: { amount: "a lot", currency: "USD" },
      }),
    );
    expect(error.status).toBe(400);
    expect(error.message).toBe("3 fields need changes.");
    // Amount's attribute is required too; the field already says what is wrong with it.
    const issues = error.details.issues as { path: unknown[]; message: string }[];
    expect(issues.map((i) => i.path)).toEqual([
      ["intake_values", "amount"],
      ["intake_values", "urgent"],
      ["intake_values", "reason"],
    ]);
    expect(issues).toEqual(owner({ urgent: "yes", amount: { amount: "a lot", currency: "USD" } }));
  });

  it("answers one problem with its own message", async () => {
    const error = await failure(
      start({ item: "V", amount: { amount: "10", currency: "USD" }, vendor: "V" }),
    );
    expect(error.details.issues).toMatchObject([{ path: ["intake_values", "reason"] }]);
    expect(error.message).toBe(ownerSays({ amount: { amount: "10", currency: "USD" } }));
  });

  it("refuses a currency other than the field's, and a code that is not one", async () => {
    const base = { item: "V", vendor: "V", reason: "R" };
    const other = await failure(start({ ...base, amount: { amount: "10", currency: "EUR" } }));
    expect(other.message).toBe(ownerSays({ ...base, amount: { amount: "10", currency: "EUR" } }));
    const lower = await failure(start({ ...base, amount: { amount: "10", currency: "usd" } }));
    expect(lower.message).toBe(ownerSays({ ...base, amount: { amount: "10", currency: "usd" } }));
  });

  it("stores an amount grouped in threes without its commas, so thresholds read it", async () => {
    const started = await start({
      amount: { amount: "30,000.00", currency: "USD" },
      item: "Grouped",
      vendor: "Grouped",
      reason: "R",
    });
    // 30,000 is over the 25,000 Legal review threshold, so it applies and waits on the documents.
    expect(started.evaluation.requirements.find((r) => r.id === "legal")?.status).toBe("blocked");
    const record = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "requester",
      { ids: [started.case.record_id] },
    );
    expect(record.items[0]?.values.amount).toEqual({ amount: "30000.00", currency: "USD" });
    const decimalComma = await failure(
      start({ item: "V", amount: { amount: "30,00", currency: "USD" }, vendor: "V", reason: "R" }),
    );
    expect(decimalComma.message).toBe(
      ownerSays({ amount: { amount: "30,00", currency: "USD" }, reason: "R" }),
    );
    const places = await failure(
      start({ item: "V", amount: { amount: "10.555", currency: "USD" }, vendor: "V", reason: "R" }),
    );
    expect(places.details.issues).toEqual([
      {
        path: ["intake_values", "amount"],
        message: ownerSays({ amount: { amount: "10.555", currency: "USD" }, reason: "R" }),
      },
    ]);
  });

  it("stores the title get-case shows", async () => {
    const storedTitle = (caseId: string) =>
      h.sql("admin", (tx) =>
        one<{ title: string }>(tx, sql`SELECT title FROM cases WHERE id = ${caseId}`),
      );
    const shown = (caseId: string) =>
      h.run<{ title: string }>("get-case", "requester", {
        project_id: purchase.projectId,
        case_id: caseId,
      });
    const named = await start({
      amount: { amount: "10", currency: "USD" },
      item: "Stored title",
      vendor: "Stored title",
      reason: "R",
    });
    expect((await storedTitle(named.case.id))?.title).toBe("Stored title");
    expect((await shown(named.case.id)).title).toBe("Stored title");
  });

  it("reports a required attribute at the intake field that feeds it, else at its value", async () => {
    const got = await h.run<{ intake_form: { schema: FormSchema } }>("get-process", "requester", {
      project_id: purchase.projectId,
      process_id: purchase.processId,
    });
    const fields = got.intake_form.schema.fields;
    const save = (schema: FormSchema) =>
      h.run("save-form-version", "admin", { form_id: purchase.formId, schema });
    try {
      // Vendor is optional on the form but required on the record.
      await save({
        schemaVersion: 1,
        fields: fields.map((f) => (f.slug === "vendor" ? { ...f, required: false } : f)),
      });
      const fed = await failure(
        start({ item: "V", amount: { amount: "10", currency: "USD" }, reason: "R" }),
      );
      const vendorRequired = attributeSays("vendor", undefined, {
        name: "Vendor",
        type: "text",
        is_required: true,
      });
      expect(fed.details.issues).toEqual([
        { path: ["intake_values", "vendor"], message: vendorRequired },
      ]);
      // No field feeds Vendor: the problem is at the record's value.
      await save({ schemaVersion: 1, fields: fields.filter((f) => f.slug !== "vendor") });
      const unfed = await failure(
        start({ item: "V", amount: { amount: "10", currency: "USD" }, reason: "R" }),
      );
      expect(unfed.details.issues).toEqual([
        { path: ["values", "vendor"], message: vendorRequired },
      ]);
    } finally {
      await save({ schemaVersion: 1, fields });
    }
  });

  it("leaves a problem with the setup at the record's value, where the summary shows it", async () => {
    const got = await h.run<{ intake_form: { schema: FormSchema } }>("get-process", "requester", {
      project_id: purchase.projectId,
      process_id: purchase.processId,
    });
    const fields = got.intake_form.schema.fields;
    const finish = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: purchase.objectId,
      name: "Finish",
      slug: "finish",
      type: "text",
    });
    // Archived before a form sets it, since archiving one a form sets is refused.
    await h.run("archive-attribute", "admin", { attribute_id: finish.id });
    await h.run("save-form-version", "admin", {
      form_id: purchase.formId,
      schema: {
        schemaVersion: 1,
        fields: [...fields, { slug: "finish", label: "Finish", type: "text", attribute: "finish" }],
      },
    });
    const error = await failure(
      start({
        amount: { amount: "10", currency: "USD" },
        item: "V",
        vendor: "V",
        reason: "R",
        finish: "matte",
      }),
    ).finally(() =>
      h.run("save-form-version", "admin", {
        form_id: purchase.formId,
        schema: { schemaVersion: 1, fields },
      }),
    );
    expect(error.details.issues).toEqual([
      {
        path: ["values", "finish"],
        message: attributeSays("finish", "matte", {
          name: "Finish",
          type: "text",
          archived_at: "2026-01-01T00:00:00Z",
        }),
      },
    ]);
  });

  it("names a bad inline value at its value, and an empty one leaves the intake's", async () => {
    const run = (values: Record<string, unknown>) =>
      h.run<Started>("start-case", "requester", {
        project_id: purchase.projectId,
        process_id: purchase.processId,
        values,
        intake_values: {
          amount: { amount: "10", currency: "USD" },
          item: "Fed",
          vendor: "Fed",
          reason: "R",
        },
      });
    const bad = await failure(run({ amount: { amount: "-1", currency: "USD" }, colour: "red" }));
    expect(bad.details.issues).toEqual([
      {
        path: ["values", "amount"],
        message: attributeSays(
          "amount",
          { amount: "-1", currency: "USD" },
          { name: "Amount", type: "currency" },
        ),
      },
      { path: ["values", "colour"], message: attributeSays("colour", "red") },
    ]);
    const started = await run({ vendor: null });
    const record = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "requester",
      { ids: [started.case.record_id] },
    );
    expect(record.items[0]?.values.vendor).toBe("Fed");
  });

  it("starts from a response to the intake form, and refuses another form's response or another object's record", async () => {
    const intake = {
      amount: { amount: "10", currency: "USD" },
      item: "Given",
      vendor: "Given",
      reason: "R",
    };
    const response = await h.run<{ id: string }>("submit-form", "requester", {
      form_id: purchase.formId,
      project_id: purchase.projectId,
      values: intake,
    });
    const started = await h.run<Started & { case: { intake_form_response_id: string } }>(
      "start-case",
      "requester",
      {
        project_id: purchase.projectId,
        process_id: purchase.processId,
        intake_form_response_id: response.id,
      },
    );
    expect(started.case.intake_form_response_id).toBe(response.id);
    const other = await h.run<{ form: { id: string } }>("create-form", "admin", {
      project_id: purchase.projectId,
      name: "Feedback",
      slug: "feedback",
      schema: { schemaVersion: 1, fields: [{ slug: "note", label: "Note", type: "text" }] },
    });
    const elsewhere = await h.run<{ id: string }>("submit-form", "requester", {
      form_id: other.form.id,
      project_id: purchase.projectId,
      values: { note: "Hi" },
    });
    const wrongForm = await failure(
      h.run("start-case", "requester", {
        project_id: purchase.projectId,
        process_id: purchase.processId,
        intake_form_response_id: elsewhere.id,
      }),
    );
    expect(wrongForm.message).toBe("That intake form response was not found.");
    // The Admin reads the Organization's Party record, so only the Object refuses it.
    const party = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Wrong object party" },
    });
    const wrongObject = await failure(
      h.run("start-case", "admin", {
        project_id: purchase.projectId,
        process_id: purchase.processId,
        record_id: party.id,
        intake_values: intake,
      }),
    );
    expect(wrongObject.message).toBe("That record was not found.");
  });

  it("refuses an intake answer that differs from the record's value or the inline value of its attribute", async () => {
    const base = { project_id: purchase.projectId, process_id: purchase.processId };
    const intake = {
      amount: { amount: "30000.00", currency: "USD" },
      item: "Held",
      vendor: "Held",
      reason: "R",
    };
    const first = await h.run<Started>("start-case", "requester", {
      ...base,
      intake_values: intake,
    });
    const count = () =>
      h.sql("admin", (tx) =>
        one<{ cases: number; responses: number; records: number }>(
          tx,
          sql`SELECT (SELECT count(*)::int FROM cases) AS cases, (SELECT count(*)::int FROM form_responses) AS responses,
                     (SELECT count(*)::int FROM records) AS records`,
        ),
      );
    const before = await count();
    const differs = await failure(
      h.run("start-case", "requester", {
        ...base,
        record_id: first.case.record_id,
        intake_values: { ...intake, amount: { amount: "5.00", currency: "USD" } },
      }),
    );
    expect(differs.details.issues).toEqual([
      { path: ["intake_values", "amount"], message: "This differs from the record's Amount." },
    ]);
    // An answer already refused for its type is named once.
    const wrongType = await failure(
      h.run("start-case", "requester", {
        ...base,
        record_id: first.case.record_id,
        intake_values: { ...intake, amount: "lots" },
      }),
    );
    expect(
      (wrongType.details.issues as { path: unknown[] }[]).filter(
        (i) => i.path.join() === "intake_values,amount",
      ),
    ).toHaveLength(1);
    const inline = await failure(
      h.run("start-case", "requester", {
        ...base,
        values: { vendor: "Other" },
        intake_values: intake,
      }),
    );
    expect(inline.details.issues).toEqual([
      { path: ["intake_values", "vendor"], message: "This differs from the record's Vendor." },
    ]);
    expect(await count()).toEqual(before);
    // The same answers, written another way, agree with the record.
    const same = await h.run<Started>("start-case", "requester", {
      ...base,
      record_id: first.case.record_id,
      intake_values: { ...intake, amount: { amount: "30,000", currency: "USD" } },
    });
    expect(same.case.record_id).toBe(first.case.record_id);
  });

  it("refuses a record with new values, and both or neither of a response and intake values", async () => {
    const base = { project_id: purchase.projectId, process_id: purchase.processId };
    const intake = {
      amount: { amount: "10", currency: "USD" },
      item: "V",
      vendor: "V",
      reason: "R",
    };
    const issuesOf = async (input: Record<string, unknown>) =>
      (await failure(h.run("start-case", "requester", { ...base, ...input }))).details.issues;
    expect(
      await issuesOf({
        record_id: "0190a7c0-0000-7000-8000-000000000000",
        values: { vendor: "x" },
        intake_values: intake,
      }),
    ).toEqual([
      expect.objectContaining({
        path: ["values"],
        message: "Give a record or new values, not both.",
      }),
    ]);
    expect(await issuesOf({})).toEqual([
      expect.objectContaining({
        path: ["intake_values"],
        message: "Give an intake form response or intake values.",
      }),
    ]);
    expect(
      await issuesOf({
        intake_form_response_id: "0190a7c0-0000-7000-8000-000000000000",
        intake_values: intake,
      }),
    ).toEqual([
      expect.objectContaining({
        path: ["intake_values"],
        message: "Give an intake form response or intake values.",
      }),
    ]);
  });

  it("lists only the processes a case can start under when asked", async () => {
    const create = (slug: string) =>
      h.run<{ id: string }>("create-process", "admin", {
        project_id: purchase.projectId,
        object_id: purchase.objectId,
        name: slug,
        slug,
      });
    const versionless = await create("versionless");
    const list = (startable?: boolean) =>
      h
        .run<{ items: { id: string }[] }>("list-processes", "requester", {
          project_id: purchase.projectId,
          ...(startable === undefined ? {} : { startable }),
        })
        .then((page) => page.items.map((p) => p.id));
    expect(await list()).toEqual(expect.arrayContaining([purchase.processId, versionless.id]));
    expect(await list(true)).toEqual([purchase.processId]);
    // What the list leaves out, start refuses.
    const refused = await failure(
      h.run("start-case", "requester", {
        project_id: purchase.projectId,
        process_id: versionless.id,
        intake_values: {},
      }),
    );
    expect(refused.code).toBe("not_found");
  });

  it("previews a start under the version a save made current while it waited for the process (runtime R1-4)", async () => {
    const { processId } = purchase;
    const saved = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    // A save in flight: a new version is current, and the process's row is locked until it commits.
    const saving = h.sql("admin", async (tx) => {
      const made = await one<{ id: string }>(
        tx,
        sql`INSERT INTO process_versions (id, organization_id, project_id, process_id, version_number, definition, definition_schema_version, verification_report, sentences, changes, created_by_actor_id)
            SELECT ${uuidv7()}, v.organization_id, v.project_id, v.process_id,
                   (SELECT max(version_number) + 1 FROM process_versions WHERE process_id = ${processId}),
                   v.definition, v.definition_schema_version, v.verification_report, v.sentences, v.changes, v.created_by_actor_id
              FROM process_versions v JOIN processes p ON p.current_version_id = v.id WHERE p.id = ${processId}
            RETURNING id`,
      );
      await tx.execute(
        sql`UPDATE processes SET current_version_id = ${made?.id} WHERE id = ${processId}`,
      );
      saved.resolve();
      await release.promise;
    });
    await saved.promise;
    // A preview runs the command's own read of the process, with no read before it.
    const previewing = h.run<{ dry_run: boolean }>(
      "start-case",
      "requester",
      {
        project_id: purchase.projectId,
        process_id: processId,
        intake_values: {
          item: "Waited",
          vendor: "Waited",
          reason: "R",
          amount: { amount: "10", currency: "USD" },
        },
      },
      { dryRun: true },
    );
    await untilWaiting(h, sql`wait_event_type = 'Lock' AND query LIKE '%FROM processes%'`);
    release.resolve();
    await saving;
    expect((await previewing).dry_run).toBe(true);
  });

  it("refuses a reader without project.write, whatever the form holds", async () => {
    await h.revokeGrants("approver");
    await h.grantRole("approver", "Viewer");
    const refused = await failure(
      h.run("start-case", "approver", {
        project_id: purchase.projectId,
        process_id: purchase.processId,
        intake_values: {},
      }),
    );
    expect(refused.code).toBe("not_permitted");
  });

  it("fills a new record's unset value from its attribute's default", async () => {
    await h.run("create-attribute", "admin", {
      object_id: purchase.objectId,
      name: "Priority",
      slug: "priority",
      type: "select",
      config: {
        options: [
          { id: "normal", label: "Normal" },
          { id: "high", label: "High" },
        ],
      },
      default_value: { option_id: "normal" },
    });
    const started = await start({
      amount: { amount: "10", currency: "USD" },
      item: "Defaulted",
      vendor: "Defaulted",
      reason: "R",
    });
    const read = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "requester",
      { ids: [started.case.record_id] },
    );
    expect(read.items[0]?.values.priority).toEqual({ option_id: "normal" });
  });

  // Final review C1: a record an import's Undo archived is gone, so no case starts about it.
  it("refuses a record that was archived, as a record that is not there", async () => {
    const first = await start({
      amount: { amount: "10", currency: "USD" },
      item: "Archived",
      vendor: "Archived",
      reason: "R",
    });
    // Archived as an import's Undo archives one, by the table's owner, outside its guard and its
    // row security, which binds the owner too.
    await h.db.transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE records NO FORCE ROW LEVEL SECURITY`);
      await tx.execute(
        sql`UPDATE records SET archived_at = now() WHERE id = ${first.case.record_id}`,
      );
      await tx.execute(sql`ALTER TABLE records FORCE ROW LEVEL SECURITY`);
    });
    const refused = await failure(
      h.run("start-case", "requester", {
        project_id: purchase.projectId,
        process_id: purchase.processId,
        record_id: first.case.record_id,
        intake_values: {
          amount: { amount: "10", currency: "USD" },
          item: "Archived",
          vendor: "Archived",
          reason: "R",
        },
      }),
    );
    expect(refused).toMatchObject({ code: "not_found" });
  });
});
