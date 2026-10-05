import type { FormSchema, ProcessDefinition } from "@ofrecord/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAllDrafts, clearDraft, hasDraft, loadDraft, storeDraft } from "./drafts";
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
const draft = { base_version_id: "v1", value: { ...base, description: "Why" } };
const form: FormSchema = {
  schemaVersion: 1,
  fields: [{ slug: "reason", label: "Reason", type: "text" }],
};
const formDraft = {
  base_version_id: null,
  value: { ...form, fields: [{ slug: "why", label: "Why", type: "text" as const }] },
};

describe("drafts", () => {
  afterEach(() => localStorage.clear());

  it("are kept per kind, organization, actor, and what they edit", () => {
    storeDraft(ada, "process", "p1", draft, base);
    expect(localStorage.getItem("ofrecord:draft:process:org-1:ada:p1")).toBe(JSON.stringify(draft));
    expect(loadDraft(ada, "process", "p1")).toEqual(draft);
    expect(hasDraft(ada, "process", "p1")).toBe(true);
    expect(loadDraft(ada, "process", "p2")).toBeNull();
    expect(loadDraft(reader("org-1", "sam"), "process", "p1")).toBeNull();
    expect(loadDraft(reader("org-2", "ada"), "process", "p1")).toBeNull();
    storeDraft(ada, "form", "p1", formDraft, form);
    expect(loadDraft(ada, "form", "p1")).toEqual(formDraft);
    clearDraft(ada, "process", "p1");
    expect(hasDraft(ada, "process", "p1")).toBe(false);
    expect(hasDraft(ada, "form", "p1")).toBe(true);
  });

  it("read a value that is not a draft of its kind as none, and leave it", () => {
    for (const value of [
      "{",
      "null",
      '"text"',
      '{"base_version_id":"v1"}',
      '{"value":{"name":"Kept before a change of shape"}}',
      JSON.stringify(formDraft),
    ]) {
      localStorage.setItem("ofrecord:draft:process:org-1:ada:p1", value);
      expect(hasDraft(ada, "process", "p1")).toBe(false);
      expect(loadDraft(ada, "process", "p1")).toBeNull();
      expect(localStorage.getItem("ofrecord:draft:process:org-1:ada:p1")).toBe(value);
    }
    localStorage.setItem("ofrecord:draft:form:org-1:ada:f1", JSON.stringify(draft));
    expect(loadDraft(ada, "form", "f1")).toBeNull();
  });

  it("are lost, and nothing breaks, where storage is blocked or full", () => {
    const blocked = () => {
      throw new DOMException("Blocked", "SecurityError");
    };
    storeDraft(ada, "form", "f1", formDraft, form);
    for (const method of ["getItem", "setItem", "removeItem"] as const)
      vi.spyOn(Storage.prototype, method).mockImplementation(blocked);
    try {
      storeDraft(ada, "form", "f1", formDraft, form);
      expect(loadDraft(ada, "form", "f1")).toBeNull();
      expect(hasDraft(ada, "form", "f1")).toBe(false);
      clearDraft(ada, "form", "f1");
      clearAllDrafts();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("are cleared once the draft equals what it was edited from", () => {
    storeDraft(ada, "form", "f1", formDraft, form);
    storeDraft(ada, "form", "f1", { ...formDraft, value: structuredClone(form) }, form);
    expect(hasDraft(ada, "form", "f1")).toBe(false);
  });

  it("are all cleared at sign-out, of both kinds and the old process key, and nothing else is", () => {
    storeDraft(ada, "process", "p1", draft, base);
    localStorage.setItem("ofrecord:process-draft:org-1:ada:p1", "{}");
    storeDraft(reader("org-2", "sam"), "form", "f9", formDraft, form);
    localStorage.setItem("theme", "dark");
    clearAllDrafts();
    expect(Object.keys(localStorage)).toEqual(["theme"]);
  });
});
