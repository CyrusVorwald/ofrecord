import { describe, expect, it } from "vitest";
import { people, session } from "@/testing/stories";
import { newCaseOffProject, newTitle, rememberLastProcess } from "./new-case";
import { remember } from "./remembered";

const ada = session();
const elsewhere = { ...ada, organization: { ...ada.organization, id: "another-organization" } };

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
    expect(newCaseOffProject([group("purchasing", "purchase-request")], ada)).toMatchObject({
      to: ".",
      mask: { params: { projectSlug: "purchasing" }, search: { process: "purchase-request" } },
    });
    const two = [group("purchasing", "purchase-request"), group("grants", "subaward")];
    expect(newCaseOffProject(two, ada)).toEqual({ to: "/new" });
    rememberLastProcess(ada, "grants", "subaward");
    expect(newCaseOffProject(two, ada)).toMatchObject({
      mask: { params: { projectSlug: "grants" } },
    });
    // Another Organization's last process is its own, and another person's theirs.
    expect(newCaseOffProject(two, elsewhere)).toEqual({ to: "/new" });
    expect(newCaseOffProject(two, session(people.sam))).toEqual({ to: "/new" });
    // One no longer startable is not opened.
    expect(newCaseOffProject([two[0] as (typeof two)[number], group("other", "x")], ada)).toEqual({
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
    remember(ada, "project", "grants");
    expect(newCaseOffProject(two, ada)).toMatchObject({
      to: ".",
      mask: { params: { projectSlug: "grants" }, search: {} },
    });
    remember(ada, "project", "purchasing");
    expect(newCaseOffProject(two, ada)).toMatchObject({
      mask: { params: { projectSlug: "purchasing" }, search: {} },
    });
    // A Project the reader may no longer start in, or none remembered, lists every one.
    remember(ada, "project", "archived");
    expect(newCaseOffProject(two, ada)).toEqual({ to: "/new" });
    localStorage.clear();
    expect(newCaseOffProject(two, ada)).toEqual({ to: "/new" });
    // The last process started still comes first.
    rememberLastProcess(ada, "purchasing", "travel");
    remember(ada, "project", "grants");
    expect(newCaseOffProject(two, ada)).toMatchObject({
      mask: { params: { projectSlug: "purchasing" }, search: { process: "travel" } },
    });
  });
});
