import type { PageDoc } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { type Brief, briefSections, briefStatus } from "./brief";

const ref = (id: string) => ({
  id: `r-${id}`,
  target_kind: "context_item" as const,
  target_id: id,
  target_version: null,
  target_block_id: null,
  target_start: null,
  target_end: null,
  quote: null,
  label: `Item ${id}`,
});

describe("briefSections", () => {
  it("reads each heading's cited lines, and a section that says nothing was recorded as empty", () => {
    const doc: PageDoc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Needs" }] },
        {
          type: "bulletList",
          attrs: {},
          content: [
            {
              type: "listItem",
              attrs: { id: "l1" },
              content: [
                {
                  type: "paragraph",
                  attrs: {},
                  content: [
                    { type: "text", text: "A second quote." },
                    { type: "text", text: " " },
                    { type: "reference", attrs: ref("a") },
                  ],
                },
              ],
            },
          ],
        },
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Conflicts" }] },
        { type: "paragraph", attrs: {}, content: [{ type: "text", text: "Nothing recorded." }] },
      ],
    };
    expect(briefSections(doc)).toEqual([
      { heading: "Needs", lines: [{ key: "l1", text: "A second quote.", refs: [ref("a")] }] },
      { heading: "Conflicts", lines: [] },
    ]);
  });
});

describe("briefStatus", () => {
  const brief = { stale: false, trigger: "transcript", made_at: "2026-10-20T14:02:00Z" } as Brief;
  it("says drafting, none yet, stale, or when and why it was made", () => {
    expect(briefStatus(null, true)).toBe("Drafting. The assistant is reading the case.");
    expect(briefStatus(null, false)).toContain("Only you see it until you save it.");
    expect(briefStatus({ ...brief, stale: true }, false)).toBe(
      "Something it read has changed since this brief.",
    );
    expect(briefStatus(brief, false)).toBe(
      "Drafted by the assistant for you when a meeting's transcript arrived, 20 October 2026, 14:02 UTC. Only you can see it.",
    );
  });
});
