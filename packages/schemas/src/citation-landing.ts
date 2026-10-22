/**
 * Where a citation opens, one map for every surface that draws one (ADR 0016, section 2): Ask's
 * sources, the brief's "Why is this here", a page's references, a reason's and a comment's
 * citations, and search hits. The server works out the landing as it resolves a target, under the
 * reader's own session, and sends the link with it, as Linear keeps `href` on a mention node; the
 * web draws the link and never maps a kind to a place itself.
 */

/** The case page's tabs a citation can open, absent for the requirements. */
type LandingTab = "evidence" | "context" | "history";

export type Landing =
  | {
      to: "case";
      project_slug: string;
      case_id: string;
      tab?: LandingTab;
      /** The requirement opened, by its id in the definition. */
      requirement?: string;
      /** The evidence item whose document opens. */
      file?: string;
    }
  | {
      to: "meeting";
      project_slug: string;
      case_id: string;
      meeting_id: string;
      /** The transcript segment the meeting opens at. */
      segment: string;
    }
  | { to: "page"; project_slug: string; case_id: string; page_id: string }
  | { to: "policy"; project_slug: string; policy_slug: string; version: number }
  | { to: "record"; project_slug: string; object_slug: string; record_id: string };

/**
 * A value as one segment or query value of a landing: every character outside LANDING_HREF's class
 * percent-encoded, as RFC 3986 reserves `!'()*` and the class refuses `~` (URLSearchParams would
 * write a space as `+`, which it refuses too).
 */
const seg = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*~]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

const query = (pairs: [string, string | undefined][]) => {
  const kept = pairs.filter((p): p is [string, string] => p[1] !== undefined);
  return kept.length === 0 ? "" : `?${kept.map(([k, v]) => `${k}=${seg(v)}`).join("&")}`;
};

/** The app path a landing opens, as the web's routes name it. */
export function landingHref(l: Landing): string {
  const project = `/projects/${seg(l.project_slug)}`;
  switch (l.to) {
    case "case":
      return `${project}/cases/${seg(l.case_id)}${query([
        ["tab", l.tab],
        ["requirement", l.requirement],
        ["file", l.file],
      ])}`;
    case "meeting":
      return `${project}/cases/${seg(l.case_id)}/meetings/${seg(l.meeting_id)}${query([["segment", l.segment]])}`;
    case "page":
      return `${project}/cases/${seg(l.case_id)}/pages/${seg(l.page_id)}`;
    case "policy":
      return `${project}/policies/${seg(l.policy_slug)}/versions/${l.version}`;
    case "record":
      return `${project}/objects/${seg(l.object_slug)}/records/${seg(l.record_id)}`;
  }
}

/** An app path a citation may carry: one of OfRecord's own, never another origin. */
export const LANDING_HREF = /^\/projects\/[A-Za-z0-9/_?=&%.-]+$/;
