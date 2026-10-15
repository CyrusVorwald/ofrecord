import type { ViewRow } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase, isNotFound } from "../testing/harness.ts";

/**
 * A reader's own display over a View's default, Views pinned as tabs on a Process's or a Record's
 * page, and Views over Records (docs/api-surface.md, Collaboration; wave 6).
 */
type Preference = { view_key: string; display: Record<string, unknown>; insight: unknown };
type Tab = {
  id: string;
  view_id: string;
  position: number;
  process_id: string | null;
  record_id: string | null;
};

const definition = { filters: {}, sort: "updated", direction: "desc", group: "none" };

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
    await h.close();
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
  });

  it("pins a shared View as a tab on a Process's and a Record's page, in order, once each", async () => {
    const second = await h.run<ViewRow>("create-view", "admin", {
      project_id: projectId,
      name: "Overdue",
      definition: { ...definition, filters: { overdue: true } },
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
      definition: { ...definition, filter: amountIs },
    });
    expect(view).toMatchObject({ target: "records", object_id: objectId, process_id: null });
    expect(view.definition.filter).toMatchObject({ op: "more_than", value: 1000 });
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
        definition: { ...definition, filter: { field: "overdue", op: "is", value: true } },
      }),
    ).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "No field is called overdue.",
    );
    await expect(
      h.run("create-view", "requester", {
        project_id: projectId,
        name: "No object",
        target: "records",
        definition,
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
});
