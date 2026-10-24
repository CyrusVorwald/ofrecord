import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * The projects list's counts (wave 7, SA-12; review S10): each project the reader can see, with
 * the open cases they can read, its processes not archived, and the members holding a role in it.
 */
describe.skipIf(!hasDatabase())("project counts", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });
  type Counts = {
    items: { project_id: string; open_cases: number; processes: number; people: number }[];
  };
  const countsOf = async (person: Parameters<Harness["run"]>[1]) =>
    (await h.run<Counts>("list-project-counts", person, {})).items.find(
      (c) => c.project_id === h.organization.projectId,
    );

  it("counts the open cases each reader can read, not the ones they cannot", async () => {
    const before = await countsOf("admin");
    expect(before).toEqual({
      project_id: h.organization.projectId,
      open_cases: 0,
      processes: 0,
      people: 3,
    });
    await h.installPurchaseRequest();
    // The requester's own case, and another requester's, which the first cannot read.
    await h.submittedPurchase({ vendor: "Alder" });
    const sam = await h.addMember("sam", "Sam Second");
    await h.startPurchase({ amount: "500", vendor: "Birch", by: sam });
    expect(await countsOf("admin")).toEqual({
      project_id: h.organization.projectId,
      open_cases: 2,
      processes: 1,
      people: 4,
    });
    expect((await countsOf("requester"))?.open_cases).toBe(1);
    expect((await countsOf(sam))?.open_cases).toBe(1);
  });
});
