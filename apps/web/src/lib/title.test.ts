import { describe, expect, it } from "vitest";
import { crumbPath, inboxTitle, pageTitle } from "./title";

describe("pageTitle", () => {
  it("names the page by its last crumb, as Linear names a page", () => {
    expect(pageTitle([{ label: "My work" }])).toBe("My work");
    expect(pageTitle([{ label: "Purchasing" }, { label: "Cases" }, { label: "New case" }])).toBe(
      "New case",
    );
  });

  it("names a container's page by both, as Linear's team pages", () => {
    expect(pageTitle([{ label: "Purchasing" }, { label: "Cases" }])).toBe("Purchasing › Cases");
  });

  it("takes the page's own title first", () => {
    expect(pageTitle([{ label: "Settings" }, { label: "Members" }], "Members")).toBe("Members");
    expect(pageTitle([{ label: "Purchasing" }, { label: "Cases" }], "Case 9 Pinecrest")).toBe(
      "Case 9 Pinecrest",
    );
  });

  it("is OfRecord with nothing to name it by", () => {
    expect(pageTitle([])).toBe("OfRecord");
  });
});

describe("inboxTitle", () => {
  it("counts the unread groups, 99+ past 99, and none at none", () => {
    expect(inboxTitle(undefined)).toBe("Inbox");
    expect(inboxTitle(0)).toBe("Inbox");
    expect(inboxTitle(24)).toBe("Inbox (24)");
    expect(inboxTitle(140)).toBe("Inbox (99+)");
  });
});

it("joins places with Linear's separator", () => {
  expect(crumbPath("Case 9", "Minutes")).toBe("Case 9 › Minutes");
});
