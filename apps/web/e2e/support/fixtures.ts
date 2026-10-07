import { randomBytes } from "node:crypto";
import { type APIRequestContext, test as base, type Page } from "@playwright/test";
import { organizationSlug } from "./env.ts";
import { type DrivenCase, driveToApproval, driveToReviews } from "./purchase.ts";
import { type SignedIn, signIn } from "./session.ts";

/** A marker for this test's case, in its title, so it can be told apart from every other run's. */
export const marker = () => `e2e${randomBytes(4).toString("hex")}`;

/** My work shows the assignments of this test's case alone, as the server lists them by case. */
export async function onlyWorkOn(page: Page, caseId: string) {
  await page.route(/\/api\/v1\/assignments\?/, (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("case_id", caseId);
    return route.continue({ url: url.toString() });
  });
}

/**
 * The cases the case page's tests start from, each driven through the API by the people the dev
 * seed grants Roles to, with the page signed in as the one who decides next: a case at its
 * Approval, open to the approver, and one at its two reviews, open to the reviewer. Every session
 * a test opens is disposed of after it.
 */
export const test = base.extend<{
  origin: string;
  person: (username: string, organization?: string) => Promise<SignedIn>;
  signedIn: (username: string, organization?: string) => Promise<SignedIn & { page: Page }>;
  atApproval: DrivenCase & { approver: SignedIn; run: string };
  atReviews: DrivenCase & { reviewer: SignedIn; run: string };
}>({
  // A list read that other workers' events start can still be in flight as a test ends.
  page: async ({ page }, use) => {
    await use(page);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  },
  origin: async ({ baseURL }, use) => {
    if (!baseURL) throw new Error("The e2e projects set a baseURL.");
    await use(baseURL);
  },
  person: async ({ playwright, origin }, use) => {
    const opened: APIRequestContext[] = [];
    await use(async (username, organization = organizationSlug()) => {
      const signedIn = await signIn(playwright, origin, organization, username);
      opened.push(signedIn.ctx);
      return signedIn;
    });
    for (const ctx of opened) await ctx.dispose();
  },
  // The page opens the app as the person, whose session is disposed of after the test.
  signedIn: async ({ person, page }, use) => {
    await use(async (username, organization) => {
      const signedIn = await person(username, organization);
      await page.context().addCookies((await signedIn.ctx.storageState()).cookies);
      return { ...signedIn, page };
    });
  },
  atApproval: async ({ person, signedIn, origin }, use) => {
    const [requester, reviewer] = [await person("requester"), await person("reviewer")];
    const approver = await signedIn("approver");
    const run = marker();
    const driven = await driveToApproval({
      requester: requester.ctx,
      reviewer: reviewer.ctx,
      marker: run,
      baseURL: origin,
    });
    await use({ ...driven, approver, run });
  },
  atReviews: async ({ person, signedIn, origin }, use) => {
    const requester = await person("requester");
    const reviewer = await signedIn("reviewer");
    const run = marker();
    const driven = await driveToReviews({
      requester: requester.ctx,
      marker: run,
      baseURL: origin,
    });
    await use({ ...driven, reviewer, run });
  },
});

export { expect } from "@playwright/test";
