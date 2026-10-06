import { randomUUID } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import type { ViewRow } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * Views (docs/api-surface.md, Collaboration): a saved list-cases query in a Project, private or
 * shared. A private View needs read access; sharing, or changing a shared View, needs write access
 * for its owner, and whoever manages the Project's definitions may change any shared View.
 */
type View = ViewRow;

const definition = {
  filters: { final_state: "active", assignee_actor_id: "me" },
  sort: "updated",
  direction: "desc",
  group: "process",
  columns: ["number", "title", "stage", "waiting", "due"],
};

describe.skipIf(!hasDatabase())("views", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let shared: View;
  let mine: View;

  beforeAll(async () => {
    h = await createHarness();
    const installed = await h.installPurchaseRequest();
    projectId = installed.projectId;
    processId = installed.processId;
  });
  afterAll(async () => {
    await h.close();
  });

  it("creates a view, keeping the id the client minted, and refuses a reused id and a bad definition", async () => {
    const id = uuidv7();
    shared = await h.run<View>("create-view", "requester", {
      project_id: projectId,
      id,
      name: "My open purchases",
      process_id: processId,
      definition,
      is_shared: true,
    });
    expect(shared).toMatchObject({
      id,
      project_id: projectId,
      name: "My open purchases",
      target: "cases",
      process_id: processId,
      definition,
      definition_schema_version: 1,
      owner_actor_id: h.people.requester.id,
      is_shared: true,
    });
    const created = await h.runFull("create-view", "requester", {
      project_id: projectId,
      name: "Private",
      definition: { ...definition, filters: {} },
    });
    expect(created.status).toBe(201);
    mine = created.body as View;
    expect(mine.is_shared).toBe(false);
    await expect(
      h.run("create-view", "reviewer", { project_id: projectId, id, name: "Mine", definition }),
    ).rejects.toSatisfy((e) => isServiceError(e, "conflict"));
    for (const bad of [
      { ...definition, columns: [] },
      { ...definition, columns: ["number", "number"] },
      { ...definition, filters: { owner: "me" } },
      { ...definition, sort: "priority" },
      { ...definition, group: "active_stage" },
    ]) {
      await expect(
        h.run("create-view", "requester", { project_id: projectId, name: "Bad", definition: bad }),
      ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    }
    await expect(
      h.run("create-view", "requester", {
        project_id: projectId,
        name: "Elsewhere",
        process_id: uuidv7(),
        definition,
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
  });

  it("lists and gets the caller's own views and the shared ones, never another's private one", async () => {
    const own = await h.run<{ items: View[] }>("list-views", "requester", {
      project_id: projectId,
      target: "cases",
    });
    expect(own.items.map((v) => v.id)).toEqual([shared.id, mine.id]);
    const theirs = await h.run<{ items: View[] }>("list-views", "reviewer", {
      project_id: projectId,
    });
    expect(theirs.items.map((v) => v.id)).toEqual([shared.id]);
    // What each may do with a View is the server's to say, by the rule its writes enforce.
    expect(own.items.map((v) => [v.may_change, v.may_share])).toEqual([
      [true, true],
      [true, true],
    ]);
    expect(
      await h.run<View>("get-view", "reviewer", { project_id: projectId, view_id: shared.id }),
    ).toEqual({ ...shared, may_change: false, may_share: false });
    await expect(
      h.run("get-view", "reviewer", { project_id: projectId, view_id: mine.id }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
  });

  it("lets the owner change or delete a view, and refuses a Member who is neither the owner nor a definitions manager", async () => {
    for (const [operation, input] of [
      ["update-view", { name: "Taken over" }],
      ["delete-view", {}],
    ] as const) {
      await expect(
        h.run(operation, "reviewer", { project_id: projectId, view_id: shared.id, ...input }),
      ).rejects.toSatisfy(
        (e) =>
          isServiceError(e, "not_permitted") &&
          e.message === "Only the owner can change this view.",
      );
      await expect(
        h.run(operation, "reviewer", { project_id: projectId, view_id: mine.id, ...input }),
      ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    }
    await expect(
      h.run("update-view", "requester", {
        project_id: projectId,
        view_id: shared.id,
        process_id: uuidv7(),
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    const changed = await h.run<View>("update-view", "requester", {
      project_id: projectId,
      view_id: shared.id,
      name: "Open purchases",
      is_shared: false,
      process_id: null,
      definition: { ...definition, sort: "created", columns: ["number", "title"] },
    });
    expect(changed).toMatchObject({
      id: shared.id,
      name: "Open purchases",
      is_shared: false,
      process_id: null,
      definition: { sort: "created", columns: ["number", "title"] },
    });
    const kept = await h.run<View>("update-view", "requester", {
      project_id: projectId,
      view_id: shared.id,
      is_shared: true,
    });
    expect(kept).toMatchObject({ name: "Open purchases", is_shared: true });
    await expect(
      h.run("update-view", "requester", {
        project_id: projectId,
        view_id: shared.id,
        definition: { ...definition, group: "owner" },
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    const deleted = await h.run<{ id: string; deleted: boolean }>("delete-view", "requester", {
      project_id: projectId,
      view_id: mine.id,
    });
    expect(deleted).toEqual({ id: mine.id, deleted: true });
    await expect(
      h.run("get-view", "requester", { project_id: projectId, view_id: mine.id }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
  });

  it("refuses a change sent against a view that changed since it was read, and changes nothing", async () => {
    const view = await h.run<View>("create-view", "requester", {
      project_id: projectId,
      name: "Stale check",
      process_id: processId,
      definition,
    });
    const first = await h.run<View>("update-view", "requester", {
      project_id: projectId,
      view_id: view.id,
      name: "Stale check, renamed",
      expected_updated_at: view.updated_at,
    });
    expect(first.name).toBe("Stale check, renamed");
    expect(first.process_id).toBe(processId);
    await expect(
      h.run("update-view", "requester", {
        project_id: projectId,
        view_id: view.id,
        name: "From an old copy",
        expected_updated_at: view.updated_at,
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "conflict") && e.message === "This view changed since you opened it.",
    );
    expect(
      await h.run<View>("get-view", "requester", { project_id: projectId, view_id: view.id }),
    ).toMatchObject({ name: "Stale check, renamed" });
    await h.run("delete-view", "requester", { project_id: projectId, view_id: view.id });
  });

  it("writes nothing for a change that changes nothing, so another open copy is not refused", async () => {
    const view = await h.run<View>("create-view", "requester", {
      project_id: projectId,
      name: "No change",
      process_id: processId,
      definition,
    });
    const at = { project_id: projectId, view_id: view.id };
    for (const input of [{}, { name: view.name, definition, is_shared: false }]) {
      const same = await h.run<View>("update-view", "requester", { ...at, ...input });
      expect(same.updated_at).toEqual(view.updated_at);
    }
    const renamed = await h.run<View>("update-view", "requester", {
      ...at,
      name: "No change, renamed",
      expected_updated_at: view.updated_at,
    });
    expect(renamed.name).toBe("No change, renamed");
    await h.run("delete-view", "requester", at);
  });

  it("answers one of two crossed deletes of a view, and not found to the other", async () => {
    for (let i = 0; i < 6; i++) {
      const view = await h.run<View>("create-view", "requester", {
        project_id: projectId,
        name: `Crossed delete ${i}`,
        definition: { ...definition, group: "none", filters: {} },
      });
      const at = { project_id: projectId, view_id: view.id };
      const settled = await Promise.allSettled([
        h.run("delete-view", "requester", at),
        h.run("delete-view", "requester", at),
      ]);
      expect(settled.filter((s) => s.status === "fulfilled").map((s) => s.value)).toEqual([
        { id: view.id, deleted: true },
      ]);
      for (const s of settled) {
        if (s.status === "rejected") {
          expect(
            isServiceError(s.reason, "not_found") &&
              s.reason.message === "That view was not found.",
          ).toBe(true);
        }
      }
    }
  });

  it("answers not found for a view asked for under another project, and for a project the caller holds nothing in", async () => {
    const other = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
            VALUES (${other}, ${h.organization.organizationId}, 'Travel', ${`travel-${other.slice(-6)}`}, ${h.people.admin.id})`,
      ),
    );
    await expect(
      h.run("get-view", "admin", { project_id: other, view_id: shared.id }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    await expect(h.run("list-views", "requester", { project_id: other })).rejects.toSatisfy((e) =>
      isServiceError(e, "not_found"),
    );
    await expect(
      h.run("create-view", "requester", { project_id: other, name: "No", definition }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
  });

  it("lists and reads only Views of Cases, so a stored View of Records, which arrive later, breaks nothing", async () => {
    const records = uuidv7();
    await h.sql("requester", (tx) =>
      tx.execute(
        sql`INSERT INTO views (id, organization_id, project_id, name, target, definition, definition_schema_version, owner_actor_id, is_shared, created_by_actor_id)
            VALUES (${records}, ${h.organization.organizationId}, ${projectId}, 'Suppliers', 'records', '{}'::jsonb, 1, ${h.people.requester.id}, false, ${h.people.requester.id})`,
      ),
    );
    const listed = await h.run<{ items: View[] }>("list-views", "requester", {
      project_id: projectId,
      limit: 200,
    });
    expect(listed.items.map((v) => v.id)).not.toContain(records);
    await expect(
      h.run("get-view", "requester", { project_id: projectId, view_id: records }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
  });

  it("saves, changes, and deletes Views in an archived project, whose cases are still read", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "View shop" });
    await h.run("archive-project", "admin", { project_id: project.id });
    const view = await h.run<View>("create-view", "admin", {
      project_id: project.id,
      name: "Closed work",
      definition: { ...definition, filters: {} },
      is_shared: true,
    });
    const renamed = await h.run<View>("update-view", "admin", {
      project_id: project.id,
      view_id: view.id,
      name: "Old work",
    });
    expect(renamed.name).toBe("Old work");
    const listed = await h.run<{ items: View[] }>("list-views", "admin", {
      project_id: project.id,
    });
    expect(listed.items.map((v) => v.id)).toEqual([view.id]);
    await h.run("delete-view", "admin", { project_id: project.id, view_id: view.id });
    const after = await h.run<{ items: View[] }>("list-views", "admin", { project_id: project.id });
    expect(after.items).toEqual([]);
  });

  it("lists Views by name, by code unit, then id, whatever instant a client's id carries", async () => {
    const names = ["b view", "B view", "a view", "B view"];
    const ids: string[] = [];
    for (const name of names) {
      ids.push(
        (
          await h.run<View>("create-view", "reviewer", {
            project_id: projectId,
            // The first minted by a device whose clock reads 1970.
            ...(ids.length === 0 ? { id: `00000000-0000-7${randomUUID().slice(15)}` } : {}),
            name,
            definition,
          })
        ).id,
      );
    }
    const seen: View[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: View[]; next_cursor: string | null } = await h.run(
        "list-views",
        "reviewer",
        { project_id: projectId, limit: 1, ...(cursor ? { cursor } : {}) },
      );
      seen.push(...page.items);
      cursor = page.next_cursor;
    } while (cursor);
    const ours = seen.filter((v) => ids.includes(v.id));
    const [bOne, bTwo] = [ids[1], ids[3]].sort();
    expect(ours.map((v) => v.id)).toEqual([bOne, bTwo, ids[2], ids[0]]);
  });

  it("asks for a process before filters that name its stages or requirements, and still loads a stale one", async () => {
    for (const filters of [
      { stage_id: "review" },
      { requirement_id: "budget" },
      { milestone_id: "reviewed" },
    ]) {
      await expect(
        h.run("create-view", "requester", {
          project_id: projectId,
          name: "Anchored",
          definition: { ...definition, filters },
        }),
      ).rejects.toSatisfy(
        (e) =>
          isServiceError(e, "invalid") &&
          e.message === "Choose a process before filtering by its stages or requirements.",
      );
    }
    const anchored = await h.run<View>("create-view", "requester", {
      project_id: projectId,
      name: "Anchored",
      process_id: processId,
      definition: { ...definition, filters: { stage_id: "gone-in-a-later-version" } },
    });
    expect(anchored.definition.filters).toEqual({ stage_id: "gone-in-a-later-version" });
    await expect(
      h.run("update-view", "requester", {
        project_id: projectId,
        view_id: anchored.id,
        process_id: null,
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    expect(
      (await h.run<View>("get-view", "requester", { project_id: projectId, view_id: anchored.id }))
        .definition.filters,
    ).toEqual({ stage_id: "gone-in-a-later-version" });
  });

  describe("sharing", () => {
    let restore: () => Promise<void>;
    let sharedBefore: View;
    const refusedShare = (e: unknown) =>
      isServiceError(e, "not_permitted") &&
      e.message === "Sharing a view, or changing a shared one, needs write access to the project.";
    beforeAll(async () => {
      sharedBefore = await h.run<View>("create-view", "approver", {
        project_id: projectId,
        name: "Shared while a Contributor",
        definition,
        is_shared: true,
      });
      // The approver reads the Project and nothing more.
      await h.revokeGrants("approver");
      await h.grantRole("approver", "Viewer");
      restore = async () => {
        await h.revokeGrants("approver");
        await h.grantRole("approver", "Contributor");
        await h.grantRole("approver", "Approver");
      };
    });
    afterAll(async () => {
      await restore();
    });

    it("lets a Viewer keep a private view but not share one", async () => {
      const own = await h.run<View>("create-view", "approver", {
        project_id: projectId,
        id: uuidv7(),
        name: "Mine alone",
        definition,
      });
      expect(
        await h.run<View>("update-view", "approver", {
          project_id: projectId,
          view_id: own.id,
          name: "Still mine",
        }),
      ).toMatchObject({ name: "Still mine", is_shared: false, may_change: true, may_share: false });
      await expect(
        h.run("update-view", "approver", {
          project_id: projectId,
          view_id: own.id,
          is_shared: true,
        }),
      ).rejects.toSatisfy(refusedShare);
      await expect(
        h.run("create-view", "approver", {
          project_id: projectId,
          name: "For everyone",
          definition,
          is_shared: true,
        }),
      ).rejects.toSatisfy(refusedShare);
      expect(
        await h.run("delete-view", "approver", { project_id: projectId, view_id: own.id }),
      ).toEqual({ id: own.id, deleted: true });
    });

    it("refuses an owner who lost write access any change to their shared view", async () => {
      const view = { project_id: projectId, view_id: sharedBefore.id };
      for (const [operation, input] of [
        ["update-view", { name: "Renamed" }],
        ["update-view", { is_shared: false }],
        ["delete-view", {}],
      ] as const) {
        await expect(h.run(operation, "approver", { ...view, ...input })).rejects.toSatisfy(
          refusedShare,
        );
      }
      expect(await h.run<View>("get-view", "approver", view)).toMatchObject({
        may_change: false,
        may_share: false,
      });
    });

    it("lets a Project admin rename and delete another Member's shared view, and nobody else", async () => {
      const theirs = await h.run<View>("create-view", "requester", {
        project_id: projectId,
        name: "Team queue",
        definition,
        is_shared: true,
      });
      await expect(
        h.run("update-view", "reviewer", {
          project_id: projectId,
          view_id: theirs.id,
          name: "Mine now",
        }),
      ).rejects.toSatisfy(
        (e) =>
          isServiceError(e, "not_permitted") &&
          e.message === "Only the owner can change this view.",
      );
      expect(
        await h.run<View>("update-view", "admin", {
          project_id: projectId,
          view_id: theirs.id,
          name: "Team queue, tidied",
        }),
      ).toMatchObject({
        name: "Team queue, tidied",
        owner_actor_id: h.people.requester.id,
        is_shared: true,
        may_change: true,
        may_share: false,
      });
      await expect(
        h.run("update-view", "admin", {
          project_id: projectId,
          view_id: theirs.id,
          is_shared: false,
        }),
      ).rejects.toSatisfy(
        (e) =>
          isServiceError(e, "not_permitted") &&
          e.message === "Only the owner can make a shared view private.",
      );
      expect(
        await h.run("delete-view", "admin", { project_id: projectId, view_id: theirs.id }),
      ).toEqual({ id: theirs.id, deleted: true });
    });
  });
});
