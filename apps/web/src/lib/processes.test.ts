import type { ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { formsOpenedWith } from "./processes";
import type { FormRow } from "./tables";

const form = (id: string, slug: string, projectId: string | null = "p"): FormRow => ({
  id,
  project_id: projectId,
  name: slug,
  slug,
  current_version_id: null,
  archived_at: null,
  archived_by_actor_id: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
});
const forms = [
  form("intake", "purchase-request"),
  form("checked", "vendor-form"),
  form("organization-vendor", "vendor-form", null),
  form("kept-only", "site-visit"),
  form("unused", "unused"),
];
const current: ProcessDefinition = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [],
  milestones: [],
  forms: [{ form: "vendor-form", checks: [] }],
};

describe("the forms a process's editor reads before it shows", () => {
  it("reads the current version's intake form and forms with Checks, the project's own first", () => {
    expect(formsOpenedWith(forms, undefined, current).map((f) => f.id)).toEqual([
      "intake",
      "checked",
    ]);
  });

  it("reads the forms the reader's kept draft names, which the editor opens with", () => {
    const kept: ProcessDefinition = { ...current, forms: [{ form: "site-visit", checks: [] }] };
    const body = JSON.stringify({ base_version_id: null, value: kept });
    expect(formsOpenedWith(forms, body, current).map((f) => f.id)).toEqual(["intake", "kept-only"]);
  });

  it("reads none for a process with no version and nothing kept", () => {
    expect(formsOpenedWith(forms, undefined, undefined)).toEqual([]);
  });
});
