import { uuidv7 } from "@ofrecord/db/ids";
import { refusals } from "@ofrecord/engine";
import { attributeProblem, type CheckedAttribute } from "@ofrecord/schemas/value-checks";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError, type ServiceError } from "../errors.ts";
import { register } from "../oauth/clients.ts";
import { ensureRole } from "../organization/writes.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  isNotPermitted,
  type Person,
  untilWaiting,
} from "../testing/harness.ts";

/** Each issue of a refused request, as its path and its message. */
const issues = async (run: Promise<unknown>) =>
  ((await failure(run)).details.issues as { path: string[]; message: string }[]).map(
    (i) => `${i.path.join(".")}: ${i.message}`,
  );

/** The issue the shared value checks give one record value, for a hand-written attribute. */
const valueIssue = (
  slug: string,
  value: unknown,
  attribute?: Partial<CheckedAttribute> & Pick<CheckedAttribute, "name" | "type">,
) =>
  `values.${slug}: ${attributeProblem(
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
  )}`;

describe.skipIf(!hasDatabase())("data operations", () => {
  let h: Harness;
  let objectId: string;
  let amountId: string;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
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
      config: { currency: "USD" },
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
    ).rejects.toSatisfy(isNotPermitted);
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
    // Newest first.
    expect(amounts).toHaveLength(2);
    expect(amounts[0]?.active_until).toBeNull();
    expect(amounts[1]?.active_until).not.toBeNull();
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

  describe("a value set through a connected client", () => {
    // A loopback port does not tell clients apart (RFC 8252), so each test client has its own path.
    const allowed = async (name: string, path: number) => {
      const r = register({
        client_name: name,
        redirect_uris: [`http://127.0.0.1:43999/cb${path}`],
      });
      if (!r.ok) throw new Error("registration refused");
      return h.run<{ id: string; channel: `mcp:${string}` }>("allow-oauth-client", "admin", {
        client_id: r.client.clientId,
      });
    };
    type Named = { channel: string; client_name: string | null; attribute: string };
    const history = async (recordId: string) =>
      (await h.run<{ items: Named[] }>("get-record-history", "reviewer", { record_id: recordId }))
        .items;

    it("get-record-history names the client a value came through", async () => {
      const client = await allowed("Claude Code", 45101);
      const record = await h.run<{ id: string }>(
        "create-record",
        "requester",
        {
          object_id: objectId,
          values: { amount: { amount: "10.00", currency: "USD" } },
        },
        { channel: "web" },
      );
      h.clock.advance(60_000);
      await h.runFull(
        "update-record",
        "requester",
        { record_id: record.id, values: { amount: { amount: "20.00", currency: "USD" } } },
        { channel: client.channel },
      );
      h.clock.advance(60_000);
      await h.runFull(
        "update-record",
        "requester",
        { record_id: record.id, values: { amount: { amount: "30.00", currency: "USD" } } },
        { channel: "mcp:gone" },
      );
      const amounts = (await history(record.id)).filter((v) => v.attribute === "amount");
      expect(amounts.map((v) => [v.channel, v.client_name])).toEqual([
        ["mcp:gone", null],
        [client.channel, "Claude Code"],
        ["web", null],
      ]);
    });

    it("a client revoked after the write is still named", async () => {
      const client = await allowed("Claude Code", 45102);
      const record = await h.run<{ id: string }>(
        "create-record",
        "requester",
        { object_id: objectId, values: { amount: { amount: "10.00", currency: "USD" } } },
        { channel: client.channel },
      );
      await h.run("revoke-oauth-client", "admin", { oauth_client_id: client.id });
      const amounts = (await history(record.id)).filter((v) => v.attribute === "amount");
      expect(amounts.map((v) => v.client_name)).toEqual(["Claude Code"]);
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

  it("puts a record of an organization-level object in no project, and refuses a project named", async () => {
    const input = { object_id: h.organization.partyObjectId, values: { name: "Northwind" } };
    const record = await h.run<{ id: string; project_id: string | null }>(
      "create-record",
      "admin",
      input,
    );
    expect(record.project_id).toBeNull();
    await expect(h.run("create-record", "requester", input)).rejects.toSatisfy(isNotPermitted);
    // The record's project is its object's: a project named is a field the operation does not take.
    await expect(
      h.run("create-record", "admin", { ...input, project_id: h.organization.projectId }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        (e.details.issues as { path: string[]; code: string }[]).some(
          (i) => i.code === "unknown_field" && i.path.join(".") === "project_id",
        ),
    );
  });

  it("refuses values of the wrong type, a missing required value, and a duplicate unique value", async () => {
    const amount = {
      name: "Amount",
      type: "currency",
      config: { currency: "USD" },
      is_required: true,
    };
    expect(
      await issues(
        h.run("create-record", "requester", { object_id: objectId, values: { amount: 5 } }),
      ),
    ).toEqual([valueIssue("amount", 5, amount)]);
    expect(
      await issues(h.run("create-record", "requester", { object_id: objectId, values: {} })),
    ).toEqual([valueIssue("amount", undefined, amount)]);
    // Every problem at once, each at its value: those refused, then those missing.
    const every = h.run("create-record", "requester", {
      object_id: objectId,
      values: { tier: { option_id: "bronze" }, tags: "one" },
    });
    await expect(every).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "3 fields need changes.",
    );
    const tier = {
      name: "Tier",
      type: "select",
      config: {
        options: [
          { id: "gold", label: "Gold" },
          { id: "silver", label: "Silver" },
        ],
      },
    };
    expect(await issues(every)).toEqual([
      valueIssue("tier", { option_id: "bronze" }, tier),
      valueIssue("tags", "one", { name: "Tags", type: "text", is_multi_value: true }),
      valueIssue("amount", undefined, amount),
    ]);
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
    const one = { amount: "1", currency: "USD" };
    expect(
      await issues(
        h.run("create-record", "requester", { object_id: objectId, values: { amount: one } }),
      ),
    ).toEqual([valueIssue("amount", one, { ...amount, archived_at: "2026-01-01T00:00:00Z" })]);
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
    const blank = h.run("create-record", "requester", {
      object_id: object.id,
      values: { name: "  ", areas: [] },
    });
    const required = { name: "Name", type: "text", is_required: true };
    const areas = { name: "Areas", type: "text", is_required: true, is_multi_value: true };
    expect(await issues(blank)).toEqual([
      valueIssue("name", "  ", required),
      valueIssue("areas", [], areas),
    ]);
    const record = await h.run<{ id: string }>("create-record", "requester", {
      object_id: object.id,
      values: { name: "North", areas: ["a"] },
    });
    for (const value of [null, ""])
      expect(
        await issues(
          h.run("update-record", "requester", { record_id: record.id, values: { name: value } }),
        ),
      ).toEqual([valueIssue("name", value, required)]);
    // A required value left out of a change is no problem.
    await h.run("update-record", "requester", { record_id: record.id, values: { areas: ["b"] } });
    await h.run("create-attribute", "admin", {
      object_id: object.id,
      name: "Old",
      slug: "old",
      type: "text",
    });
    const old = (
      await h.run<{ items: { id: string; slug: string }[] }>(
        "list-attribute-definitions",
        "admin",
        { object_id: object.id },
      )
    ).items.find((a) => a.slug === "old");
    await h.run("archive-attribute", "admin", { attribute_id: old?.id });
    expect(
      await issues(
        h.run("update-record", "requester", {
          record_id: record.id,
          values: { nothing: "x", old: "y" },
        }),
      ),
    ).toEqual([
      valueIssue("nothing", "x"),
      valueIssue("old", "y", { name: "Old", type: "text", archived_at: "2026-01-01T00:00:00Z" }),
    ]);
  });

  it("answers a unique value another record holds with 409 at the value, one of two at once", async () => {
    const taken = await failure(
      h.run("create-record", "requester", {
        object_id: objectId,
        values: { code: "V-1" },
      }),
    );
    expect([taken.code, taken.details.issues]).toEqual([
      "conflict",
      [{ path: ["values", "code"], message: "Another record has this Vendor code." }],
    ]);
    const make = () =>
      h.run("create-record", "requester", {
        object_id: objectId,
        values: { code: "V-race" },
      });
    const settled = await Promise.allSettled([make(), make()]);
    const refused = settled.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
    expect(settled.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(refused.map((e: ServiceError) => [e.code, e.details.issues])).toEqual([
      ["conflict", [{ path: ["values", "code"], message: "Another record has this Vendor code." }]],
    ]);
  });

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
    ).toEqual([expect.stringMatching(/^name: /), expect.stringMatching(/^plural_name: /)]);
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
    // The rules of a definition are values.ts's `definitionIssues`, pinned in values.test.ts; the
    // operation answers each at its path.
    expect((await add({ type: "select" })).map((i) => i.split(":")[0])).toEqual(["config.options"]);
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
    // A code that is no currency is the contract's refusal (schemas D-2); another code, the service's.
    expect(await fixed("currency", { currency: "USD" }, { config: { currency: "EUR" } })).toEqual([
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

  it("refuses to archive an attribute both a current process and its intake form use, naming both, and keeps slugs apart", async () => {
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
    expect(inUse.details.refusal).toEqual(
      refusals.attributeInUse(
        "Amount",
        [{ process: "Purchase request", parts: ["Legal review"] }],
        ["Purchase request"],
      ),
    );
    const add = (fields: Record<string, unknown>) =>
      h.run<{ id: string }>("create-attribute", "admin", { type: "checkbox", ...fields });
    await add({ process_id: purchase.processId, name: "Rush", slug: "rush" });
    expect(
      await issues(add({ process_id: purchase.processId, name: "Amount", slug: "amount" })),
    ).toEqual(["slug: Another attribute of this process or its object has the slug amount."]);
    expect(
      await issues(add({ process_id: purchase.processId, name: "Rush", slug: "rush" })),
    ).toEqual(["slug: Another attribute of this process or its object has the slug rush."]);
    expect(await issues(add({ object_id: purchase.objectId, name: "Rush", slug: "rush" }))).toEqual(
      ["slug: Another attribute of this object or its processes has the slug rush."],
    );
  });

  it("reads every value as text: a record's title and facts, and each interval of its history", async () => {
    const depot = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Depot",
      plural_name: "Depots",
      slug: "depot",
    });
    const add = (name: string, type: string, fields: Record<string, unknown> = {}) =>
      h.run("create-attribute", "admin", {
        object_id: depot.id,
        name,
        slug: name.toLowerCase(),
        type,
        ...fields,
      });
    await add("Name", "text", { is_required: true });
    await add("Budget", "currency", { config: { currency: "USD" } });
    await add("Tier", "select", { config: { options: [{ id: "gold", label: "Gold" }] } });
    await add("Contact", "actor_reference");
    await add("Parent", "record_reference", { config: { object_id: depot.id } });
    await add("Code", "text", { is_unique: true });
    await add("Site", "location");
    const north = await h.run<{
      id: string;
      title: string | null;
      title_slug: string | null;
      created_at: string;
    }>("create-record", "requester", {
      object_id: depot.id,
      values: {
        name: "North  depot",
        budget: { amount: "1250", currency: "USD" },
        tier: { option_id: "gold" },
        contact: { actor_id: h.people.reviewer.id },
        code: "N-1",
        site: { line1: "1 Dock Road", city: "Leeds", country: "GB" },
      },
    });
    expect(north.title).toBe("North depot");
    expect(north.title_slug).toBe("name");
    const south = await h.run<{ id: string }>("create-record", "requester", {
      object_id: depot.id,
      values: { name: "South depot", parent: { record_id: north.id } },
    });
    type Read = { id: string; title: string | null; facts: { slug: string; text: string }[] };
    const listed = await h.run<{ items: Read[] }>("list-records", "reviewer", {
      object_id: depot.id,
    });
    const factsOf = (r?: Read) => r?.facts.map((f) => `${f.slug}: ${f.text}`);
    expect(factsOf(listed.items.find((r) => r.id === north.id))).toEqual([
      "name: North  depot",
      "budget: 1,250.00 USD",
      "tier: Gold",
      "contact: Rowan Reviewer",
      "code: N-1",
      "site: 1 Dock Road, Leeds, GB",
    ]);
    expect(factsOf(listed.items.find((r) => r.id === south.id))).toEqual([
      "name: South depot",
      "parent: North depot",
    ]);
    // A record the reader cannot see is named by no title of its own.
    const hidden = await h.run<{ id: string }>("create-record", "admin", {
      object_id: depot.id,
      values: { name: "Hidden depot" },
    });
    const child = await h.run<{ id: string }>("create-record", "requester", {
      object_id: depot.id,
      values: { name: "Child depot" },
    });
    await h.run("update-record", "admin", {
      record_id: child.id,
      values: { parent: { record_id: hidden.id } },
    });
    const mine = await h.run<{ items: Read[] }>("list-records", "requester", {
      object_id: depot.id,
    });
    expect(mine.items.map((r) => r.id)).not.toContain(hidden.id);
    expect(factsOf(mine.items.find((r) => r.id === child.id))).toEqual([
      "name: Child depot",
      "parent: Another record",
    ]);

    h.clock.advance(60_000);
    const between = h.clock.now().toISOString();
    h.clock.advance(60_000);
    await h.run("update-record", "requester", {
      record_id: north.id,
      values: { budget: { amount: "1300", currency: "USD" } },
    });
    type Value = {
      attribute: string;
      attribute_name: string;
      text: string;
      active_until: string | null;
      case_number: number | null;
    };
    const budgets = async (asOf?: string) =>
      (
        await h.run<{ items: Value[] }>("get-record-history", "reviewer", {
          record_id: north.id,
          ...(asOf ? { as_of: asOf } : {}),
        })
      ).items
        .filter((v) => v.attribute === "budget")
        .map((v) => [v.attribute_name, v.text, v.active_until === null, v.case_number]);
    expect(await budgets()).toEqual([
      ["Budget", "1,300.00 USD", true, null],
      ["Budget", "1,250.00 USD", false, null],
    ]);
    expect(await budgets(between)).toEqual([["Budget", "1,250.00 USD", true, null]]);
    // At the instant the second value began it is held; a millisecond before, the first; before
    // the record was made, there is no record.
    const changed = (
      await h.run<{ items: (Value & { active_from: string })[] }>(
        "get-record-history",
        "reviewer",
        {
          record_id: north.id,
        },
      )
    ).items.find((v) => v.attribute === "budget")?.active_from as string;
    const budgetAt = async (at: number) =>
      (
        await h.run<{ items: Read[] }>("get-records-by-ids", "reviewer", {
          ids: [north.id],
          as_of: new Date(at).toISOString(),
        })
      ).items.map((r) => r.facts.find((f) => f.slug === "budget")?.text);
    expect(await budgetAt(Date.parse(changed))).toEqual(["1,300.00 USD"]);
    expect(await budgetAt(Date.parse(changed) - 1)).toEqual(["1,250.00 USD"]);
    const made = Date.parse(north.created_at);
    expect(await budgetAt(made - 1)).toEqual([]);
    const before = await h.run<{ items: Read[] }>("list-records", "reviewer", {
      object_id: depot.id,
      as_of: new Date(made - 1).toISOString(),
    });
    expect(before.items).toEqual([]);

    // Every problem with a change at once, each at its value, and nothing written.
    expect(
      await issues(
        h.run("update-record", "requester", {
          record_id: north.id,
          values: { name: " ", budget: 5, tier: { option_id: "tin" } },
        }),
      ),
    ).toEqual([
      valueIssue("name", " ", { name: "Name", type: "text", is_required: true }),
      valueIssue("budget", 5, { name: "Budget", type: "currency", config: { currency: "USD" } }),
      valueIssue(
        "tier",
        { option_id: "tin" },
        { name: "Tier", type: "select", config: { options: [{ id: "gold", label: "Gold" }] } },
      ),
    ]);
    const clash = await failure(
      h.run("update-record", "requester", { record_id: south.id, values: { code: "N-1" } }),
    );
    expect([clash.code, clash.details.issues]).toEqual([
      "conflict",
      [{ path: ["values", "code"], message: "Another record has this Code." }],
    ]);
    expect(await budgets()).toHaveLength(2);
    // The same address in another order of its parts is no change and writes no interval.
    await h.run("update-record", "requester", {
      record_id: north.id,
      values: { site: { country: "GB", city: "Leeds", line1: "1 Dock Road" } },
    });
    const history = await h.run<{ items: Value[] }>("get-record-history", "reviewer", {
      record_id: north.id,
    });
    expect(history.items.filter((v) => v.attribute === "site")).toHaveLength(1);
  });

  it("shows a value at its attribute's decimal places in reads and history, and keeps the value exact", async () => {
    const gauge = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Gauge",
      plural_name: "Gauges",
      slug: "gauge",
    });
    const reading = await h.run<{ id: string; config: Record<string, unknown> }>(
      "create-attribute",
      "admin",
      {
        object_id: gauge.id,
        name: "Reading",
        slug: "reading",
        type: "number",
        config: { decimal_places: 2 },
      },
    );
    expect(reading.config).toEqual({ decimal_places: 2 });
    await h.run("create-attribute", "admin", {
      object_id: gauge.id,
      name: "Cost",
      slug: "cost",
      type: "currency",
      config: { currency: "USD", decimal_places: 0 },
    });
    const made = await h.run<{ id: string }>("create-record", "requester", {
      object_id: gauge.id,
      values: { reading: 1250.555, cost: { amount: "1250.50", currency: "USD" } },
    });
    type Read = { values: Record<string, unknown>; facts: { slug: string; text: string }[] };
    const read = async () =>
      (await h.run<{ items: Read[] }>("get-records-by-ids", "reviewer", { ids: [made.id] }))
        .items[0];
    const first = await read();
    expect(first?.values).toEqual({
      reading: 1250.555,
      cost: { amount: "1250.50", currency: "USD" },
    });
    expect(first?.facts.map((f) => `${f.slug}: ${f.text}`)).toEqual([
      "reading: 1,250.56",
      "cost: 1,251 USD",
    ]);
    await h.run("update-attribute", "admin", {
      attribute_id: reading.id,
      config: { decimal_places: 0 },
    });
    expect((await read())?.facts.find((f) => f.slug === "reading")?.text).toBe("1,251");
    const history = await h.run<{ items: { attribute: string; text: string }[] }>(
      "get-record-history",
      "reviewer",
      { record_id: made.id },
    );
    expect(history.items.map((v) => `${v.attribute}: ${v.text}`).sort()).toEqual([
      "cost: 1,251 USD",
      "reading: 1,251",
    ]);
    // Clearing the setting is sending the settings without it.
    await h.run("update-attribute", "admin", { attribute_id: reading.id, config: {} });
    expect((await read())?.facts.find((f) => f.slug === "reading")?.text).toBe("1,250.555");
  });

  it("reads no record by id in a project where the caller holds no project.read", async () => {
    const ledger = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Ledger",
      plural_name: "Ledgers",
      slug: "ledger",
    });
    const record = await h.run<{ id: string }>("create-record", "requester", {
      object_id: ledger.id,
      values: {},
    });
    // The approver reads every case of the project, which lets row security show the record, and
    // holds nothing else there.
    const scope = { organizationId: h.organization.organizationId, actorId: h.people.admin.id };
    const roleId = await h.sql("admin", (tx) =>
      ensureRole(tx, scope, "Case reader", ["project.cases.read_all"]),
    );
    await h.revokeGrants("approver");
    await h.run("grant-role", "admin", {
      member_id: h.people.approver.memberId,
      role_id: roleId,
      project_id: h.organization.projectId,
    });
    const read = (person: "approver" | "requester") =>
      h.run<{ items: { id: string }[] }>("get-records-by-ids", person, { ids: [record.id] });
    expect((await read("requester")).items.map((r) => r.id)).toEqual([record.id]);
    expect(await read("approver")).toEqual({ items: [], links: [] });
  });

  it("answers an empty page for a filter naming an object the caller cannot see or that does not exist", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Hidden data" });
    const enabled = await h.enable("purchase-request", project.id);
    const list = (person: "admin" | "requester", objectId: string) =>
      h.run<{ items: unknown[]; next_cursor: string | null }>(
        "list-attribute-definitions",
        person,
        { object_id: objectId },
      );
    expect((await list("admin", enabled.object_id)).items.length).toBeGreaterThan(0);
    expect(await list("requester", enabled.object_id)).toEqual({ items: [], next_cursor: null });
    expect(await list("admin", uuidv7())).toEqual({ items: [], next_cursor: null });
  });

  it("changes no object, attribute, or record in an archived project", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Shut data" });
    const enabled = await h.enable("purchase-request", project.id);
    const attribute = (
      await h.run<{ items: { id: string; slug: string }[] }>(
        "list-attribute-definitions",
        "admin",
        { object_id: enabled.object_id },
      )
    ).items.find((a) => a.slug === "urgent");
    const record = await h.run<{ id: string }>("create-record", "admin", {
      object_id: enabled.object_id,
      values: { amount: { amount: "5", currency: "USD" }, item: "V", vendor: "V" },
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
          values: { amount: { amount: "5", currency: "USD" }, item: "W", vendor: "W" },
        },
      ],
      ["update-record", { record_id: record.id, values: { vendor: "X" } }],
    ];
    for (const [operation, input] of writes) {
      const error = await failure(h.run(operation, "admin", input));
      expect([operation, (error.details.refusal as { message: string }).message]).toEqual([
        operation,
        refusals.projectArchived("Shut data").message,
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

  it("titles open cases again once the attribute that titled them is archived", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Retitled" });
    const enabled = await h.enable("purchase-request", project.id);
    const started = await h.run<{ case: { id: string; number: number } }>("start-case", "admin", {
      project_id: project.id,
      process_id: enabled.process.id,
      intake_values: {
        amount: { amount: "5", currency: "USD" },
        item: "Desks",
        vendor: "Contoso",
        reason: "R",
      },
    });
    const listed = async () =>
      (
        await h.run<{ items: { id: string; title: string }[] }>("list-cases", "admin", {
          project_id: project.id,
        })
      ).items.find((c) => c.id === started.case.id)?.title;
    // Item names each purchase request (OWN-4).
    expect(await listed()).toBe("Desks");
    // The intake form stops setting Item, so nothing uses it and it can be archived.
    type Field = { slug: string; attribute?: string };
    const { current_version: form } = await h.run<{
      current_version: { id: string; schema: { schemaVersion: 1; fields: Field[] } };
    }>("get-form", "admin", { form_id: enabled.form_id });
    await h.run("save-form-version", "admin", {
      form_id: enabled.form_id,
      base_version_id: form.id,
      schema: {
        ...form.schema,
        fields: form.schema.fields.map(({ attribute, ...f }) =>
          attribute === "item" || attribute === undefined ? f : { ...f, attribute },
        ),
      },
    });
    const item = (
      await h.run<{ items: { id: string; slug: string }[] }>(
        "list-attribute-definitions",
        "admin",
        {
          object_id: enabled.object_id,
        },
      )
    ).items.find((a) => a.slug === "item");
    await h.run("archive-attribute", "admin", { attribute_id: item?.id });
    await h.drain();
    // The object's naming returns to the rule: its first text attribute that holds a value.
    expect(await listed()).toBe("Contoso");
  });

  it("titles again the open cases of every project with a process on an organization's object whose title attribute is archived", async () => {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      name: "Shared site",
      plural_name: "Shared sites",
      slug: "shared-site",
    });
    const name = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: object.id,
      name: "Site name",
      slug: "site_name",
      type: "text",
    });
    const site = await h.run<{ id: string }>("create-record", "admin", {
      object_id: object.id,
      values: { site_name: "Harbour depot" },
    });
    const started: { projectId: string; id: string; number: number }[] = [];
    for (const n of ["North", "South"]) {
      const project = await h.run<{ id: string }>("create-project", "admin", {
        name: `${n} sites`,
      });
      const process = await h.run<{ id: string }>("create-process", "admin", {
        project_id: project.id,
        object_id: object.id,
        name: "Site visit",
        slug: "site-visit",
      });
      // An intake form that sets no attribute of the site, so nothing else uses Site name.
      await h.run("create-form", "admin", {
        project_id: project.id,
        name: "Site visit",
        slug: "site-visit",
        schema: { schemaVersion: 1, fields: [{ slug: "note", label: "Note", type: "text" }] },
      });
      await h.run("save-process-version", "admin", {
        project_id: project.id,
        process_id: process.id,
        definition: {
          schemaVersion: 2,
          name: "Site visit",
          intake: "site-visit",
          requirements: [
            {
              id: "visit",
              name: "Visit",
              kind: "review",
              satisfiedBy: { any: true },
              assignment: { role: "Contributor" },
            },
          ],
          milestones: [{ id: "visited", name: "Visited", requires: ["visit"], final: "approved" }],
        },
      });
      const { case: c } = await h.run<{ case: { id: string; number: number } }>(
        "start-case",
        "admin",
        {
          project_id: project.id,
          process_id: process.id,
          record_id: site.id,
          intake_values: { note: "Yearly visit." },
        },
      );
      started.push({ projectId: project.id, ...c });
    }
    const titles = async () => {
      const found: string[] = [];
      for (const c of started) {
        const listed = await h.run<{ items: { id: string; title: string }[] }>(
          "list-cases",
          "admin",
          { project_id: c.projectId },
        );
        found.push(listed.items.find((l) => l.id === c.id)?.title ?? "");
      }
      return found;
    };
    expect(await titles()).toEqual(["Harbour depot", "Harbour depot"]);
    await h.run("archive-attribute", "admin", { attribute_id: name.id });
    await h.drain();
    // With no text attribute left to title the site, each case reads as its number.
    expect(await titles()).toEqual(started.map((c) => `Case ${c.number}`));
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

  /** A new object in the Organization's project with the attributes given, answering their ids by slug. */
  async function objectWith(slug: string, attributes: Record<string, unknown>[]) {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: slug,
      plural_name: `${slug}s`,
      slug,
    });
    const ids: Record<string, string> = {};
    for (const a of attributes) {
      const made = await h.run<{ id: string }>("create-attribute", "admin", {
        object_id: object.id,
        ...a,
      });
      ids[a.slug as string] = made.id;
    }
    return { objectId: object.id, ids };
  }

  it("stores no blank text, on create and on change alike, so a blank takes no unique slot", async () => {
    const { objectId: badge, ids } = await objectWith("badge", [
      { name: "Code", slug: "code", type: "text", is_unique: true },
      { name: "Tags", slug: "tags", type: "text", is_multi_value: true },
    ]);
    const first = await h.run<{ id: string; values: Record<string, unknown> }>(
      "create-record",
      "requester",
      { object_id: badge, values: { code: "", tags: ["a", ""] } },
    );
    expect(first.values).toMatchObject({ code: null, tags: ["a"] });
    await h.run("create-record", "requester", { object_id: badge, values: { code: "" } });
    await h.run("update-record", "requester", { record_id: first.id, values: { code: "C1" } });
    const cleared = await h.run<{ values: Record<string, unknown> }>("update-record", "requester", {
      record_id: first.id,
      values: { code: "  " },
    });
    expect(cleared.values.code).toBeNull();
    const current = await h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT 1 FROM attribute_values WHERE record_id = ${first.id} AND attribute_id = ${ids.code} AND active_until IS NULL`,
      ),
    );
    expect(current).toEqual([]);
  });

  it("holds a unique value only as long as its index can, in any script", async () => {
    const { objectId: part } = await objectWith("part", [
      { name: "Code", slug: "code", type: "text", is_unique: true },
    ]);
    const long = { path: ["values", "code"], message: "Code is at most 500 characters." };
    const record = await h.run<{ id: string }>("create-record", "requester", {
      object_id: part,
      values: { code: "x".repeat(500) },
    });
    // Characters of three bytes each, none repeated, so nothing compresses them.
    const wide = Array.from({ length: 500 }, (_, i) => String.fromCharCode(0x4e00 + i)).join("");
    await h.run("update-record", "requester", { record_id: record.id, values: { code: wide } });
    for (const run of [
      () =>
        h.run("create-record", "requester", {
          object_id: part,
          values: { code: "y".repeat(3000) },
        }),
      () =>
        h.run("update-record", "requester", {
          record_id: record.id,
          values: { code: "z".repeat(3000) },
        }),
    ])
      expect((await failure(run())).details.issues).toEqual([long]);
  });

  it("takes a record reference only to a record of its object", async () => {
    const { objectId: thing } = await objectWith("thing", []);
    const { objectId: other } = await objectWith("other", []);
    await h.run("create-attribute", "admin", {
      object_id: thing,
      name: "Buddy",
      slug: "buddy",
      type: "record_reference",
      config: { object_id: thing },
    });
    const make = (object_id: string, values: Record<string, unknown> = {}) =>
      h.run<{ id: string; values: Record<string, unknown> }>("create-record", "requester", {
        object_id,
        values,
      });
    const mine = await make(thing);
    const ofOther = await make(other);
    const elsewhere = await h.run<{ id: string }>("create-project", "admin", { name: "Hidden" });
    const hiddenObject = await h.run<{ id: string }>("create-object", "admin", {
      project_id: elsewhere.id,
      name: "Hidden",
      plural_name: "Hiddens",
      slug: "hidden",
    });
    const hidden = await h.run<{ id: string }>("create-record", "admin", {
      object_id: hiddenObject.id,
      values: {},
    });
    // A record of the same Object the requester cannot see answers as a missing one does.
    const unseen = await h.run<{ id: string }>("create-record", "admin", {
      object_id: thing,
      values: {},
    });
    const refused = [{ path: ["values", "buddy"], message: "Buddy must be a record." }];
    for (const id of ["01a10eef-0000-7000-8000-000000000000", ofOther.id, hidden.id, unseen.id]) {
      const buddy = { record_id: id };
      expect(
        (
          await failure(
            h.run("update-record", "requester", { record_id: mine.id, values: { buddy } }),
          )
        ).details.issues,
      ).toEqual(refused);
      expect((await failure(make(thing, { buddy }))).details.issues).toEqual(refused);
    }
    const linked = await h.run<{ values: Record<string, unknown> }>("update-record", "requester", {
      record_id: mine.id,
      values: { buddy: { record_id: (await make(thing)).id } },
    });
    expect(linked.values.buddy).not.toBeNull();
  });

  it("loses no change when two people change one attribute at once", async () => {
    const { ids } = await objectWith("gadget", [
      {
        name: "Size",
        slug: "size",
        type: "select",
        config: { options: ["a", "b", "c"].map((id) => ({ id, label: id })) },
      },
    ]);
    const attribute_id = ids.size;
    const held = Promise.withResolvers<void>();
    const isLocked = Promise.withResolvers<void>();
    const holding = h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT 1 FROM attributes WHERE id = ${attribute_id} FOR UPDATE`);
      isLocked.resolve();
      await held.promise;
    });
    await isLocked.promise;
    const options = ["a", "b", "c", "x"].map((id) => ({ id, label: id }));
    const changes = Promise.all([
      h.run("update-attribute", "admin", { attribute_id, config: { options } }),
      h.run("update-attribute", "admin", { attribute_id, name: "Renamed" }),
    ]);
    // Both changes wait on the lock before it is let go.
    await untilWaiting(h, sql`wait_event_type = 'Lock'`, 2);
    held.resolve();
    await holding;
    await changes;
    const [stored] = await h.sql("admin", (tx) =>
      rows<{ name: string; config: { options: unknown[] } }>(
        tx,
        sql`SELECT name, config FROM attributes WHERE id = ${attribute_id}`,
      ),
    );
    expect([stored?.name, stored?.config.options]).toEqual(["Renamed", options]);
  });

  it("leaves no object named by an attribute archived as it is chosen (runtime R1-13)", async () => {
    const { objectId, ids } = await objectWith("parcel", [
      { name: "Code", slug: "code", type: "text" },
      { name: "Label", slug: "label", type: "text" },
    ]);
    // The first text attribute names the object, so the choice below closes that naming.
    const release = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const holding = h.sql("admin", async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM object_namings WHERE object_id = ${objectId} AND active_until IS NULL FOR UPDATE`,
      );
      held.resolve();
      await release.promise;
    });
    await held.promise;
    // The choice of Label waits at closing the naming, after it read Label as live.
    const choosing = h.run("update-object", "admin", {
      object_id: objectId,
      title_attribute_id: ids.label,
    });
    const choiceWaits = sql`wait_event_type = 'Lock' AND query LIKE '%object_namings%'`;
    await untilWaiting(h, choiceWaits);
    const archiving = h.run("archive-attribute", "admin", { attribute_id: ids.label });
    // The archive either finishes, or waits behind the choice for the Object.
    await untilWaiting(
      h,
      sql`wait_event_type = 'Lock' AND (query LIKE '%object_namings%' OR query LIKE '%FROM objects%')`,
      2,
      archiving,
    );
    release.resolve();
    await holding;
    await Promise.all([choosing, archiving]);
    const [stored] = await h.sql("admin", (tx) =>
      rows<{ title_attribute_id: string | null; archived: boolean }>(
        tx,
        sql`SELECT (SELECT n.attribute_id FROM object_namings n WHERE n.object_id = ${objectId} AND n.active_until IS NULL) AS title_attribute_id,
                   archived_at IS NOT NULL AS archived
              FROM attributes WHERE id = ${ids.label}`,
      ),
    );
    expect(stored).toEqual({ title_attribute_id: null, archived: true });
  });

  it("two choices of one attribute at once change the naming once (baseline PR 5 review M2)", async () => {
    const { objectId, ids } = await objectWith("probe", [
      { name: "Code", slug: "code", type: "text" },
      { name: "Label", slug: "label", type: "text" },
    ]);
    const release = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const holding = h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT 1 FROM objects WHERE id = ${objectId} FOR UPDATE`);
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const choose = () =>
      h.run("update-object", "admin", { object_id: objectId, title_attribute_id: ids.label });
    const both = Promise.all([choose(), choose()]);
    await untilWaiting(h, sql`wait_event_type = 'Lock' AND query LIKE '%FROM objects%'`, 2);
    release.resolve();
    await holding;
    await both;
    const namings = await h.sql("admin", (tx) =>
      rows<{ attribute_id: string | null; open: boolean }>(
        tx,
        sql`SELECT attribute_id, active_until IS NULL AS open FROM object_namings WHERE object_id = ${objectId} ORDER BY active_from, id`,
      ),
    );
    expect(namings.filter((n) => n.attribute_id === ids.label)).toHaveLength(1);
  });

  it("restores an archived attribute with its values, and the naming its archive gave back (final review S15)", async () => {
    const { objectId, ids } = await objectWith("hamper", [
      { name: "Code", slug: "code", type: "text" },
      { name: "Label", slug: "label", type: "text" },
    ]);
    const record = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { code: "H-1", label: "Blue" },
    });
    await h.run("update-object", "admin", { object_id: objectId, title_attribute_id: ids.label });
    await h.run("archive-attribute", "admin", { attribute_id: ids.label });
    const restored = await h.run<{ archived_at: string | null }>("restore-attribute", "admin", {
      attribute_id: ids.label,
    });
    expect(restored.archived_at).toBeNull();
    const [stored] = await h.sql("admin", (tx) =>
      rows<{ title_attribute_id: string | null }>(
        tx,
        sql`SELECT attribute_id AS title_attribute_id FROM object_namings WHERE object_id = ${objectId} AND active_until IS NULL`,
      ),
    );
    expect(stored).toEqual({ title_attribute_id: ids.label });
    const read = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "admin",
      { ids: [record.id] },
    );
    expect(read.items[0]?.values.label).toBe("Blue");
    // Restoring one not archived changes nothing, as a second Undo would send it.
    const again = await h.run<{ archived_at: string | null }>("restore-attribute", "admin", {
      attribute_id: ids.label,
    });
    expect(again.archived_at).toBeNull();
  });

  it("reads an instant inside an archive as archived after the attribute is restored (review M1)", async () => {
    // Label is the first text attribute, so the rule names each record by it while it is live.
    const { objectId, ids } = await objectWith("trunk", [
      { name: "Label", slug: "label", type: "text" },
      { name: "Code", slug: "code", type: "text" },
    ]);
    const record = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { label: "Blue", code: "T-1" },
    });
    h.clock.advance(60_000);
    await h.run("archive-attribute", "admin", { attribute_id: ids.label });
    h.clock.advance(60_000);
    const inside = h.clock.now();
    h.clock.advance(60_000);
    await h.run("restore-attribute", "admin", { attribute_id: ids.label });
    h.clock.advance(60_000);
    const titleAt = async (asOf?: Date) =>
      (
        await h.run<{ items: { title: string | null }[] }>("get-records-by-ids", "admin", {
          ids: [record.id],
          ...(asOf ? { as_of: asOf.toISOString() } : {}),
        })
      ).items[0]?.title;
    // While archived, the rule named the record by Code; restored, by Label again.
    expect(await titleAt(inside)).toBe("T-1");
    expect(await titleAt()).toBe("Blue");
    // Its facts as of the instant leave the archived value out, as they read it then.
    const factsAt = async (asOf?: Date) =>
      (
        await h.run<{ items: { facts: { slug: string }[] }[] }>("get-records-by-ids", "admin", {
          ids: [record.id],
          ...(asOf ? { as_of: asOf.toISOString() } : {}),
        })
      ).items[0]?.facts.map((f) => f.slug);
    expect(await factsAt(inside)).toEqual(["code"]);
    expect(await factsAt()).toEqual(["label", "code"]);
  });

  it("refuses a restore to whoever may not define the object", async () => {
    const { ids } = await objectWith("basket", [{ name: "Code", slug: "code", type: "text" }]);
    await h.run("archive-attribute", "admin", { attribute_id: ids.code });
    await expect(
      h.run("restore-attribute", "requester", { attribute_id: ids.code }),
    ).rejects.toSatisfy(isNotPermitted);
  });

  it("holds a restored required attribute to new writes only, as Attio and Airtable do (review m2)", async () => {
    const { objectId, ids } = await objectWith("pallet", [
      { name: "Code", slug: "code", type: "text" },
      { name: "Weight", slug: "weight", type: "text", is_required: true },
    ]);
    await h.run("archive-attribute", "admin", { attribute_id: ids.weight });
    // Made while Weight was archived, so it holds none.
    const made = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { code: "P-1" },
    });
    await h.run("restore-attribute", "admin", { attribute_id: ids.weight });
    const read = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "admin",
      { ids: [made.id] },
    );
    expect(read.items[0]?.values.weight ?? null).toBeNull();
    // A change of another value is taken; the missing one is not asked for until it is written.
    await h.run("update-record", "admin", { record_id: made.id, values: { code: "P-2" } });
    // A new record is held to it.
    await expect(
      h.run("create-record", "admin", { object_id: objectId, values: { code: "P-3" } }),
    ).rejects.toSatisfy(isServiceError);
  });

  it("leaves a naming chosen after the archive when the attribute comes back", async () => {
    const { objectId, ids } = await objectWith("satchel", [
      { name: "Code", slug: "code", type: "text" },
      { name: "Label", slug: "label", type: "text" },
    ]);
    await h.run("update-object", "admin", { object_id: objectId, title_attribute_id: ids.label });
    await h.run("archive-attribute", "admin", { attribute_id: ids.label });
    await h.run("update-object", "admin", { object_id: objectId, title_attribute_id: ids.code });
    await h.run("restore-attribute", "admin", { attribute_id: ids.label });
    const [stored] = await h.sql("admin", (tx) =>
      rows<{ title_attribute_id: string | null }>(
        tx,
        sql`SELECT attribute_id AS title_attribute_id FROM object_namings WHERE object_id = ${objectId} AND active_until IS NULL`,
      ),
    );
    expect(stored).toEqual({ title_attribute_id: ids.code });
  });

  it("names the attribute when records already share the value it is made unique on", async () => {
    const { objectId: crate, ids } = await objectWith("crate", [
      { name: "Label", slug: "label", type: "text" },
    ]);
    for (let i = 0; i < 2; i++)
      await h.run("create-record", "requester", { object_id: crate, values: { label: "same" } });
    const error = await failure(
      h.run("update-attribute", "admin", { attribute_id: ids.label, is_unique: true }),
    );
    const message = "Records already share a Label, so it cannot be unique.";
    expect([error.code, error.details.issues]).toEqual([
      "conflict",
      [{ path: ["is_unique"], message }],
    ]);
    const listed = await h.run<{ items: { slug: string; is_unique: boolean }[] }>(
      "list-attribute-definitions",
      "admin",
      { object_id: crate },
    );
    expect(listed.items.find((a) => a.slug === "label")?.is_unique).toBe(false);
  });

  type Titled = { id: string; title: string | null };
  /** Every record of an object `list-records` answers the requester, searched by `q` when given. */
  const search = async (object_id: string, q?: string, as_of?: string) =>
    (
      await h.runAll<{ items: Titled[]; next_cursor: string | null }>("list-records", "requester", {
        object_id,
        ...(q === undefined ? {} : { q }),
        ...(as_of ? { as_of } : {}),
      })
    ).flatMap((page) => page.items.map(({ id, title }) => ({ id, title })));

  it("finds records whose display name, as the title reads it, contains q, a %, _, or backslash typed kept literal", async () => {
    const { objectId: firm } = await objectWith("firm", [
      { name: "Name", slug: "name", type: "text" },
      { name: "Budget", slug: "budget", type: "currency", config: { currency: "USD" } },
    ]);
    // A lead is named by its firm, and a desk by its lead, whose name is a reference: one hop only.
    const { objectId: lead } = await objectWith("lead", [
      { name: "Firm", slug: "firm", type: "record_reference", config: { object_id: firm } },
      { name: "Note", slug: "note", type: "text" },
    ]);
    const { objectId: desk, ids: deskIds } = await objectWith("desk", [
      { name: "Lead", slug: "lead", type: "record_reference", config: { object_id: lead } },
      { name: "Label", slug: "label", type: "text" },
    ]);
    const make = (
      object_id: string,
      values: Record<string, unknown>,
      person: Person = "requester",
    ) => h.run<{ id: string }>("create-record", person, { object_id, values });
    const acme = await make(firm, { name: "Acme\n  Tools" });
    const named: Record<string, string> = {};
    for (const name of ["100% cotton", "1000 cottons", "a_b", "axb", "back\\slash", "Plain"])
      named[name] = (await make(firm, { name })).id;
    await make(firm, { budget: { amount: "5", currency: "USD" } });
    const hiddenFirm = await make(firm, { name: "Hidden firm" }, "admin");
    const acmeLead = await make(lead, { firm: { record_id: acme.id }, note: "First call" });
    const hiddenLead = await make(lead, { note: "Hidden lead" });
    await h.run("update-record", "admin", {
      record_id: hiddenLead.id,
      values: { firm: { record_id: hiddenFirm.id } },
    });
    const acmeDesk = await make(desk, { lead: { record_id: acmeLead.id }, label: "Front desk" });

    const ids = async (object_id: string, q: string, as_of?: string) =>
      (await search(object_id, q, as_of)).map((r) => r.id);
    expect(await ids(firm, "acme tools")).toEqual([acme.id]);
    expect(await ids(firm, "%")).toEqual([named["100% cotton"]]);
    expect(await ids(firm, "_")).toEqual([named.a_b]);
    expect(await ids(firm, "\\")).toEqual([named["back\\slash"]]);
    expect(await ids(lead, "ACME")).toEqual([acmeLead.id]);
    // A reference to a record the reader cannot see names nothing, and a later text titles nothing.
    expect(await ids(lead, "hidden")).toEqual([]);
    expect(await ids(desk, "acme")).toEqual([]);
    expect(await ids(desk, "front")).toEqual([]);

    // As of an instant, the name then; once its attribute is archived, the next one names it.
    h.clock.advance(60_000);
    const before = h.clock.now().toISOString();
    h.clock.advance(60_000);
    await h.run("update-record", "requester", {
      record_id: named.Plain,
      values: { name: "Renamed" },
    });
    await h.run("archive-attribute", "admin", { attribute_id: deskIds.lead });
    expect(await ids(firm, "plain", before)).toEqual([named.Plain]);
    expect(await ids(firm, "plain")).toEqual([]);
    expect(await ids(firm, "renamed")).toEqual([named.Plain]);
    expect(await ids(desk, "front", before)).toEqual([]);
    expect(await ids(desk, "front")).toEqual([acmeDesk.id]);

    // The search and the title are one rule: for every q, the records whose title contains it.
    const queries = ["acme tools", "  ", "\n", "%", "_", "\\", "cotton", "hidden", "e", "Z"];
    for (const object_id of [firm, lead, desk])
      for (const as_of of [before, undefined]) {
        const every = await search(object_id, undefined, as_of);
        for (const q of queries) {
          const titled = every.filter((r) => r.title?.toLowerCase().includes(q.toLowerCase()));
          // Ranked: the name itself, then names that start with it, then the rest, each made order.
          const rank = (title: string) =>
            title.toLowerCase() === q.toLowerCase()
              ? 0
              : title.toLowerCase().startsWith(q.toLowerCase())
                ? 1
                : 2;
          const ranked = titled.toSorted((a, b) => rank(a.title ?? "") - rank(b.title ?? ""));
          expect(await ids(object_id, q, as_of), JSON.stringify([q, as_of])).toEqual(
            ranked.map((r) => r.id),
          );
        }
      }
  });

  it("ranks the name itself first, then names that start with it, and pages across the ranks", async () => {
    const { objectId: shop } = await objectWith("shop", [
      { name: "Name", slug: "name", type: "text" },
    ]);
    const made: Record<string, string> = {};
    for (const name of ["Northern Tools", "Tools of Acme", "TOOLS", "Toolshed", "Paint"])
      made[name] = (
        await h.run<{ id: string }>("create-record", "requester", {
          object_id: shop,
          values: { name },
        })
      ).id;
    const order = ["TOOLS", "Tools of Acme", "Toolshed", "Northern Tools"].map((n) => made[n]);
    expect((await search(shop, "tools")).map((r) => r.id)).toEqual(order);
    // One record a page, the cursor carries the rank, so no record repeats or goes missing.
    const paged: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page: { items: Titled[]; next_cursor: string | null } = await h.run(
        "list-records",
        "requester",
        { object_id: shop, q: "tools", limit: 1, ...(cursor ? { cursor } : {}) },
      );
      paged.push(...page.items.map((r) => r.id));
      cursor = page.next_cursor;
    } while (cursor);
    expect(paged).toEqual(order);
    // A cursor of the unsearched list is no cursor of the search.
    const unsearched = await h.run<{ next_cursor: string | null }>("list-records", "requester", {
      object_id: shop,
      limit: 1,
    });
    await expect(
      h.run("list-records", "requester", {
        object_id: shop,
        q: "tools",
        cursor: unsearched.next_cursor,
      }),
    ).rejects.toThrow();
  });

  it("finds the 201st of 205 records by its name past the first page, and a reference takes it", async () => {
    const { objectId: payee } = await objectWith("payee", [
      { name: "Name", slug: "name", type: "text" },
    ]);
    const made: string[] = [];
    for (let i = 1; i <= 205; i++) {
      const name = `Payee ${String(i).padStart(3, "0")}`;
      made.push(
        (
          await h.run<{ id: string }>("create-record", "requester", {
            object_id: payee,
            values: { name },
          })
        ).id,
      );
    }
    const page = (input: Record<string, unknown>) =>
      h.run<{ items: Titled[]; next_cursor: string | null }>("list-records", "requester", {
        object_id: payee,
        ...input,
      });
    const first = await page({ limit: 200 });
    expect(first.items).toHaveLength(200);
    expect(first.items.map((r) => r.id)).not.toContain(made[200]);
    expect(first.next_cursor).not.toBeNull();
    const found = await page({ q: "payee 201", limit: 50 });
    expect([found.items.map((r) => [r.id, r.title]), found.next_cursor]).toEqual([
      [[made[200], "Payee 201"]],
      null,
    ]);
    // More match than a page holds, which its cursor says, and the next page goes on from it.
    const many = await page({ q: "PAYEE", limit: 50 });
    expect([many.items.length, many.next_cursor === null]).toEqual([50, false]);
    const next = await page({ q: "PAYEE", limit: 50, cursor: many.next_cursor });
    expect(next.items[0]?.title).toBe("Payee 051");
    const { objectId: invoice } = await objectWith("invoice", [
      { name: "Payee", slug: "payee", type: "record_reference", config: { object_id: payee } },
    ]);
    const chosen = await h.run<{ title: string | null }>("create-record", "requester", {
      object_id: invoice,
      values: { payee: { record_id: made[200] } },
    });
    expect(chosen.title).toBe("Payee 201");
  });
  it("names an object's records by its first text attribute from the start, saved as the choice", async () => {
    const object = await h.run<{ id: string; title_attribute_id: string | null }>(
      "create-object",
      "admin",
      {
        project_id: h.organization.projectId,
        name: "Depot",
        plural_name: "Depots",
        slug: "named-depot",
      },
    );
    expect(object.title_attribute_id).toBeNull();
    const attribute = (name: string, type: string, extra: Record<string, unknown> = {}) =>
      h.run<{ id: string }>("create-attribute", "admin", {
        object_id: object.id,
        name,
        slug: name.toLowerCase().replaceAll(" ", "_"),
        type,
        ...extra,
      });
    const naming = async () =>
      (
        await h.run<{ items: { id: string; title_attribute_id: string | null }[] }>(
          "list-objects",
          "admin",
          { project_id: h.organization.projectId },
        )
      ).items.find((o) => o.id === object.id)?.title_attribute_id;
    await attribute("Capacity", "number");
    expect(await naming()).toBeNull();
    const name = await attribute("Depot name", "text");
    expect(await naming()).toBe(name.id);
    await attribute("Code", "text");
    expect(await naming()).toBe(name.id);
    // Said in the audit log as any change of naming is (review S3).
    const logged = await h.sql("admin", (tx) =>
      rows<{ detail: { why: string } }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'object.naming_changed' AND subject_id = ${object.id}`,
      ),
    );
    expect(logged.map((l) => l.detail.why)).toEqual(["first"]);
  });

  it("leaves an object the rule already names by an attribute of several values as it is (review S3)", async () => {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Store",
      plural_name: "Stores",
      slug: "aliased-store",
    });
    await h.run("create-attribute", "admin", {
      object_id: object.id,
      name: "Aliases",
      slug: "aliases",
      type: "text",
      is_multi_value: true,
    });
    await h.run("create-attribute", "admin", {
      object_id: object.id,
      name: "Store name",
      slug: "store_name",
      type: "text",
    });
    const objects = await h.run<{ items: { id: string; title_attribute_id: string | null }[] }>(
      "list-objects",
      "admin",
      { project_id: h.organization.projectId },
    );
    expect(objects.items.find((o) => o.id === object.id)?.title_attribute_id).toBeNull();
  });

  it("serializes concurrent record updates so one value is current", async () => {
    const { objectId: stall, ids } = await objectWith("stall", [
      { name: "Colour", slug: "colour", type: "text" },
    ]);
    const record = await h.run<{ id: string }>("create-record", "requester", {
      object_id: stall,
      values: { colour: "Grey" },
    });
    await Promise.all(
      ["A", "B", "C", "D"].map((v) =>
        h.run("update-record", "requester", { record_id: record.id, values: { colour: v } }),
      ),
    );
    const open = await h.sql("admin", (tx) =>
      rows<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM attribute_values WHERE record_id = ${record.id} AND attribute_id = ${ids.colour} AND active_until IS NULL`,
      ),
    );
    expect(open[0]?.n).toBe(1);
    const history = await h.run<{ items: { attribute: string }[] }>(
      "get-record-history",
      "requester",
      { record_id: record.id },
    );
    expect(history.items.filter((v) => v.attribute === "colour")).toHaveLength(5);
  });
});
