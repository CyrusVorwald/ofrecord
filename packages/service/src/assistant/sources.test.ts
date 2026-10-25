import { describe, expect, it } from "vitest";
import { authorOf, contextSource, outsideChannels } from "./sources.ts";

/** What the assistant may cite, as the model reads it (ADR 0013, section 8). Pure. */
describe("the assistant's sources", () => {
  it("reads text on these channels as written outside the organization", () => {
    expect(outsideChannels).toEqual(["email", "fac"]);
  });

  it("counts an author the reader cannot see as outside", () => {
    expect(authorOf(undefined)).toEqual({ name: "someone", outside: true });
    expect(authorOf({ display_name: "Riley Requester", kind: "member" })).toEqual({
      name: "Riley Requester",
      outside: false,
    });
    expect(authorOf({ display_name: "Dana Pike", kind: "external_participant" }).outside).toBe(
      true,
    );
  });

  it("says only its title can be read when a context item has no text and no excerpt", () => {
    const ref = { caseId: "c1", projectId: "p1", number: 12, title: "Laptops" };
    const item = {
      id: "i1",
      source: "teams",
      title: "Quote thread",
      excerpt: null,
      author: { name: "Sam Vendor" },
    };
    expect(contextSource(item, ref, null).text).toBe("Only its title can be read.");
    expect(contextSource(item, ref, "").text).toBe("Only its title can be read.");
    expect(contextSource({ ...item, excerpt: "Second quote by Friday." }, ref, null).text).toBe(
      "Second quote by Friday.",
    );
  });
});
