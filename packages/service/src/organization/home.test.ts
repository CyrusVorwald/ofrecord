import type { AssignmentListItem } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";

type Home = { kind: string; project_slug: string | null; view_id: string | null; from: string };
type Whoami = { home: Home; member: { home_view: { kind: string; id: string | null } | null } };

/**
 * The home view (wave 7, OWN-1): a person's own choice, then the Organization's default, then the
 * Inbox, each falling to the next when it leads nowhere; My work's last look; and Getting started
 * (CMP-5), read from the Organization's own rows.
 */
describe.skipIf(!hasDatabase())("the home view", () => {
  let h: Harness;
  let slug: string;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    slug = (
      await h.run<{ slug: string }>("get-project", "admin", {
        project_id: h.organization.projectId,
      })
    ).slug;
  });
  afterAll(async () => {
    await h.close();
  });

  const home = async (person: Person) => (await h.run<Whoami>("whoami", person, {})).home;
  const choose = (person: Person, home_view: unknown) =>
    h.run<{ home: Home }>("update-my-preferences", person, { home_view });
  const setDefault = (default_home_view: unknown) =>
    h.run("update-organization-settings", "admin", { default_home_view });

  it("is the Inbox until someone chooses, then the person's own choice over the organization's", async () => {
    expect(await home("requester")).toEqual({
      kind: "inbox",
      project_slug: null,
      view_id: null,
      from: "default",
    });
    await setDefault({ kind: "work" });
    expect(await home("requester")).toMatchObject({ kind: "work", from: "organization" });
    const project = { kind: "project", id: h.organization.projectId };
    expect((await choose("requester", project)).home).toEqual({
      kind: "project",
      project_slug: slug,
      view_id: null,
      from: "member",
    });
    expect((await h.run<Whoami>("whoami", "requester", {})).member.home_view).toEqual(project);
    // Another person still lands on the organization's default.
    expect(await home("reviewer")).toMatchObject({ kind: "work", from: "organization" });
    await choose("requester", null);
    expect(await home("requester")).toMatchObject({ kind: "work", from: "organization" });
    await setDefault(null);
    expect(await home("requester")).toMatchObject({ kind: "inbox", from: "default" });
  });

  it("lands on a view the person may read, and falls back quietly when it is gone or not theirs", async () => {
    const view = await h.run<{ id: string }>("create-view", "approver", {
      project_id: h.organization.projectId,
      name: "Mine",
      is_shared: false,
      definition: { sort: "created", direction: "desc", group: "none" },
    });
    expect((await choose("approver", { kind: "view", id: view.id })).home).toEqual({
      kind: "view",
      project_slug: slug,
      view_id: view.id,
      from: "member",
    });
    // A private view of someone else is refused to choose, and the organization's default of it
    // leads that person to the Inbox.
    await expect(choose("requester", { kind: "view", id: view.id })).rejects.toSatisfy((e) =>
      isServiceError(e, "refused"),
    );
    await h.run("update-my-preferences", "approver", { home_view: { kind: "view", id: view.id } });
    await h.run("delete-view", "approver", {
      project_id: h.organization.projectId,
      view_id: view.id,
    });
    expect(await home("approver")).toMatchObject({ kind: "inbox", from: "default" });
  });

  it("refuses a choice that names nothing, or a project or view where it is not needed", async () => {
    await expect(choose("requester", { kind: "project" })).rejects.toSatisfy((e) =>
      isServiceError(e, "invalid"),
    );
    await expect(
      choose("requester", { kind: "inbox", id: h.organization.projectId }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("marks My work's rows since the last look", async () => {
    const c = await h.submittedPurchase({ vendor: "Seen" });
    const read = () =>
      h.run<{ items: AssignmentListItem[]; seen_at: string | null }>(
        "list-assignments",
        "reviewer",
        { mine: true, sort: "due" },
      );
    const first = await read();
    const row = first.items.find((r) => r.case_id === c.id);
    expect(row?.changed_at).toBeDefined();
    const seen = await h.run<{ seen_at: string }>("mark-work-seen", "reviewer", {});
    const again = await read();
    expect(again.seen_at).toBe(seen.seen_at);
    const now = again.items.find((r) => r.case_id === c.id);
    expect(new Date(now?.changed_at ?? 0).getTime()).toBeLessThanOrEqual(
      new Date(seen.seen_at).getTime(),
    );
  });

  it("getting started ticks itself from the organization's rows", async () => {
    expect(await h.run("get-start-checklist", "admin", {})).toEqual({
      project_slug: slug,
      process: true,
      invited: true,
      case_started: true,
    });
    await expect(h.run("get-start-checklist", "requester", {})).rejects.toSatisfy((e) =>
      isServiceError(e, "not_permitted"),
    );
  });
});
