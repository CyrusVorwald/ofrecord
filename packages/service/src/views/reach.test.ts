import type { ViewRow } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * Whom a View reaches beyond its owner (wave 7, records-lists part 3, review B1): the other people
 * who favorite or subscribe to it, each once, and the pages it is pinned on, which the confirmation
 * names before it is made private or deleted. Only whoever may change it asks.
 */
const definition = { sort: "updated", direction: "desc", group: "none" };

describe.skipIf(!hasDatabase())("get-view-reach", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let shared: ViewRow;

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId, processId } = await h.installPurchaseRequest());
    shared = await h.run<ViewRow>("create-view", "admin", {
      project_id: projectId,
      name: "Team overdue",
      definition: { ...definition, filter: { field: "overdue", op: "is", value: true } },
      is_shared: true,
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  const reach = (person: "admin" | "requester" | "reviewer") =>
    h.run<{ people: number; pages: number }>("get-view-reach", person, {
      project_id: projectId,
      view_id: shared.id,
    });

  it("counts each other person once, whether they favorite it, subscribe, or both, and its pages", async () => {
    expect(await reach("admin")).toEqual({ people: 0, pages: 0 });
    const of = { project_id: projectId, view_id: shared.id };
    await h.run("favorite-view", "requester", of);
    await h.run("subscribe-view", "requester", of);
    await h.run("subscribe-view", "reviewer", of);
    // The asker's own follow is not someone else's loss.
    await h.run("favorite-view", "admin", of);
    await h.run("pin-view", "admin", { ...of, process_id: processId });
    expect(await reach("admin")).toEqual({ people: 2, pages: 1 });
  });

  it("is refused to a reader who may not change the View", async () => {
    const refused = await reach("requester").catch((error: unknown) => error);
    expect(isServiceError(refused) && refused.code).toBe("not_permitted");
  });
});
