import type { ProcessDefinition } from "@ofrecord/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAllDrafts, clearDraft, hasDraft, loadDraft, storeDraft } from "./process-drafts";
import type { Session } from "./session";

const reader = (organization: string, actor: string) =>
  ({ organization: { id: organization }, actor: { id: actor } }) as Session;
const ada = reader("org-1", "ada");
const base: ProcessDefinition = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [],
  milestones: [],
};
const draft = { base_version_id: "v1", definition: { ...base, description: "Why" } };

describe("process drafts", () => {
  afterEach(() => localStorage.clear());

  it("are kept per organization, actor, and process", () => {
    storeDraft(ada, "p1", draft, base);
    expect(localStorage.getItem("ofrecord:process-draft:org-1:ada:p1")).toBe(JSON.stringify(draft));
    expect(loadDraft(ada, "p1")).toEqual(draft);
    expect(hasDraft(ada, "p1")).toBe(true);
    expect(loadDraft(ada, "p2")).toBeNull();
    expect(loadDraft(reader("org-1", "sam"), "p1")).toBeNull();
    expect(loadDraft(reader("org-2", "ada"), "p1")).toBeNull();
    clearDraft(ada, "p1");
    expect(hasDraft(ada, "p1")).toBe(false);
  });

  it("read a value that is not a draft as none, and leave it", () => {
    for (const value of [
      "{",
      "null",
      '"text"',
      '{"base_version_id":"v1"}',
      '{"definition":{"name":"Kept before a change of shape"}}',
    ]) {
      localStorage.setItem("ofrecord:process-draft:org-1:ada:p1", value);
      expect(hasDraft(ada, "p1")).toBe(false);
      expect(loadDraft(ada, "p1")).toBeNull();
      expect(localStorage.getItem("ofrecord:process-draft:org-1:ada:p1")).toBe(value);
    }
  });

  it("are lost, and nothing breaks, where storage is blocked or full", () => {
    const blocked = () => {
      throw new DOMException("Blocked", "SecurityError");
    };
    localStorage.setItem("ofrecord:process-draft:org-1:ada:p1", JSON.stringify(draft));
    for (const method of ["getItem", "setItem", "removeItem"] as const)
      vi.spyOn(Storage.prototype, method).mockImplementation(blocked);
    try {
      storeDraft(ada, "p1", draft, base);
      expect(loadDraft(ada, "p1")).toBeNull();
      expect(hasDraft(ada, "p1")).toBe(false);
      clearDraft(ada, "p1");
      clearAllDrafts();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("are cleared once the draft equals what it was edited from", () => {
    storeDraft(ada, "p1", draft, base);
    storeDraft(ada, "p1", { ...draft, definition: { ...base } }, base);
    expect(hasDraft(ada, "p1")).toBe(false);
  });

  it("are all cleared at sign-out, and nothing else is", () => {
    storeDraft(ada, "p1", draft, base);
    storeDraft(reader("org-2", "sam"), "p9", draft, base);
    localStorage.setItem("theme", "dark");
    clearAllDrafts();
    expect(Object.keys(localStorage)).toEqual(["theme"]);
  });
});
