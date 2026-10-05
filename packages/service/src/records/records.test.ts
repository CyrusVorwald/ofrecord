import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError, type ServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("data operations", () => {
  let h: Harness;
  let objectId: string;
  let amountId: string;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it("lists the built-in Party object and creates a project object with attributes", async () => {
    const objects = await h.run<{ items: { slug: string; is_builtin: boolean }[] }>(
      "list-objects",
      "requester",
      {
        project_id: h.organization.projectId,
      },
    );
    expect(objects.items.map((o) => o.slug)).toEqual(["party"]);
    const party = await h.run<{ items: { id: string; slug: string; is_builtin: boolean }[] }>(
      "list-attribute-definitions",
      "requester",
      {
        object_id: h.organization.partyObjectId,
      },
    );
    expect(party.items.map((a) => a.slug).sort()).toEqual([
      "address",
      "email",
      "external_id",
      "kind",
      "name",
      "phone",
    ]);
    await expect(
      h.run("archive-attribute", "admin", { attribute_id: party.items[0]?.id }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));

    const created = await h.run<{ id: string; project_id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Vendor",
      plural_name: "Vendors",
      slug: "vendor",
    });
    objectId = created.id;
    const amount = await h.run<{ id: string; slug: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Amount",
      slug: "amount",
      type: "currency",
      is_required: true,
    });
    amountId = amount.id;
    await h.run("create-attribute", "admin", {
      object_id: objectId,
      name: "Tags",
      slug: "tags",
      type: "text",
      is_multi_value: true,
    });
    await h.run("create-attribute", "admin", {
      object_id: objectId,
      name: "Tier",
      slug: "tier",
      type: "select",
      config: {
        options: [
          { id: "gold", label: "Gold" },
          { id: "silver", label: "Silver" },
        ],
      },
    });
    const code = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Code",
      slug: "code",
      type: "text",
      is_unique: true,
    });
    const renamed = await h.run<{ name: string }>("update-attribute", "admin", {
      attribute_id: code.id,
      name: "Vendor code",
    });
    expect(renamed.name).toBe("Vendor code");
    const object = await h.run<{ name: string }>("update-object", "admin", {
      object_id: objectId,
      name: "Supplier",
    });
    expect(object.name).toBe("Supplier");
    // A Contributor may not define objects.
    await expect(
      h.run("create-object", "requester", {
        project_id: h.organization.projectId,
        name: "X",
        plural_name: "Xs",
        slug: "x",
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_permitted"));
    await expect(
      h.run("create-attribute", "admin", {
        object_id: objectId,
        name: "Bad",
        slug: "Bad Slug",
        type: "text",
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("never destroys an earlier value: history keeps both intervals and as_of reads the first", async () => {
    const record = await h.run<{ id: string; values: Record<string, unknown> }>(
      "create-record",
      "requester",
      {
        object_id: objectId,
        values: {
          amount: { amount: "100.00", currency: "USD" },
          tags: ["a", "b"],
          tier: { option_id: "gold" },
        },
      },
    );
    expect(record.values).toEqual({
      amount: { amount: "100.00", currency: "USD" },
      tags: ["a", "b"],
      tier: { option_id: "gold" },
      code: null,
    });
    h.clock.advance(60_000);
    const between = h.clock.now();
    h.clock.advance(60_000);
    const updated = await h.run<{ values: Record<string, unknown> }>("update-record", "requester", {
      record_id: record.id,
      values: { amount: { amount: "250.00", currency: "USD" }, tags: ["c"], tier: null },
    });
    expect(updated.values).toEqual({
      amount: { amount: "250.00", currency: "USD" },
      tags: ["c"],
      tier: null,
      code: null,
    });

    // The same amount sent again is no change and writes no interval.
    for (let i = 0; i < 2; i++) {
      h.clock.advance(60_000);
      await h.run("update-record", "requester", {
        record_id: record.id,
        values: { amount: { amount: "250.00", currency: "USD" } },
      });
    }

    const history = await h.run<{
      items: { attribute: string; value: unknown; active_until: string | null }[];
    }>("get-record-history", "reviewer", { record_id: record.id });
    const amounts = history.items.filter((v) => v.attribute === "amount");
    expect(amounts).toHaveLength(2);
    expect(amounts[0]?.active_until).not.toBeNull();
    expect(amounts[1]?.active_until).toBeNull();
    expect(history.items.filter((v) => v.attribute === "tags")).toHaveLength(3);

    const asOf = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "reviewer",
      {
        ids: [record.id],
        as_of: between.toISOString(),
      },
    );
    expect(asOf.items[0]?.values.amount).toEqual({ amount: "100.00", currency: "USD" });
    expect(asOf.items[0]?.values.tags).toEqual(["a", "b"]);
    const listed = await h.run<{ items: { id: string; values: Record<string, unknown> }[] }>(
      "list-records",
      "reviewer",
      {
        object_id: objectId,
        as_of: between.toISOString(),
      },
    );
    expect(listed.items.find((r) => r.id === record.id)?.values.tier).toEqual({
      option_id: "gold",
    });
    const now = await h.run<{ items: { id: string; values: Record<string, unknown> }[] }>(
      "list-records",
      "reviewer",
      { object_id: objectId },
    );
    expect(now.items.find((r) => r.id === record.id)?.values.amount).toEqual({
      amount: "250.00",
      currency: "USD",
    });
  });

  it("refuses values of the wrong type, a missing required value, and a duplicate unique value", async () => {
    await expect(
      h.run("create-record", "requester", { object_id: objectId, values: { amount: 5 } }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid") && /Amount needs/.test(e.message));
    await expect(
      h.run("create-record", "requester", { object_id: objectId, values: {} }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid") && /required/.test(e.message));
    // Every problem at once, each at its value: those refused, then those missing.
    await expect(
      h.run("create-record", "requester", {
        object_id: objectId,
        values: { tier: { option_id: "bronze" }, tags: "one" },
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        e.message === "3 fields need changes." &&
        JSON.stringify(e.details.issues) ===
          JSON.stringify([
            { path: ["values", "tier"], message: "Tier must be one of its options." },
            { path: ["values", "tags"], message: "Tags takes a list of values." },
            { path: ["values", "amount"], message: "Amount is required." },
          ]),
    );
    await expect(
      h.run("create-record", "requester", {
        object_id: objectId,
        values: { amount: { amount: "1", currency: "USD" }, tier: { option_id: "bronze" } },
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await h.run("create-record", "requester", {
      object_id: objectId,
      values: { amount: { amount: "1", currency: "USD" }, code: "V-1" },
    });
    await expect(
      h.run("create-record", "requester", {
        object_id: objectId,
        values: { amount: { amount: "1", currency: "USD" }, code: "V-1" },
      }),
    ).rejects.toThrow();
    const archived = await h.run<{ archived_at: string | null }>("archive-attribute", "admin", {
      attribute_id: amountId,
    });
    expect(archived.archived_at).not.toBeNull();
    await expect(
      h.run("create-record", "requester", {
        object_id: objectId,
        values: { amount: { amount: "1", currency: "USD" } },
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid") && /archived/.test(e.message));
  });

  it("replays a stored response for a repeated idempotency key and refuses a different body", async () => {
    const key = `k-${Date.now()}`;
    const first = await h.runFull(
      "create-record",
      "requester",
      { object_id: objectId, values: { code: "V-9" } },
      { idempotencyKey: key },
    );
    expect(first.status).toBe(201);
    expect(first.replayed).toBe(false);
    const again = await h.runFull(
      "create-record",
      "requester",
      { object_id: objectId, values: { code: "V-9" } },
      { idempotencyKey: key },
    );
    expect(again.replayed).toBe(true);
    expect(again.body).toEqual(first.body);
    await expect(
      h.runFull(
        "create-record",
        "requester",
        { object_id: objectId, values: { code: "V-10" } },
        { idempotencyKey: key },
      ),
    ).rejects.toSatisfy((e) => isServiceError(e, "idempotency_mismatch"));
    // A refusal is stored too: the same key and body answer the same refusal.
    const badKey = `k-bad-${Date.now()}`;
    await expect(
      h.runFull(
        "create-record",
        "requester",
        { object_id: objectId, values: { tier: "gold" } },
        { idempotencyKey: badKey },
      ),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await expect(
      h.runFull(
        "create-record",
        "requester",
        { object_id: objectId, values: { tier: "gold" } },
        { idempotencyKey: badKey },
      ),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    // Another actor's key is another key.
    const other = await h.runFull(
      "create-record",
      "reviewer",
      { object_id: objectId, values: { code: "V-11" } },
      { idempotencyKey: key },
    );
    expect(other.replayed).toBe(false);
  });

  it("never stores blank text or an empty list as a required value", async () => {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Site",
      plural_name: "Sites",
      slug: "site",
    });
    for (const [name, type, multi] of [
      ["Name", "text", false],
      ["Areas", "text", true],
    ] as const) {
      await h.run("create-attribute", "admin", {
        object_id: object.id,
        name,
        slug: name.toLowerCase(),
        type,
        is_required: true,
        is_multi_value: multi,
      });
    }
    await expect(
      h.run("create-record", "requester", {
        object_id: object.id,
        values: { name: "  ", areas: [] },
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        JSON.stringify(e.details.issues) ===
          JSON.stringify([
            { path: ["values", "name"], message: "Name is required." },
            { path: ["values", "areas"], message: "Areas is required." },
          ]),
    );
    const record = await h.run<{ id: string }>("create-record", "requester", {
      object_id: object.id,
      values: { name: "North", areas: ["a"] },
    });
    await expect(
      h.run("update-record", "requester", { record_id: record.id, values: { name: "" } }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid") && e.message === "Name is required.");
  });

  /** The error an operation answers with, or throws when it succeeds. */
  async function failure(run: Promise<unknown>): Promise<ServiceError> {
    try {
      await run;
    } catch (error) {
      if (isServiceError(error)) return error;
      throw error;
    }
    throw new Error("expected the operation to fail");
  }
  const issues = async (run: Promise<unknown>) =>
    ((await failure(run)).details.issues as { path: string[]; message: string }[]).map(
      (i) => `${i.path.join(".")}: ${i.message}`,
    );

  it("answers a taken slug with 409 at the slug, and a missing name at the name", async () => {
    const taken = await failure(
      h.run("create-object", "admin", {
        project_id: h.organization.projectId,
        name: "Vendor again",
        plural_name: "Vendors",
        slug: "vendor",
      }),
    );
    expect(taken.code).toBe("conflict");
    expect(taken.details.issues).toEqual([
      { path: ["slug"], message: "Another object in this project has the slug vendor." },
    ]);
    expect(
      await issues(
        h.run("create-attribute", "admin", {
          object_id: objectId,
          name: "Amount",
          slug: "amount",
          type: "text",
        }),
      ),
    ).toEqual(["slug: Another attribute of this object or its processes has the slug amount."]);
    expect(
      await issues(
        h.run("create-object", "admin", { name: "Party", plural_name: "Parties", slug: "party" }),
      ),
    ).toEqual(["slug: Another object in the organization has the slug party."]);
    expect(
      await issues(h.run("create-object", "admin", { name: " ", plural_name: "", slug: "blank" })),
    ).toEqual(["name: Enter a name.", "plural_name: Enter a plural name."]);
  });

  it("checks an attribute's configuration and default by its type, and never removes an option", async () => {
    const add = (fields: Record<string, unknown>) =>
      issues(
        h.run("create-attribute", "admin", {
          object_id: objectId,
          name: "Field",
          slug: "field",
          ...fields,
        }),
      );
    expect(await add({ type: "select" })).toEqual(["config.options: Add an option."]);
    expect(await add({ type: "currency", config: { currency: "usd" } })).toEqual([
      "config.currency: A currency is three capital letters, such as USD.",
    ]);
    expect(await add({ type: "rating", config: { max: 11 } })).toEqual([
      "config.max: The maximum is a whole number from 1 to 10.",
    ]);
    const elsewhere = await h.run<{ id: string }>("create-project", "admin", { name: "Elsewhere" });
    const theirs = await h.run<{ id: string }>("create-object", "admin", {
      project_id: elsewhere.id,
      name: "Site",
      plural_name: "Sites",
      slug: "site",
    });
    for (const config of [{}, { object_id: h.organization.projectId }, { object_id: theirs.id }])
      expect(await add({ type: "record_reference", config })).toEqual([
        "config.object_id: Choose an object.",
      ]);
    expect(await add({ type: "number", default_value: "ten" })).toEqual([
      "default_value: Field must be a number.",
    ]);
    expect(await add({ type: "text", is_unique: true, default_value: "X" })).toEqual([
      "default_value: A unique attribute takes no default.",
    ]);
    expect(await add({ type: "actor_reference", default_value: { actor_id: "nobody" } })).toEqual([
      "default_value: A record, person, or address attribute takes no default.",
    ]);
    expect(await add({ type: "checkbox", is_multi_value: true })).toEqual([
      "is_multi_value: Choice and Yes or no hold one value; Choices hold several.",
    ]);
    const choices = await h.run<{ is_multi_value: boolean }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Areas",
      slug: "areas",
      type: "multi_select",
      config: { options: [{ id: "north", label: "North" }] },
    });
    expect(choices.is_multi_value).toBe(true);

    const fixed = async (type: string, config: Record<string, unknown>, change: object) => {
      const made = await h.run<{ id: string }>("create-attribute", "admin", {
        object_id: objectId,
        name: `Fixed ${type}`,
        slug: `fixed_${type}`,
        type,
        config,
      });
      return issues(h.run("update-attribute", "admin", { attribute_id: made.id, ...change }));
    };
    expect(await fixed("currency", { currency: "USD" }, { config: { currency: "usd" } })).toEqual([
      "config.currency: A currency is three capital letters, such as USD.",
      "config.currency: Set when the attribute is made.",
    ]);
    expect(
      (await failure(h.run("update-attribute", "admin", { attribute_id: amountId, name: "Sum" })))
        .message,
    ).toBe("An archived attribute cannot be changed.");
    expect(await fixed("rating", { max: 10 }, { config: { max: 3 } })).toEqual([
      "config.max: The maximum cannot go down.",
    ]);
    expect(
      await fixed(
        "record_reference",
        { object_id: h.organization.partyObjectId },
        { config: { object_id: objectId } },
      ),
    ).toEqual(["config.object_id: Set when the attribute is made."]);
    const code = (
      await h.run<{ items: { id: string; slug: string }[] }>(
        "list-attribute-definitions",
        "admin",
        { object_id: objectId },
      )
    ).items.find((a) => a.slug === "code");
    expect(
      await issues(
        h.run("update-attribute", "admin", { attribute_id: code?.id, default_value: "X" }),
      ),
    ).toEqual(["default_value: A unique attribute takes no default."]);
    const partyName = (
      await h.run<{ items: { id: string; slug: string }[] }>(
        "list-attribute-definitions",
        "admin",
        { object_id: h.organization.partyObjectId },
      )
    ).items.find((a) => a.slug === "name");
    expect(
      (
        await failure(
          h.run("update-attribute", "admin", { attribute_id: partyName?.id, name: "X" }),
        )
      ).message,
    ).toBe("A built-in attribute cannot be changed.");

    const tier = (
      await h.run<{ items: { id: string; slug: string }[] }>(
        "list-attribute-definitions",
        "admin",
        { object_id: objectId },
      )
    ).items.find((a) => a.slug === "tier");
    expect(
      await issues(
        h.run("update-attribute", "admin", {
          attribute_id: tier?.id,
          config: { options: [{ id: "gold", label: "Gold" }] },
        }),
      ),
    ).toEqual(["config.options: An option cannot be removed. Rename it instead."]);
    const renamed = await h.run<{ config: unknown; default_value: unknown }>(
      "update-attribute",
      "admin",
      {
        attribute_id: tier?.id,
        config: {
          options: [
            { id: "gold", label: "Gold tier" },
            { id: "silver", label: "Silver" },
            { id: "bronze", label: "Bronze" },
          ],
        },
        default_value: { option_id: "bronze" },
      },
    );
    expect(renamed.default_value).toEqual({ option_id: "bronze" });
    const record = await h.run<{ values: Record<string, unknown> }>("create-record", "requester", {
      object_id: objectId,
      values: { code: "V-default" },
    });
    expect(record.values.tier).toEqual({ option_id: "bronze" });
    await h.run("update-attribute", "admin", { attribute_id: tier?.id, default_value: null });
  });

  it("refuses to archive an attribute a current process or intake form uses, and names where", async () => {
    const purchase = await h.installPurchaseRequest();
    const attributes = (
      await h.run<{ items: { id: string; slug: string }[] }>(
        "list-attribute-definitions",
        "admin",
        { object_id: purchase.objectId },
      )
    ).items;
    const id = (slug: string) => attributes.find((a) => a.slug === slug)?.id;
    const inUse = await failure(
      h.run("archive-attribute", "admin", { attribute_id: id("amount") }),
    );
    expect(inUse.details.refusal).toEqual({
      code: "attribute-in-use",
      message:
        "Purchase request uses Amount in Legal review. The form Purchase request sets Amount. Remove it there to archive Amount.",
    });
    expect(
      (await failure(h.run("archive-attribute", "admin", { attribute_id: id("vendor") }))).message,
    ).toBe("The form Purchase request sets Vendor. Remove it there to archive Vendor.");
    const add = (fields: Record<string, unknown>) =>
      h.run<{ id: string }>("create-attribute", "admin", { type: "checkbox", ...fields });
    const rush = await add({ process_id: purchase.processId, name: "Rush", slug: "rush" });
    expect(
      await issues(add({ process_id: purchase.processId, name: "Amount", slug: "amount" })),
    ).toEqual(["slug: Another attribute of this process or its object has the slug amount."]);
    expect(
      await issues(add({ process_id: purchase.processId, name: "Rush", slug: "rush" })),
    ).toEqual(["slug: Another attribute of this process or its object has the slug rush."]);
    expect(await issues(add({ object_id: purchase.objectId, name: "Rush", slug: "rush" }))).toEqual(
      ["slug: Another attribute of this object or its processes has the slug rush."],
    );
    const { current_version: current } = await h.run<{
      current_version: { definition: { requirements: { id: string; appliesWhen?: unknown }[] } };
    }>("get-process", "admin", { project_id: purchase.projectId, process_id: purchase.processId });
    await h.run("save-process-version", "admin", {
      project_id: purchase.projectId,
      process_id: purchase.processId,
      definition: {
        ...current.definition,
        requirements: current.definition.requirements.map((r) =>
          r.id === "legal"
            ? { ...r, appliesWhen: { all: [{ attribute: "rush", is: [true] }] } }
            : r,
        ),
      },
    });
    expect(
      (await failure(h.run("archive-attribute", "admin", { attribute_id: rush.id }))).message,
    ).toBe("Purchase request uses Rush in Legal review. Remove it there to archive Rush.");
  });

  it("changes no object, attribute, or record in an archived project", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", {
      name: "Shut data",
    });
    const enabled = await h.run<{ object_id: string }>("enable-template", "admin", {
      project_id: project.id,
      template: "purchase-request",
    });
    const attribute = (
      await h.run<{ items: { id: string; slug: string }[] }>(
        "list-attribute-definitions",
        "admin",
        { object_id: enabled.object_id },
      )
    ).items.find((a) => a.slug === "urgent");
    const record = await h.run<{ id: string }>("create-record", "admin", {
      object_id: enabled.object_id,
      values: { amount: { amount: "5", currency: "USD" }, vendor: "V" },
    });
    await h.run("archive-project", "admin", { project_id: project.id });
    const writes: [string, Record<string, unknown>][] = [
      [
        "create-object",
        { project_id: project.id, name: "Site", plural_name: "Sites", slug: "site" },
      ],
      ["update-object", { object_id: enabled.object_id, name: "Renamed" }],
      [
        "create-attribute",
        { object_id: enabled.object_id, name: "Note", slug: "note", type: "text" },
      ],
      ["update-attribute", { attribute_id: attribute?.id, name: "Rush" }],
      ["archive-attribute", { attribute_id: attribute?.id }],
      [
        "create-record",
        {
          object_id: enabled.object_id,
          values: { amount: { amount: "5", currency: "USD" }, vendor: "W" },
        },
      ],
      ["update-record", { record_id: record.id, values: { vendor: "X" } }],
    ];
    for (const [operation, input] of writes) {
      const error = await failure(h.run(operation, "admin", input));
      expect([operation, (error.details.refusal as { message: string }).message]).toEqual([
        operation,
        "Shut data is archived, so its cases can be read but nothing starts or changes in it.",
      ]);
    } // A definition of the organization belongs to no project, so none refuses it.
    const scratch = await h.run<{ id: string }>("create-object", "admin", {
      name: "Scratch",
      plural_name: "Scratches",
      slug: "scratch",
    });
    const note = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: scratch.id,
      name: "Note",
      slug: "note",
      type: "text",
    });
    const renamed = await h.run<{ name: string }>("update-attribute", "admin", {
      attribute_id: note.id,
      name: "Remark",
    });
    expect(renamed.name).toBe("Remark");
  });
});
