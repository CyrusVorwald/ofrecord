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
    expect(newCaseOffProject([group("purchasing", "purchase-request")])).toMatchObject({
      to: ".",
      mask: { params: { projectSlug: "purchasing" }, search: { process: "purchase-request" } },
    });
    const two = [group("purchasing", "purchase-request"), group("grants", "subaward")];
    expect(newCaseOffProject(two)).toEqual({ to: "/new" });
    rememberLastProcess("grants", "subaward");
    expect(newCaseOffProject(two)).toMatchObject({ mask: { params: { projectSlug: "grants" } } });
    // One no longer startable is not opened.
    expect(newCaseOffProject([two[0] as (typeof two)[number], group("other", "x")])).toEqual({
      to: "/new",
    });
  });
});
