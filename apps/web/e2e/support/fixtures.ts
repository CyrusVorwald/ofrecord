import { randomBytes } from "node:crypto";
import { type APIRequestContext, test as base, type Page } from "@playwright/test";
import { organizationSlug } from "./env.ts";
import { type DrivenCase, driveToApproval, driveToReviews } from "./purchase.ts";
import { type SignedIn, signedInPage, signIn } from "./session.ts";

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
  person: (username: string) => Promise<SignedIn>;
  atApproval: DrivenCase & { approver: SignedIn; run: string };
  atReviews: DrivenCase & { casePath: string; reviewer: SignedIn; run: string };
}>({
  person: async ({ playwright, baseURL }, use) => {
    const opened: APIRequestContext[] = [];
    await use(async (username) => {
      const signedIn = await signIn(playwright, baseURL as string, organizationSlug(), username);
      opened.push(signedIn.ctx);
      return signedIn;
    });
    for (const ctx of opened) await ctx.dispose();
  },
  atApproval: async ({ person, playwright, page, baseURL }, use) => {
    const [requester, reviewer] = [await person("requester"), await person("reviewer")];
    const approver = await signedInPage(
      { playwright, page, baseURL: baseURL as string },
      "approver",
    );
    const run = marker();
    const driven = await driveToApproval({
      requester: requester.ctx,
      reviewer: reviewer.ctx,
      marker: run,
      baseURL: baseURL as string,
    });
    await use({ ...driven, approver, run });
    await approver.ctx.dispose();
  },
  atReviews: async ({ person, playwright, page, baseURL }, use) => {
    const requester = await person("requester");
    const reviewer = await signedInPage(
      { playwright, page, baseURL: baseURL as string },
      "reviewer",
    );
    const run = marker();
    const driven = await driveToReviews({
      requester: requester.ctx,
      marker: run,
      baseURL: baseURL as string,
    });
    await use({ ...driven, reviewer, run });
    await reviewer.ctx.dispose();
  },
});

export { expect } from "@playwright/test";
