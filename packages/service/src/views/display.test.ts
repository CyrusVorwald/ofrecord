import type { ViewRow } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase, isNotFound } from "../testing/harness.ts";

/**
 * A reader's own display over a View's default, Views pinned as tabs on a Process's or a Record's
 * page, and Views over Records (docs/api-surface.md, Collaboration; wave 6).
 */
type Preference = {
  view_key: string;
  display: Record<string, unknown>;
  filter: unknown;
  insight: unknown;
};
type Tab = {
  id: string;
  view_id: string;
  position: number;
  process_id: string | null;
  record_id: string | null;
};

const definition = { sort: "updated", direction: "desc", group: "none" };
const recordDefinition = { sort: "created", direction: "asc", group: "none" };

describe.skipIf(!hasDatabase())("display, tabs, and views over records", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let objectId: string;
  let shared: ViewRow;
  let party: string;

  beforeAll(async () => {
    h = await createHarness();
    const installed = await h.installPurchaseRequest();
    ({ projectId, processId, objectId } = installed);
    shared = await h.run<ViewRow>("create-view", "admin", {
      project_id: projectId,
      name: "Open purchases",
      definition: { ...definition, filter: { field: "state", op: "any_of", value: ["active"] } },
      is_shared: true,
    });
    party = (
      await h.run<{ id: string }>("create-record", "admin", {
        object_id: h.organization.partyObjectId,
        values: { name: "Acme" },
      })
    ).id;
  });
  afterAll(async () => {
    await h?.close();
  });

  const preferences = (person: "admin" | "requester") =>
    h.run<{ items: Preference[] }>("list-view-preferences", person, { project_id: projectId });

  it("keeps a reader's display apart from the View's default, theirs alone, and resets it", async () => {
    const key = `view:${shared.id}`;
    const set = await h.run<Preference>("set-view-preference", "requester", {
      project_id: projectId,
      view_key: key,
      display: { group: "stage", sort: "due", direction: "asc", columns: ["number", "due"] },
    });
    expect(set).toMatchObject({
      view_key: key,
      display: { group: "stage", sort: "due" },
      insight: null,
    });
    await h.run("set-view-preference", "requester", {
      project_id: projectId,
      view_key: "builtin:active",
      display: { group: "timeliness" },
    });
    expect((await preferences("requester")).items.map((p) => p.view_key)).toEqual([
      "builtin:active",
      key,
    ]);
    expect((await preferences("admin")).items).toEqual([]);
    // The View's default for everyone is not changed by a reader's display.
    const view = await h.run<ViewRow>("get-view", "admin", {
      project_id: projectId,
      view_id: shared.id,
    });
    expect(view.definition).toMatchObject({ sort: "updated", group: "none" });
    expect(
      await h.run("reset-view-preference", "requester", { project_id: projectId, view_key: key }),
    ).toEqual({ view_key: key, reset: true });
    expect((await preferences("requester")).items.map((p) => p.view_key)).toEqual([
      "builtin:active",
    ]);
  });

  it("refuses a display the list cannot keep, and a View that is not there", async () => {
    await expect(
      h.run("set-view-preference", "requester", {
        project_id: projectId,
        view_key: "builtin:active",
        display: { group: "attribute" },
      }),
    ).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "Choose the attribute to group by.",
    );
    await expect(
      h.run("set-view-preference", "requester", {
        project_id: projectId,
        view_key: "view:01a14000-0000-7000-8000-000000000000",
        display: {},
      }),
    ).rejects.toSatisfy(isNotFound);
    // A key whose id is no lower-case UUID is refused by the contract's pattern (D-5, schemas B-7).
    for (const view_key of [`view:${"0".repeat(36)}`, `records:${"-".repeat(36)}`])
      await expect(
        h.run("set-view-preference", "requester", { project_id: projectId, view_key, display: {} }),
      ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("remembers a reader's last filter of a list apart from the display, by Attribute id, until they clear it", async () => {
    const key = "builtin:all";
    const set = (input: Record<string, unknown>) =>
      h.run<Preference>("set-view-preference", "requester", {
        project_id: projectId,
        view_key: key,
        ...input,
      });
    const remembered = await set({
      filter: { field: "attribute:amount", op: "more_than", value: 1000 },
    });
    // Named by slug, kept by id, as a View keeps it; the display is left as it was.
    expect(remembered.filter).toMatchObject({
      field: expect.stringMatching(/^attribute:[0-9a-f-]{36}$/),
    });
    expect(remembered.display).toEqual({});
    expect((await set({ display: { group: "stage" } })).filter).toEqual(remembered.filter);
    // Resetting the display keeps the filter; clearing the filter keeps the display.
    await h.run("reset-view-preference", "requester", { project_id: projectId, view_key: key });
    const mine = async () => (await preferences("requester")).items.find((p) => p.view_key === key);
    expect(await mine()).toMatchObject({ display: {}, filter: remembered.filter });
    expect(await set({ filter: null })).toMatchObject({ filter: null });
    await h.run("reset-view-preference", "requester", { project_id: projectId, view_key: key });
    expect(await mine()).toBeUndefined();
    await expect(
      set({ filter: { field: "attribute:amount", op: "contains", value: "1" } }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        e.message.startsWith("Amount cannot use contains") &&
        JSON.stringify((e.details.issues as { path: unknown }[])[0]?.path) ===
          JSON.stringify(["filter"]),
    );
  });

  it("logs a change to a shared View's default for everyone, with the parts that changed", async () => {
    const view = await h.run<ViewRow>("get-view", "admin", {
      project_id: projectId,
      view_id: shared.id,
    });
    await h.run("update-view", "admin", {
      project_id: projectId,
      view_id: shared.id,
      expected_updated_at: view.updated_at,
      definition: { ...view.definition, group: "stage" },
    });
    const logged = await h.run<{ items: { kind: string; subject_id: string; detail: unknown }[] }>(
      "list-audit-events",
      "admin",
      { kind: "view.default_changed" },
    );
    expect(logged.items.map((e) => [e.subject_id, e.detail])).toEqual([
      [shared.id, { name: "Open purchases", parts: ["group"] }],
    ]);
  });

  it("pins a shared View as a tab on a Process's and a Record's page, in order, once each", async () => {
    const second = await h.run<ViewRow>("create-view", "admin", {
      project_id: projectId,
      name: "Overdue",
      definition: { ...definition, filter: { field: "overdue", op: "is", value: true } },
      is_shared: true,
    });
    const onProcess = (view: ViewRow) =>
      h.run<Tab>("pin-view", "requester", {
        project_id: projectId,
        view_id: view.id,
        process_id: processId,
      });
    const first = await onProcess(shared);
    const next = await onProcess(second);
    expect([first.position, next.position]).toEqual([0, 1]);
    expect((await onProcess(shared)).id).toBe(first.id);
    const tabs = (where: Record<string, string>) =>
      h.run<{ items: Tab[] }>("list-view-tabs", "reviewer", { project_id: projectId, ...where });
    expect((await tabs({ process_id: processId })).items.map((t) => t.view_id)).toEqual([
      shared.id,
      second.id,
    ]);
    const moved = await h.run<{ items: Tab[] }>("move-view-tab", "requester", {
      project_id: projectId,
      view_tab_id: next.id,
      position: 0,
    });
    expect(moved.items.map((t) => [t.view_id, t.position])).toEqual([
      [second.id, 0],
      [shared.id, 1],
    ]);
    const onParty = await h.run<Tab>("pin-view", "admin", {
      project_id: projectId,
      view_id: shared.id,
      record_id: party,
    });
    expect(onParty).toMatchObject({ record_id: party, process_id: null, position: 0 });
    expect((await tabs({ record_id: party })).items).toHaveLength(1);
    await h.run("unpin-view", "admin", { project_id: projectId, view_tab_id: onParty.id });
    expect((await tabs({ record_id: party })).items).toEqual([]);
    // Deleting a View removes its tabs; the other stays.
    await h.run("delete-view", "admin", { project_id: projectId, view_id: second.id });
    expect((await tabs({ process_id: processId })).items.map((t) => t.view_id)).toEqual([
      shared.id,
    ]);
  });

  it("pins only a shared View of cases, and only with what sharing takes; a View made private leaves", async () => {
    const own = await h.run<ViewRow>("create-view", "requester", {
      project_id: projectId,
      name: "Mine",
      definition,
    });
    await expect(
      h.run("pin-view", "requester", {
        project_id: projectId,
        view_id: own.id,
        process_id: processId,
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        e.message === "Share the view with the project before pinning it as a tab.",
    );
    await expect(
      h.run("pin-view", "requester", { project_id: projectId, view_id: shared.id }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    // A reader without write access may not pin.
    await h.revokeGrants("approver");
    await h.grantRole("approver", "Viewer");
    await expect(
      h.run("pin-view", "approver", {
        project_id: projectId,
        view_id: shared.id,
        process_id: processId,
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "not_permitted") &&
        e.message === "Pinning a view as a tab needs write access to the project.",
    );
    await h.revokeGrants("approver");
    await h.grantRole("approver", "Contributor");
    await h.grantRole("approver", "Approver");
    const made = await h.run<ViewRow>("create-view", "admin", {
      project_id: projectId,
      name: "Leaves",
      definition,
      is_shared: true,
    });
    await h.run("pin-view", "admin", {
      project_id: projectId,
      view_id: made.id,
      process_id: processId,
    });
    await h.run("update-view", "admin", {
      project_id: projectId,
      view_id: made.id,
      is_shared: false,
    });
    const left = await h.run<{ items: Tab[] }>("list-view-tabs", "admin", {
      project_id: projectId,
      process_id: processId,
    });
    expect(left.items.map((t) => t.view_id)).not.toContain(made.id);
  });

  it("saves a View over an Object's Records, its filter checked over Records, and lists records by it", async () => {
    const amountIs = { field: "attribute:amount", op: "more_than", value: 1000 };
    const view = await h.run<ViewRow>("create-view", "requester", {
      project_id: projectId,
      name: "Large requests",
      target: "records",
      object_id: objectId,
      definition: { ...recordDefinition, filter: amountIs },
    });
    expect(view).toMatchObject({ target: "records", object_id: objectId, process_id: null });
    expect(view.definition.filter).toMatchObject({ op: "more_than", value: 1000 });
    // A Records View keeps a records order and Attribute columns, never the case list's (wave 7).
    for (const [wrong, message] of [
      [{ sort: "updated" }, "A list of records is ordered as made or by an attribute."],
      [
        { columns: ["waiting_on"] },
        "A list of records shows only its object's attributes as columns.",
      ],
      [{ group: "process" }, "A list of records has no grouping."],
    ] as const)
      await expect(
        h.run("create-view", "requester", {
          project_id: projectId,
          name: "Case shaped",
          target: "records",
          object_id: objectId,
          definition: { ...recordDefinition, ...wrong },
        }),
      ).rejects.toSatisfy((e) => isServiceError(e, "invalid") && e.message === message);
    expect(
      (
        await h.run<{ items: ViewRow[] }>("list-views", "requester", {
          project_id: projectId,
          target: "records",
          object_id: objectId,
        })
      ).items.map((v) => v.id),
    ).toEqual([view.id]);
    await expect(
      h.run("create-view", "requester", {
        project_id: projectId,
        name: "Wrong",
        target: "records",
        object_id: objectId,
        definition: { ...recordDefinition, filter: { field: "overdue", op: "is", value: true } },
      }),
    ).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "No field is called overdue.",
    );
    await expect(
      h.run("create-view", "requester", {
        project_id: projectId,
        name: "No object",
        target: "records",
        definition: recordDefinition,
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        e.message === "Choose the object whose records the view lists.",
    );
    for (const amount of ["500", "4000"]) await h.startPurchase({ amount });
    const listed = await h.run<{ items: { facts: { slug: string; text: string }[] }[] }>(
      "list-records",
      "requester",
      {
        object_id: objectId,
        filter: JSON.stringify(amountIs),
      },
    );
    expect(listed.items.map((r) => r.facts.find((f) => f.slug === "amount")?.text)).toEqual([
      "4,000.00 USD",
    ]);
  });

  it("counts each value of a records list's Attribute over its other filters, as the filter would choose", async () => {
    type Counted = {
      field: string;
      items: { value: string; count: number }[];
      empty: number | null;
    };
    const count = (input: Record<string, unknown>) =>
      h.run<Counted>("count-record-values", "requester", { object_id: objectId, ...input });
    const big = { field: "attribute:amount", op: "more_than", value: 1000 };
    const urgent = await count({
      field: "attribute:urgent",
      values: ["true", "false"],
      filter: big,
    });
    const listedWith = async (value: boolean) =>
      (
        await h.run<{ items: unknown[] }>("list-records", "requester", {
          object_id: objectId,
          filter: { and: [big, { field: "attribute:urgent", op: "is", value }] },
        })
      ).items.length;
    expect(urgent.items).toEqual([
      { value: "true", count: await listedWith(true) },
      { value: "false", count: await listedWith(false) },
    ]);
    const all = await h.run<{ items: unknown[] }>("list-records", "requester", {
      object_id: objectId,
      filter: big,
    });
    expect(urgent.items.reduce((sum, i) => sum + i.count, urgent.empty ?? 0)).toBe(
      all.items.length,
    );
    await expect(count({ field: "attribute:vendor", values: ["Acme"] })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "Vendor has no list of values to count.",
    );
  });

  describe("tabs pinned and moved at once", () => {
    // A page of its own, so its tabs start at position 0; six calls at once overlap where two
    // rarely do.
    let page: string;
    const views: ViewRow[] = [];
    beforeAll(async () => {
      page = (
        await h.run<{ id: string }>("create-record", "admin", {
          object_id: h.organization.partyObjectId,
          values: { name: "Busy page" },
        })
      ).id;
      for (let i = 0; i < 6; i++)
        views.push(
          await h.run<ViewRow>("create-view", "admin", {
            project_id: projectId,
            name: `At once ${i}`,
            definition,
            is_shared: true,
          }),
        );
    });
    const pin = (view: ViewRow) =>
      h.run<Tab>("pin-view", "admin", { project_id: projectId, view_id: view.id, record_id: page });
    const tabs = async () =>
      (
        await h.run<{ items: Tab[] }>("list-view-tabs", "admin", {
          project_id: projectId,
          record_id: page,
        })
      ).items;

    it("answers every pin of one View at once with its one tab", async () => {
      const settled = await Promise.allSettled(
        [1, 2, 3, 4, 5, 6].map(() => pin(views[0] as ViewRow)),
      );
      const refused = settled
        .filter((s): s is PromiseRejectedResult => s.status === "rejected")
        .map((s) => String(s.reason));
      expect(refused).toEqual([]);
      const ids = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value.id] : []));
      expect(new Set(ids).size).toBe(1);
    });

    it("gives pins of other Views at once each its own position", async () => {
      await Promise.all(views.slice(1).map((v) => pin(v)));
      expect((await tabs()).map((t) => t.position)).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it("leaves the positions 0 to 5 after moves at once", async () => {
      for (let round = 0; round < 5; round++) {
        const now = await tabs();
        await Promise.allSettled(
          now.map((t, i) =>
            h.run("move-view-tab", "admin", {
              project_id: projectId,
              view_tab_id: t.id,
              position: (i * 7 + round) % now.length,
            }),
          ),
        );
        const positions = (await tabs()).map((t) => t.position).sort((a, b) => a - b);
        expect(positions, `round ${round}`).toEqual([0, 1, 2, 3, 4, 5]);
      }
    });
  });
});
