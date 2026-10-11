import { describe, expect, it } from "vitest";
import { keyOf, projectKeys } from "./project-key";

const project = (id: string, name: string, slug: string) => ({ id, name, slug });

describe("keyOf", () => {
  it("takes the initials of several words and a single word's first three letters", () => {
    expect(keyOf("Purchasing")).toBe("PUR");
    expect(keyOf("Finance office")).toBe("FO");
    expect(keyOf("Subrecipient monitoring")).toBe("SM");
    expect(keyOf("Youth works grants office")).toBe("YWG");
    expect(keyOf("IT")).toBe("IT");
    expect(keyOf("--")).toBe("P");
  });
});

describe("projectKeys", () => {
  it("gives none to a reader who sees one Project", () => {
    expect(projectKeys([project("a", "Purchasing", "purchasing")]).size).toBe(0);
  });

  it("keys each of several, numbering a key already taken in slug order", () => {
    const keys = projectKeys([
      project("b", "Site maintenance", "site-maintenance"),
      project("a", "Subrecipient monitoring", "subrecipients"),
      project("c", "Purchasing", "purchasing"),
    ]);
    expect(keys.get("a")).toEqual({ key: "SM2", name: "Subrecipient monitoring" });
    expect(keys.get("b")).toEqual({ key: "SM", name: "Site maintenance" });
    expect(keys.get("c")).toEqual({ key: "PUR", name: "Purchasing" });
  });
});
