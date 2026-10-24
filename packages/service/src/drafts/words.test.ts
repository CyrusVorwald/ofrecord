import { describe, expect, it } from "vitest";
import { draftWords } from "./words.ts";

describe("draftWords", () => {
  const subject = (fields: Partial<{ label: string; requirement_name: string | null }> = {}) => ({
    label: "Laptops for the field team",
    requirement_name: null,
    ...fields,
  });

  it("names what sending makes, and the act on its button", () => {
    expect(
      draftWords({
        operation: "create-page",
        input: { title: " Case brief, 7 October 2026 " },
        subject: subject(),
      }),
    ).toEqual({ title: "New page: Case brief, 7 October 2026", act: "Create page" });
    expect(
      draftWords({
        operation: "decide",
        input: {},
        subject: subject({ requirement_name: "Approval" }),
      }),
    ).toEqual({ title: "Decision on Approval", act: "Decide" });
    expect(draftWords({ operation: "create-comment", input: {}, subject: subject() })).toEqual({
      title: "New comment",
      act: "Post comment",
    });
    expect(
      draftWords({
        operation: "update-record",
        input: { values: { vendor: "x" } },
        subject: subject({ label: "Northwind Traders" }),
      }),
    ).toEqual({ title: "Changes to Northwind Traders", act: "Update" });
    expect(draftWords({ operation: "create-share", input: {}, subject: null })).toEqual({
      title: "Draft",
      act: "Send",
    });
  });
});
