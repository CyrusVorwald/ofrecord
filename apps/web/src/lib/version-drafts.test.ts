import type { ProcessDefinition } from "@ofrecord/schemas";
import { VERSION_DRAFT_MAX } from "@ofrecord/schemas/limits";
import { describe, expect, it } from "vitest";
import {
  draftChanged,
  draftIn,
  draftSubject,
  draftText,
  draftTooLong,
  keepsDraft,
  keptDraft,
  noteOf,
  saveExtras,
} from "./version-drafts";

const base: ProcessDefinition = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [],
  milestones: [],
};
const edited = { ...base, description: "Why" };

describe("version drafts", () => {
  it("are kept on their definition, at the place version", () => {
    expect(draftSubject("process", "p1")).toEqual({ process_id: "p1" });
    expect(draftSubject("form", "f1")).toEqual({ form_id: "f1" });
    expect(draftSubject("policy", "y1")).toEqual({ policy_id: "y1" });
    expect(keepsDraft([{ place: "version", body: "{}" }])).toBe(true);
    expect(
      keepsDraft([
        { place: "version", body: "" },
        { place: "intake", body: "{}" },
      ]),
    ).toBe(false);
  });

  it("read back what they keep, and read words of another kind as none", () => {
    const text = draftText({ base_version_id: "v1", value: edited }, base);
    expect(draftIn("process", text)).toEqual({ base_version_id: "v1", value: edited });
    expect(draftIn("form", text)).toBeNull();
    expect(draftIn("process", "not json")).toBeNull();
    expect(draftIn("process", "")).toBeNull();
  });

  it("keep the version a draft was restored from (AU-3)", () => {
    const restored = { base_version_id: "v3", value: edited, restored_from_version_id: "v1" };
    expect(draftIn("process", draftText(restored, base))).toEqual(restored);
  });

  it("keep why the version is published with the draft, and send it trimmed as its reason (AU-13)", () => {
    const kept = keptDraft("v3", edited, undefined, "Audit asked. ");
    expect(kept).toEqual({ base_version_id: "v3", value: edited, note: "Audit asked. " });
    const read = draftIn("process", draftText(kept, base));
    expect(noteOf(read)).toBe("Audit asked. ");
    expect(noteOf(null)).toBe("");
    expect(saveExtras("v1", " Audit asked. ")).toEqual({
      restored_from_version_id: "v1",
      reason: "Audit asked.",
    });
    expect(saveExtras(undefined, "  ")).toEqual({});
    // A reason alone, the definition as it was, is kept too, so it survives a reload (review N10).
    expect(draftChanged(structuredClone(base), base, " ")).toBe(false);
    expect(draftChanged(structuredClone(base), base, "Only why.")).toBe(true);
    expect(draftChanged(edited, base, "")).toBe(true);
    const alone = keptDraft("v3", structuredClone(base), undefined, "Only why.");
    expect(noteOf(draftIn("process", draftText(alone, base)))).toBe("Only why.");
  });

  it("keep nothing once the draft equals what it was edited from, and say when one is too long", () => {
    expect(draftText({ base_version_id: "v1", value: structuredClone(base) }, base)).toBe("");
    expect(draftTooLong("x".repeat(VERSION_DRAFT_MAX + 1))).toBe(true);
    expect(draftTooLong("x")).toBe(false);
  });
});
