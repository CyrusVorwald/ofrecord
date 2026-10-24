import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { textArray } from "../sql.ts";
import { createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";

/** Saved views of the audit log, on the Organization's Views (owner, 22 October). */
describe.skipIf(!hasDatabase())("audit log views", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });
  type View = {
    id: string;
    name: string;
    definition: Record<string, unknown>;
    is_shared: boolean;
    may_change: boolean;
  };
  const list = (person: "admin" | "requester" | "reviewer") =>
    h.run<{ items: View[] }>("list-audit-views", person, {});

  it("saves the log's filters as a view, private to its owner or shared, changed and deleted by its owner", async () => {
    const mine = await h.run<View>("create-audit-view", "admin", {
      id: uuidv7(),
      name: "Grants this week",
      definition: { kind: "role.granted", time: "week", own: true },
    });
    expect(mine).toMatchObject({
      name: "Grants this week",
      definition: { kind: "role.granted", time: "week", own: true },
      is_shared: false,
      may_change: true,
    });
    expect((await list("admin")).items.map((v) => v.name)).toEqual(["Grants this week"]);
    const renamed = await h.run<View>("update-audit-view", "admin", {
      view_id: mine.id,
      name: "Own grants",
      is_shared: true,
    });
    expect(renamed).toMatchObject({ name: "Own grants", is_shared: true });
    await fails(
      h.run("create-audit-view", "admin", {
        id: uuidv7(),
        name: "Bad",
        definition: { time: "year" },
      }),
      "invalid",
    );
    // A reader who does not read the audit log has none, and saves none.
    await fails(list("requester"), "not_permitted");
    await fails(
      h.run("create-audit-view", "requester", { id: uuidv7(), name: "x", definition: {} }),
      "not_permitted",
    );
    // A case list never shows it.
    const cases = await h.run<{ items: unknown[] }>("list-views", "admin", {
      project_id: h.organization.projectId,
    });
    expect(cases.items).toEqual([]);
    expect(await h.run("delete-audit-view", "admin", { view_id: mine.id })).toEqual({
      id: mine.id,
      deleted: true,
    });
    expect((await list("admin")).items).toEqual([]);
  });

  it("shows another reader of the log the shared views alone, which they cannot change", async () => {
    // An auditor: reads the audit log, administers nothing.
    const auditor = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO roles (id, organization_id, name, permissions, created_by_actor_id)
            VALUES (${auditor}, ${h.organization.organizationId}, 'Auditor', ${textArray(["org.audit.read"])}, ${h.people.admin.id})`,
      ),
    );
    await h.run("grant-role", "admin", {
      member_id: h.people.reviewer.memberId,
      role_id: auditor,
      project_id: null,
    });
    const make = (name: string, is_shared: boolean) =>
      h.run<View>("create-audit-view", "admin", {
        id: uuidv7(),
        name,
        definition: { q: "grant" },
        is_shared,
      });
    const shared = await make("Shared", true);
    await make("Private", false);
    const seen = (await list("reviewer")).items;
    expect(seen.map((v) => [v.name, v.may_change])).toEqual([["Shared", false]]);
    await fails(
      h.run("update-audit-view", "reviewer", { view_id: shared.id, name: "Mine now" }),
      "not_permitted",
    );
    await fails(h.run("delete-audit-view", "reviewer", { view_id: shared.id }), "not_permitted");
  });

  it("is no Project's view: the case and record views' operations refuse it by its id (review S7)", async () => {
    const view = await h.run<View>("create-audit-view", "admin", {
      id: uuidv7(),
      name: "Followed",
      definition: { q: "grant" },
      is_shared: true,
    });
    const at = { project_id: h.organization.projectId, view_id: view.id };
    const { processId } = await h.installPurchaseRequest();
    for (const [operation, input] of [
      ["get-view", at],
      ["update-view", { ...at, name: "Moved" }],
      ["delete-view", at],
      ["pin-view", { ...at, process_id: processId }],
      ["favourite-view", at],
      ["subscribe-view", at],
    ] as const)
      await fails(h.run(operation, "admin", input), "not_found");
    expect((await list("admin")).items.map((v) => v.name)).toContain("Followed");
  });
});
