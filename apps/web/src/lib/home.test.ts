import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { failure } from "../testing/fixtures";
import { ApiError, apiFetch } from "./api";
import { homeRoute } from "./home";
import { HOME_BOUND_MS, keys } from "./keys";
import { homeToFollow, type Session } from "./session";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  apiFetch: vi.fn(),
}));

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

describe("the home / follows (web-5c)", () => {
  const sessionWith = (home: Session["home"]): Session => ({
    actor: { id: "a", kind: "member", display_name: "Ada Approver" },
    organization: { id: "o", name: "Example", short_name: null, slug: "example", time_zone: null },
    member: null,
    home,
    channel: "web",
    permissions: { organization: [], projects: {} },
  });
  const inbox = { kind: "inbox", project_slug: null, view_id: null, from: "default" } as const;
  const work = { kind: "work", project_slug: null, view_id: null, from: "member" } as const;
  /** A client holding a session that points at the Inbox, read `age` ms ago. */
  const holding = (age: number) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = sessionWith(inbox);
    queryClient.setQueryData(keys.session(), cached, { updatedAt: Date.now() - age });
    return { queryClient, cached };
  };
  afterEach(() => vi.mocked(apiFetch).mockReset());

  it("reads a session older than its bound again and follows the home it answers now", async () => {
    vi.mocked(apiFetch).mockResolvedValue(sessionWith(work) as never);
    const { queryClient, cached } = holding(HOME_BOUND_MS + 1_000);
    expect(await homeToFollow(queryClient, cached)).toEqual(work);
    expect(vi.mocked(apiFetch)).toHaveBeenCalledWith("whoami", {}, expect.anything());
  });

  it("follows a session younger than its bound as it is, with no read", async () => {
    const { queryClient, cached } = holding(1_000);
    expect(await homeToFollow(queryClient, cached)).toEqual(inbox);
    expect(vi.mocked(apiFetch)).not.toHaveBeenCalled();
  });

  it("follows the home it holds when the read fails for any reason but the session's end", async () => {
    vi.mocked(apiFetch).mockRejectedValue(new TypeError("Failed to fetch"));
    const { queryClient, cached } = holding(HOME_BOUND_MS + 1_000);
    expect(await homeToFollow(queryClient, cached)).toEqual(inbox);
    const over = new ApiError(401, failure("not_signed_in", "Sign in again.") as never);
    vi.mocked(apiFetch).mockRejectedValue(over);
    const ended = holding(HOME_BOUND_MS + 1_000);
    await expect(homeToFollow(ended.queryClient, ended.cached)).rejects.toBe(over);
  });
});
