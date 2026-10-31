import { purchaseRequest } from "@ofrecord/engine/fixtures/purchase-request";
import { describe, expect, it } from "vitest";
import { type Reader, usesIn } from "./attribute-uses.ts";

/**
 * What uses an attribute, as the caller may see it (wave 7, review S2): a use in a process or a form
 * the caller cannot read is counted and never named, so neither its name nor its project's leaves.
 */
describe("usesIn", () => {
  const reader = (id: string, project: string, form?: Reader["form"]): Reader => ({
    id,
    name: `Purchase request ${id}`,
    project_name: project,
    definition: purchaseRequest,
    form,
  });
  const readers = [
    reader("seen", "Grants", { id: "form-seen", name: "Intake", sets: new Set(["amount"]) }),
    reader("unseen", "Hidden", { id: "form-unseen", name: "Secret", sets: new Set(["amount"]) }),
  ];

  it("names what the caller sees and counts the rest", () => {
    const uses = usesIn(readers, new Set(["seen", "form-seen"]), "amount", true);
    expect(uses.processes.map((p) => p.name)).toEqual(["Purchase request seen"]);
    expect(uses.forms).toEqual([{ name: "Intake", project_name: "Grants" }]);
    expect(uses.hidden).toBe(2);
    expect(JSON.stringify(uses)).not.toContain("Hidden");
    expect(JSON.stringify(uses)).not.toContain("Secret");
  });

  it("hides nothing from a caller who sees every use", () => {
    const all = new Set(["seen", "unseen", "form-seen", "form-unseen"]);
    expect(usesIn(readers, all, "amount", true).hidden).toBe(0);
  });

  it("finds no use of an attribute nothing names", () => {
    expect(usesIn(readers, new Set(), "nothing_names_this", true)).toEqual({
      processes: [],
      forms: [],
      hidden: 0,
    });
  });
});
