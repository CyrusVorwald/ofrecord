import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { purchaseRequestTemplate } from "../templates/purchase-request.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

type Listed = {
  items: { id: string; project_id: string; name: string }[];
  next_cursor: string | null;
};

/**
 * `list-organization-processes` (docs/api-surface.md): the processes of every Project the caller
 * reads in one read, which My work's Process filter offers.
 */
describe.skipIf(!hasDatabase())("list-organization-processes", () => {
  let h: Harness;
  let here: string;
  let there: string;
  let elsewhere: string;
  let objectThere: string;

  beforeAll(async () => {
    h = await createHarness();
    here = (await h.installPurchaseRequest()).processId;
    elsewhere = (await h.run<{ id: string }>("create-project", "admin", { name: "Elsewhere" })).id;
    const enabled = await h.enable("purchase-request", elsewhere);
    there = enabled.process.id;
    objectThere = enabled.object_id;
  });
  afterAll(async () => {
    await h?.close();
  });

  it("lists the processes of every project the caller reads, each with its project", async () => {
    const all = await h.run<Listed>("list-organization-processes", "admin", {});
    expect(all.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: here, project_id: h.organization.projectId }),
        expect.objectContaining({ id: there, project_id: elsewhere }),
      ]),
    );
  });

  it("gives each its current version's one line, and none before a version", async () => {
    const all = await h.run<{ items: { id: string; description: string | null }[] }>(
      "list-organization-processes",
      "admin",
      {},
    );
    expect(all.items.find((p) => p.id === here)?.description).toBe(
      purchaseRequestTemplate.description,
    );
    const bare = await h.run<{ id: string }>("create-process", "admin", {
      project_id: elsewhere,
      object_id: objectThere,
      name: "Bare",
      slug: `bare-${Date.now()}`,
    });
    const again = await h.run<{ items: { id: string; description: string | null }[] }>(
      "list-organization-processes",
      "admin",
      {},
    );
    expect(again.items.find((p) => p.id === bare.id)?.description).toBeNull();
  });

  it("leaves out the processes of a project the caller cannot read", async () => {
    const theirs = await h.run<Listed>("list-organization-processes", "requester", {});
    expect(theirs.items.map((p) => p.id)).toContain(here);
    expect(theirs.items.map((p) => p.id)).not.toContain(there);
  });

  it("pages by id", async () => {
    const first = await h.run<Listed>("list-organization-processes", "admin", { limit: 1 });
    expect(first.items).toHaveLength(1);
    const next = await h.run<Listed>("list-organization-processes", "admin", {
      limit: 1,
      cursor: first.next_cursor,
    });
    expect(next.items[0]?.id).not.toBe(first.items[0]?.id);
  });
});
