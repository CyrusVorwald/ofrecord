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
  const now = new Date("2026-10-20T16:30:00Z");
  const at = { here: false, drafting: null, stopped: null, now };
  const person = (started_at: string) =>
    ({ trigger: "person", follow_id: "t1", started_at }) as const;
  it("says drafting, none yet, stale, or when and why it was made", () => {
    expect(briefStatus(null, { ...at, here: true })).toBe(
      "Drafting. The assistant is reading the case.",
    );
    expect(briefStatus(null, at)).toContain("Only you see it until you save it.");
    expect(briefStatus({ ...brief, stale: true }, at)).toBe(
      "Something it read has changed since this brief.",
    );
    expect(briefStatus(brief, at)).toBe(
      "Drafted by the assistant for you when a meeting's transcript arrived, 20 October 2026, 14:02 UTC. Only you can see it.",
    );
  });

  it("says who started a draft followed from elsewhere, when, and that it stopped", () => {
    const today = person("2026-10-20T14:02:00Z");
    expect(briefStatus(null, { ...at, drafting: today })).toBe(
      "Drafting at your request, started at 14:02. The assistant is reading the case.",
    );
    expect(briefStatus(brief, { ...at, drafting: person("2026-10-19T23:58:00Z") })).toBe(
      "Drafting at your request, started on 19 October 2026 at 23:58 UTC. The assistant is reading the case.",
    );
    expect(briefStatus(null, { ...at, drafting: { trigger: "transcript" } })).toBe(
      "Being drafted for you after a meeting's transcript arrived. It shows here once it is done.",
    );
    // A followed draft that came back lost says so, with its time where it is known.
    expect(
      briefStatus(null, { ...at, drafting: today, stopped: { startedAt: today.started_at } }),
    ).toBe("The draft started at 14:02 stopped before it finished.");
    expect(briefStatus(null, { ...at, stopped: { startedAt: "2026-10-19T23:58:00Z" } })).toBe(
      "The draft started on 19 October 2026 at 23:58 UTC stopped before it finished.",
    );
    expect(briefStatus(brief, { ...at, stopped: { startedAt: null } })).toBe(
      "The draft stopped before it finished.",
    );
    // This tab's own draft says so, whatever the server reads back about it.
    expect(briefStatus(null, { ...at, here: true, drafting: today })).toBe(
      "Drafting. The assistant is reading the case.",
    );
  });
});
