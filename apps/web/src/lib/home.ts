import type { Session } from "./session";

/**
 * Where `/` sends the reader (wave 7, OWN-1): the home the server resolved, their choice, else the
 * organization's default, else the Inbox, as a route the router redirects to before anything is
 * drawn.
 */
export function homeRoute(home: Session["home"]) {
  if (home.kind === "work") return { to: "/work" } as const;
  if ((home.kind === "project" || home.kind === "view") && home.project_slug)
    return {
      to: "/projects/$projectSlug/cases",
      params: { projectSlug: home.project_slug },
      search: home.kind === "view" && home.view_id ? { view: home.view_id } : {},
    } as const;
  return { to: "/inbox" } as const;
}
