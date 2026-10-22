import { describe, expect, it } from "vitest";
import { homeRoute } from "./home";

describe("where / sends the reader (wave 7, OWN-1)", () => {
  const home = (
    kind: "inbox" | "work" | "project" | "view",
    slug: string | null = null,
    view: string | null = null,
  ) => ({ kind, project_slug: slug, view_id: view, from: "member" }) as const;
  it("goes to the Inbox, My work, a project's cases, or a view of them", () => {
    expect(homeRoute(home("inbox"))).toEqual({ to: "/inbox" });
    expect(homeRoute(home("work"))).toEqual({ to: "/work" });
    expect(homeRoute(home("project", "purchasing"))).toEqual({
      to: "/projects/$projectSlug/cases",
      params: { projectSlug: "purchasing" },
      search: {},
    });
    expect(homeRoute(home("view", "purchasing", "v1"))).toEqual({
      to: "/projects/$projectSlug/cases",
      params: { projectSlug: "purchasing" },
      search: { view: "v1" },
    });
  });
  it("falls to the Inbox when a project's slug is missing", () => {
    expect(homeRoute(home("project"))).toEqual({ to: "/inbox" });
  });
});
