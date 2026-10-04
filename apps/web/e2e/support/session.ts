import { type APIRequest, type APIRequestContext, expect, type Page } from "@playwright/test";
import { organizationSlug } from "./env.ts";

export interface SignedIn {
  ctx: APIRequestContext;
  actorId: string;
  memberEmail: string;
}

const location = (headers: Record<string, string>) => headers.location ?? "";

/**
 * Signs one realm user in through the real Keycloak login form, as apps/api/src/auth.test.ts does,
 * on a request context of its own so each person keeps their own cookies. Every dev realm user has
 * the password "password".
 */
export async function signIn(
  playwright: { request: APIRequest },
  baseURL: string,
  organization: string,
  username: string,
): Promise<SignedIn> {
  const ctx = await playwright.request.newContext({ baseURL });
  try {
    const start = await ctx.get(`/auth/sign-in?organization=${encodeURIComponent(organization)}`, {
      maxRedirects: 0,
    });
    expect(start.status(), `sign-in start for ${username}`).toBe(302);
    const providerUrl = location(start.headers());
    expect(providerUrl, "the sign-in start points at the identity provider").toMatch(
      /^https?:\/\//,
    );

    const page = await ctx.get(providerUrl);
    expect(page.ok(), `the Keycloak login page answered ${page.status()}`).toBe(true);
    const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(await page.text())?.[1];
    expect(action, "the Keycloak login form").toBeTruthy();

    const submit = await ctx.post((action as string).replace(/&amp;/g, "&"), {
      form: { username, password: "password", credentialId: "" },
      maxRedirects: 0,
    });
    expect(submit.status(), `Keycloak accepted ${username}`).toBe(302);
    const callback = new URL(location(submit.headers()));
    expect(callback.pathname).toBe("/auth/callback");

    // The callback runs on the app under test, where the sign-in cookie was set.
    const back = await ctx.get(`${callback.pathname}${callback.search}`, { maxRedirects: 0 });
    expect(back.status(), `the callback for ${username}`).toBe(302);

    const me = await ctx.get("/api/v1/whoami");
    expect(me.ok(), `whoami for ${username} answered ${me.status()}: ${await me.text()}`).toBe(
      true,
    );
    const body = (await me.json()) as {
      actor: { id: string };
      member: { email: string } | null;
    };
    return { ctx, actorId: body.actor.id, memberEmail: body.member?.email ?? "" };
  } catch (error) {
    await ctx.dispose();
    throw error;
  }
}

/** Signs realm users in to `organization` at `baseURL`, one request context each. */
export function signer(
  playwright: { request: APIRequest },
  baseURL: string,
  organization: string,
): (username: string) => Promise<SignedIn> {
  return (username) => signIn(playwright, baseURL, organization, username);
}

/**
 * Signs a realm user in to `organization`, the seeded one unless named, and gives `page` their
 * session cookie, so the page opens the app as them. Dispose of the returned context when done.
 */
export async function signedInPage(
  {
    playwright,
    page,
    baseURL,
  }: { playwright: { request: APIRequest }; page: Page; baseURL: string },
  username: string,
  organization = organizationSlug(),
): Promise<SignedIn & { page: Page }> {
  const person = await signIn(playwright, baseURL, organization, username);
  await page.context().addCookies((await person.ctx.storageState()).cookies);
  return { ...person, page };
}
