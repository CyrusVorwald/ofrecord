import type { AssignmentListItem, WorkSignals } from "@ofrecord/schemas";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";
import { ensureRole } from "../testing/index.ts";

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

  it("keeps single-key shortcuts on until the person turns them off, for them alone (KB-7)", async () => {
    type Keys = { member: { single_key_shortcuts: boolean } };
    const keysOf = async (person: Person) =>
      (await h.run<Keys>("whoami", person, {})).member.single_key_shortcuts;
    expect(await keysOf("reviewer")).toBe(true);
    const off = await h.run<{ single_key_shortcuts: boolean; home: Home }>(
      "update-my-preferences",
      "reviewer",
      { single_key_shortcuts: false },
    );
    expect(off.single_key_shortcuts).toBe(false);
    expect(await keysOf("reviewer")).toBe(false);
    expect(await keysOf("approver")).toBe(true);
    // Choosing a home view leaves the keys as they are.
    await choose("reviewer", { kind: "work" });
    expect(await keysOf("reviewer")).toBe(false);
    await h.run("update-my-preferences", "reviewer", {
      single_key_shortcuts: true,
      home_view: null,
    });
    expect(await keysOf("reviewer")).toBe(true);
  });

  it("keeps a person's time format and theme, 24-hour and their system's until they choose, for them alone (D-14)", async () => {
    type Own = { member: { time_format: string; theme: string } };
    const own = async (person: Person) => (await h.run<Own>("whoami", person, {})).member;
    expect(await own("reviewer")).toMatchObject({ time_format: "24h", theme: "system" });
    const set = await h.run<{ time_format: string; theme: string }>(
      "update-my-preferences",
      "reviewer",
      { time_format: "12h", theme: "dark" },
    );
    expect(set).toMatchObject({ time_format: "12h", theme: "dark" });
    expect(await own("reviewer")).toMatchObject({ time_format: "12h", theme: "dark" });
    expect(await own("approver")).toMatchObject({ time_format: "24h", theme: "system" });
    // One changes alone; a value the product does not know is refused.
    await h.run("update-my-preferences", "reviewer", { theme: "light" });
    expect(await own("reviewer")).toMatchObject({ time_format: "12h", theme: "light" });
    await expect(h.run("update-my-preferences", "reviewer", { theme: "sepia" })).rejects.toThrow();
    await h.run("update-my-preferences", "reviewer", { time_format: "24h", theme: "system" });
  });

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

  it("marks My work's rows since the last look: a notice after it changes a row, before it not", async () => {
    const c = await h.submittedPurchase({ vendor: "Seen" });
    const rowOf = async () => {
      const row = (
        await h.run<{ items: AssignmentListItem[] }>("list-assignments", "reviewer", {
          mine: true,
          case_id: c.id,
        })
      ).items.find((r) => r.requirement_id === "budget");
      const { signals } = await h.run<{ signals: Record<string, WorkSignals> }>(
        "list-work-signals",
        "reviewer",
        { assignment_ids: row ? [row.id] : [] },
      );
      return row && signals[row.id];
    };
    const first = await h.run<{ seen_at: string; previous: string | null }>(
      "mark-work-seen",
      "reviewer",
      {},
    );
    expect(new Date((await rowOf())?.changed_at ?? 0).getTime()).toBeLessThanOrEqual(
      new Date(first.seen_at).getTime(),
    );
    h.clock.advance(60_000);
    // A mention after the look reaches the reviewer: the row has changed since.
    await h.run("create-comment", "requester", {
      case_id: c.id,
      body: `${mentionMarkdown(h.people.reviewer.displayName, h.people.reviewer.id)} is this right?`,
    });
    await h.drain();
    expect(new Date((await rowOf())?.changed_at ?? 0).getTime()).toBeGreaterThan(
      new Date(first.seen_at).getTime(),
    );
    // The next look answers the one before it, which this visit's marks are against.
    const second = await h.run<{ previous: string | null }>("mark-work-seen", "reviewer", {});
    expect(second.previous).toBe(first.seen_at);
  });

  it("falls back from an archived project, and refuses an organization default not everyone can open", async () => {
    const other = await h.run<{ id: string; slug: string }>("create-project", "admin", {
      name: "Annex works",
    });
    // No member but the admin holds a role in it, so as the organization's default it is refused.
    await expect(setDefault({ kind: "project", id: other.id })).rejects.toSatisfy((e) =>
      isServiceError(e, "refused"),
    );
    const view = await h.run<{ id: string }>("create-view", "admin", {
      project_id: h.organization.projectId,
      name: "Admin only",
      is_shared: false,
      definition: { sort: "created", direction: "desc", group: "none" },
    });
    await expect(setDefault({ kind: "view", id: view.id })).rejects.toSatisfy((e) =>
      isServiceError(e, "refused"),
    );
    // The admin's own choice of it lands there until it is archived, then on the Inbox.
    await choose("admin", { kind: "project", id: other.id });
    expect(await home("admin")).toMatchObject({ kind: "project", project_slug: other.slug });
    await h.run("archive-project", "admin", { project_id: other.id });
    expect(await home("admin")).toMatchObject({ kind: "inbox", from: "default" });
    await choose("admin", null);
  });

  it("counts the members an organization default would leave out, one as one", async () => {
    const annex = await h.run<{ id: string }>("create-project", "admin", { name: "Annex two" });
    const scope = { organizationId: h.organization.organizationId, actorId: h.people.admin.id };
    const reader = await h.sql("admin", (tx) =>
      ensureRole(tx, scope, "Annex reader", ["project.read"]),
    );
    for (const person of ["requester", "reviewer"] as const)
      await h.run("grant-role", "admin", {
        member_id: h.people[person].memberId,
        role_id: reader,
        project_id: annex.id,
      });
    // Only the approver cannot open it now.
    await expect(setDefault({ kind: "project", id: annex.id })).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "refused") &&
        e.message ===
          "1 member cannot open that project, so they would land on the Inbox. Choose one everyone can open.",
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
