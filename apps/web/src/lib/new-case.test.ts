import { describe, expect, it } from "vitest";
import { newCaseOffProject, newTitle, rememberLastProcess } from "./new-case";

describe("New case", () => {
  it("is titled by what it makes, an acronym kept as written", () => {
    expect(newTitle("Purchase request")).toBe("New purchase request");
    expect(newTitle("FEMA reimbursement")).toBe("New FEMA reimbursement");
  });

  it("opens off a Project on the one process, else on the last one still startable, else lists them", () => {
    const group = (project: string, ...processes: string[]) => ({
      project: { slug: project },
      processes: processes.map((slug) => ({ slug })),
    });
    localStorage.clear();
    expect(
      newCaseOffProject([group("purchasing", "purchase-request")], { organizationId: "o1" }),
    ).toMatchObject({
      to: ".",
      mask: { params: { projectSlug: "purchasing" }, search: { process: "purchase-request" } },
    });
    const two = [group("purchasing", "purchase-request"), group("grants", "subaward")];
    expect(newCaseOffProject(two, { organizationId: "o1" })).toEqual({ to: "/new" });
    rememberLastProcess("o1", "grants", "subaward");
    expect(newCaseOffProject(two, { organizationId: "o1" })).toMatchObject({
      mask: { params: { projectSlug: "grants" } },
    });
    // Another Organization's last process is its own.
    expect(newCaseOffProject(two, { organizationId: "o2" })).toEqual({ to: "/new" });
    // One no longer startable is not opened.
    expect(
      newCaseOffProject([two[0] as (typeof two)[number], group("other", "x")], {
        organizationId: "o1",
      }),
    ).toEqual({
      to: "/new",
    });
  });

  it("opens off a Project, with no last process, in the Project last shown while one starts there (SC-4)", () => {
    localStorage.clear();
    const group = (id: string, ...processes: string[]) => ({
      project: { id, slug: id },
      processes: processes.map((slug) => ({ slug })),
    });
    const two = [group("purchasing", "purchase-request", "travel"), group("grants", "subaward")];
    // Its form when it has one process; the choice of its processes when it has several.
    expect(newCaseOffProject(two, { organizationId: "o1", lastProject: "grants" })).toMatchObject({
      to: ".",
      mask: { params: { projectSlug: "grants" }, search: {} },
    });
    expect(
      newCaseOffProject(two, { organizationId: "o1", lastProject: "purchasing" }),
    ).toMatchObject({
      mask: { params: { projectSlug: "purchasing" }, search: {} },
    });
    // A Project the reader may no longer start in, or none remembered, lists every one.
    expect(newCaseOffProject(two, { organizationId: "o1", lastProject: "archived" })).toEqual({
      to: "/new",
    });
    expect(newCaseOffProject(two, { organizationId: "o1" })).toEqual({ to: "/new" });
    // The last process started still comes first.
    rememberLastProcess("o1", "purchasing", "travel");
    expect(newCaseOffProject(two, { organizationId: "o1", lastProject: "grants" })).toMatchObject({
      mask: { params: { projectSlug: "purchasing" }, search: { process: "travel" } },
    });
  });
});
