/**
 * OfRecord's tab in Teams (ADR 0014, Boundary installs): where it opens, and its sign-in through
 * Teams single sign-on. Teams loads `/teams?host=teams&view=work` or `&view=inbox`, and an activity feed entry
 * opens it with the page it is about as the tab's `subPageId`; the tab then signs in with the token
 * Teams gives it and goes there, inside the frame.
 */
export type TabState =
  | { kind: "opening" }
  /** Loaded outside Teams: the tab says so and links to OfRecord. */
  | { kind: "outside" }
  /** Teams signed the person in, but no Member of OfRecord has signed in through that account. */
  | { kind: "unknown"; message: string }
  | { kind: "failed" };

/**
 * The page the tab goes to: the feed entry's page, when it is one of OfRecord's own paths (never
 * another origin, and never a server path); else Inbox or My work, by the tab Teams opened.
 */
export function tabTarget(view: string | null, subPageId: string | undefined): string {
  const own =
    subPageId?.startsWith("/") &&
    !subPageId.startsWith("//") &&
    !/^\/(api|auth|chat|email|teams)(\/|$|\?)/.test(subPageId);
  if (own) return subPageId as string;
  return view === "inbox" ? "/inbox" : "/work";
}

/**
 * Whether Teams loaded the tab: its manifest's address carries `host=teams` (wave 7, ET-12). Not
 * whether the page is framed, since Teams on a phone loads tabs in a web view with no frame.
 */
export const fromTeams = (host: string | undefined): boolean => host === "teams";

/** Teams' answer within `ms`, or the tab is outside Teams. */
export const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);

/**
 * Signs in to OfRecord from Teams: Teams' SDK, loaded only here, initialized within three seconds,
 * then its single sign-on token posted to `/auth/teams`, which sets the tab's own session. Answers
 * the page to go to, or the state the tab shows.
 */
export async function signInFromTeams(view: string | null): Promise<string | TabState> {
  const teams = await import("@microsoft/teams-js");
  try {
    await withTimeout(teams.app.initialize(), 3000);
  } catch {
    return { kind: "outside" };
  }
  teams.app.notifySuccess();
  const context = await teams.app.getContext();
  const token = await teams.authentication.getAuthToken();
  const answered = await fetch("/auth/teams", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (answered.status === 204) return tabTarget(view, context.page.subPageId);
  if (answered.status === 404) {
    const body = (await answered.json().catch(() => ({}))) as { error?: { message?: string } };
    if (body.error?.message) return { kind: "unknown", message: body.error.message };
  }
  return { kind: "failed" };
}
