import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { HttpSurface } from "@ofrecord/ports";
import type { GoogleHosts } from "./hosts.ts";

/**
 * Google's sign-in and Calendar for development and tests, served at `/fake-google` by the dev
 * profile only: the consent page passes at once back to the app with a code, the token endpoint
 * checks the PKCE verifier and rotates nothing, and the primary calendar answers events drafted
 * from Google's reference (`drafted/events.json`, in the shape of Calendar API v3 `events.list`);
 * no Google account was read.
 */
export const FAKE_GOOGLE_PATH = "/fake-google";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

export function fakeGoogle(publicUrl: string): {
  surface: HttpSurface;
  hosts: GoogleHosts;
} {
  const base = `${new URL(publicUrl).origin}${FAKE_GOOGLE_PATH}`;
  const drafted = JSON.parse(
    readFileSync(new URL("./drafted/events.json", import.meta.url), "utf8"),
  ) as { items: { start: { dateTime?: string; date?: string } }[] };
  const codes = new Map<string, { challenge: string; redirectUri: string; account: string }>();
  const refreshes = new Map<string, string>();
  const access = new Set<string>();

  function consent(url: URL): Response {
    const code = `code-${randomUUID()}`;
    const redirectUri = url.searchParams.get("redirect_uri") ?? "";
    codes.set(code, {
      challenge: url.searchParams.get("code_challenge") ?? "",
      redirectUri,
      account: url.searchParams.get("login_hint") || "reviewer@example.com",
    });
    const back = new URL(redirectUri);
    back.searchParams.set("code", code);
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    return new Response(null, { status: 302, headers: { location: back.toString() } });
  }

  async function token(request: Request): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    let account: string | undefined;
    if (form.get("grant_type") === "refresh_token") {
      account = refreshes.get(form.get("refresh_token") ?? "");
    } else {
      const code = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      const challenge = b64url(
        createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest(),
      );
      if (code?.challenge === challenge && code.redirectUri === form.get("redirect_uri"))
        account = code.account;
    }
    if (!account) return json({ error: "invalid_grant" }, 400);
    const bearer = `ya29.${randomUUID()}`;
    access.add(bearer);
    const refresh = form.get("refresh_token") ?? `1//${randomUUID()}`;
    refreshes.set(refresh, account);
    const claims = b64url(
      JSON.stringify({ sub: `google-${account}`, email: account, email_verified: true }),
    );
    // An account whose address begins `limited` unticks the calendar on the consent page.
    const calendar = account.startsWith("limited")
      ? ""
      : " https://www.googleapis.com/auth/calendar.events.readonly";
    return json({
      access_token: bearer,
      expires_in: 3599,
      token_type: "Bearer",
      scope: `openid${calendar} email`,
      ...(form.get("grant_type") === "refresh_token"
        ? {}
        : { refresh_token: refresh, id_token: `${b64url('{"alg":"none"}')}.${claims}.` }),
    });
  }

  function events(request: Request, url: URL): Response {
    const auth = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
    if (!access.has(auth)) return json({ error: { code: 401 } }, 401);
    const from = url.searchParams.get("timeMin") ?? "";
    const to = url.searchParams.get("timeMax") ?? "9999";
    const at = (e: (typeof drafted.items)[number]) =>
      new Date(e.start.dateTime ?? e.start.date ?? 0).toISOString();
    // Pages of `maxResults`, the next named by its offset, as Google names it by `nextPageToken`.
    const size = Number(url.searchParams.get("maxResults") ?? 250);
    const offset = Number(url.searchParams.get("pageToken") ?? 0);
    const inRange = drafted.items.filter((e) => at(e) >= from && at(e) < to);
    const page = inRange.slice(offset, offset + size);
    const next = offset + size < inRange.length ? { nextPageToken: String(offset + size) } : {};
    return json({ ...drafted, items: page, ...next });
  }

  async function fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.slice(FAKE_GOOGLE_PATH.length);
    if (request.method === "GET" && path === "/accounts/o/oauth2/v2/auth") return consent(url);
    if (request.method === "POST" && path === "/oauth/token") return token(request);
    if (request.method === "POST" && path === "/oauth/revoke") {
      refreshes.delete(new URLSearchParams(await request.text()).get("token") ?? "");
      return json({});
    }
    if (request.method === "GET" && path === "/calendar/calendar/v3/calendars/primary/events")
      return events(request, url);
    return json({ error: { code: 404 } }, 404);
  }

  return {
    surface: { path: FAKE_GOOGLE_PATH, fetch },
    hosts: { accounts: `${base}/accounts`, oauth: `${base}/oauth`, calendar: `${base}/calendar` },
  };
}
