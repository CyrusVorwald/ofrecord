import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("the audit log", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it("lists the audit log for those who may read it, by kind, window, and page", async () => {
    type Listed = {
      items: { kind: string; subject_id: string | null }[];
      next_cursor: string | null;
    };
    const projects: string[] = [];
    const at: string[] = [];
    for (const name of ["Audit one", "Audit two", "Audit three"]) {
      h.clock.advance(1_000);
      at.push(h.clock.now().toISOString());
      projects.push((await h.run<{ id: string }>("create-project", "admin", { name })).id);
    }
    const list = (input: Record<string, unknown>) =>
      h.run<Listed>("list-audit-events", "admin", input);
    const subjects = (l: Listed) => l.items.map((e) => e.subject_id);
    const created = await list({ kind: "project.created", from: at[0] });
    expect(created.items.every((e) => e.kind === "project.created")).toBe(true);
    expect(subjects(created)).toEqual(projects);
    expect(subjects(await list({ kind: "role.granted", from: at[0] }))).toEqual([]);
    // From is inclusive, until exclusive.
    expect(subjects(await list({ kind: "project.created", from: at[0], until: at[1] }))).toEqual([
      projects[0],
    ]);
    const first = await list({ kind: "project.created", from: at[0], limit: 1 });
    expect(subjects(first)).toEqual([projects[0]]);
    expect(first.next_cursor).not.toBeNull();
    const second = await list({
      kind: "project.created",
      from: at[0],
      limit: 1,
      cursor: first.next_cursor,
    });
    expect(subjects(second)).toEqual([projects[1]]);
    await expect(h.run("list-audit-events", "requester", {})).rejects.toSatisfy((e) =>
      isServiceError(e, "not_permitted"),
    );
  });
});
