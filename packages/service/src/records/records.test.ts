import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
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

  it("replays a stored response for a repeated idempotency key", async () => {
    const key = `k-${Date.now()}`;
    const amount = { amount: "1", currency: "USD" };
    const first = await h.runFull(
      "create-record",
      "requester",
      { object_id: objectId, values: { amount, code: "V-9" } },
      { idempotencyKey: key },
    );
    expect(first.status).toBe(201);
    expect(first.replayed).toBe(false);
    const again = await h.runFull(
      "create-record",
      "requester",
      { object_id: objectId, values: { amount, code: "V-9" } },
      { idempotencyKey: key },
    );
    expect(again.replayed).toBe(true);
    expect(again.body).toEqual(first.body);
    // Another actor's key is another key.
    const other = await h.runFull(
      "create-record",
      "reviewer",
      { object_id: objectId, values: { amount, code: "V-11" } },
      { idempotencyKey: key },
    );
    expect(other.replayed).toBe(false);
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
    ).rejects.toSatisfy((e) => isServiceError(e, "conflict"));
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

  it("keeps one slug space for an object and the processes on it, whichever comes first", async () => {
    const installed = await h.installPurchaseRequest();
    await h.run("create-attribute", "admin", {
      process_id: installed.processId,
      name: "Cost centre",
      slug: "cost_centre",
      type: "text",
    });
    await expect(
      h.run("create-attribute", "admin", {
        object_id: installed.objectId,
        name: "Cost centre",
        slug: "cost_centre",
        type: "text",
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        e.message === "A process on this object already has an attribute named cost_centre.",
    );
  });

  it("writes no new value when the same value comes back with its keys in another order", async () => {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Contact",
      plural_name: "Contacts",
      slug: "contact",
    });
    await h.run("create-attribute", "admin", {
      object_id: object.id,
      name: "Phone",
      slug: "phone",
      type: "phone",
    });
    const record = await h.run<{ id: string }>("create-record", "requester", {
      object_id: object.id,
      values: { phone: { raw: "555 0100", e164: "+15550100" } },
    });
    // jsonb stores the shorter key first, so this order differs from the stored one.
    await h.run("update-record", "requester", {
      record_id: record.id,
      values: { phone: { e164: "+15550100", raw: "555 0100" } },
    });
    const history = await h.run<{ items: unknown[] }>("get-record-history", "reviewer", {
      record_id: record.id,
    });
    expect(history.items).toHaveLength(1);
  });
});
