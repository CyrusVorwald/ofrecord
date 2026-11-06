import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type APIRequestContext, test as base, type Page } from "@playwright/test";
import { sharedOrganizationSlug } from "./env.ts";
import { cleanUp } from "./projects.ts";
import { type DrivenCase, driveToApproval, driveToReviews, poolProject } from "./purchase.ts";
import { actAs, type SignedIn, signIn } from "./session.ts";

/** A marker for this test's case, in its title, so it can be told apart from every other run's. */
export const marker = () => `e2e${randomBytes(4).toString("hex")}`;

/**
 * My work shows the assignments of this test's cases alone, as the server lists them by case: one
 * case's read as it is, several cases' each read and joined in the order given.
 */
export async function onlyWorkOn(page: Page, caseIds: string | string[]) {
  const ids = [caseIds].flat();
  await page.route(/\/api\/v1\/assignments\?/, async (route) => {
    const url = new URL(route.request().url());
    const forCase = (id: string) => {
      const one = new URL(url);
      one.searchParams.set("case_id", id);
      return one.toString();
    };
    if (ids.length === 1) return route.continue({ url: forCase(ids[0] as string) });
    const pages: { items: unknown[]; total: number | null }[] = await Promise.all(
      ids.map(async (id) => (await route.fetch({ url: forCase(id) })).json()),
    );
    return route.fulfill({
      json: {
        ...pages[0],
        items: pages.flatMap((p) => p.items),
        total: pages.reduce((n, p) => n + (p.total ?? 0), 0),
        next_cursor: null,
      },
    });
  });
}

/**
 * Shows the Inbox with only the groups of `caseIds`, as `onlyWorkOn` does for My work: its list
 * read, and the groups the change feed brings, so the rows other tests leave in the reader's
 * inbox, now or as they run beside this one, stay out of the way.
 */
export async function onlyInboxOn(page: Page, caseIds: string | string[] | { titled: string }) {
  const ids = new Set(typeof caseIds === "object" && "titled" in caseIds ? [] : [caseIds].flat());
  const titled = typeof caseIds === "object" && "titled" in caseIds ? caseIds.titled : undefined;
  const ours = (row: { case: { id: string; title?: string } | null }) =>
    !!row.case && (titled ? !!row.case.title?.includes(titled) : ids.has(row.case.id));
  await page.route(/\/api\/v1\/inbox(\?|$)/, async (route) => {
    const answer = await route.fetch();
    const body = (await answer.json()) as {
      items: { case: { id: string; title?: string } | null }[];
    };
    return route.fulfill({
      response: answer,
      json: { ...body, items: body.items.filter(ours), next_cursor: null },
    });
  });
  await page.route(/\/api\/v1\/sync\/delta/, async (route) => {
    const answer = await route.fetch();
    const body = (await answer.json()) as {
      rows: { model: string; data: { case: { id: string; title?: string } | null } | null }[];
    };
    const kept = body.rows.filter((row) => row.model !== "inbox" || !row.data || ours(row.data));
    return route.fulfill({ response: answer, json: { ...body, rows: kept } });
  });
}

/** Sends a reader's preferences without the filter they chose, so nothing is remembered. */
async function forgetFilters(page: Page) {
  await page.route(/\/api\/v1\/projects\/[^/]+\/view-preferences$/, async (route) => {
    const request = route.request();
    if (request.method() !== "PATCH") return route.continue();
    const { filter: _left, ...body } = request.postDataJSON() as Record<string, unknown>;
    return route.continue({ postData: JSON.stringify(body) });
  });
}

/**
 * Keeps nothing a test types on an intake form: the people a worker signs in as serve every test it
 * runs, so an intake form one test filled and left would open filled on another's new case (wave 7, CP-5).
 * Its read answers no intake kept, an editor's draft of the process (the place `version`, AU-11)
 * read and kept as the server keeps it; an intake's save is answered as cleared and never sent.
 */
async function forgetIntake(page: Page) {
  await page.route(/\/api\/v1\/unsent-texts(\?|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      if (!url.searchParams.has("process_id")) return route.continue();
      const answer = await route.fetch();
      // A refused read passes as it came, so the page shows its problem rather than hanging.
      if (!answer.ok()) return route.fulfill({ response: answer });
      const read = (await answer.json()) as { items: { place: string }[] };
      return route.fulfill({
        response: answer,
        json: { ...read, items: read.items.filter((u) => u.place !== "intake") },
      });
    }
    const body = request.postDataJSON() as { process_id?: string; place: string };
    if (!body.process_id || body.place !== "intake") return route.continue();
    return route.fulfill({
      json: {
        case_id: null,
        record_id: null,
        process_id: body.process_id,
        place: body.place,
        body: "",
        updated_at: null,
      },
    });
  });
}

/**
 * The cases the case page's tests start from, each driven through the API by the people the dev
 * seed grants Roles to, with the page signed in as the one who decides next: a case at its
 * Approval, open to the approver, and one at its two reviews, open to the reviewer. Every session
 * a test opens is disposed of after it.
 */
/** How long a driven case may take to set up, apart from the test's own timeout. */
const SETUP_MS = 90_000;

/** The people `apps/api/src/seed.ts` invites, beside the administrator who owns the Organization. */
const SEEDED_PEOPLE = ["requester", "reviewer", "approver"];

/**
 * Seeds the worker's own Organization, `slug`, as the dev seed makes `example`: the realm's people
 * invited, the purchase request template installed and its Roles granted. Run as a process, since
 * the web app may not import the service, and safe to run again: a worker that replaces one that
 * failed keeps its `parallelIndex`, so it finds its Organization made and adds nothing.
 */
async function seedOrganization(slug: string) {
  await promisify(execFile)(process.execPath, ["src/seed.ts"], {
    cwd: fileURLToPath(new URL("../../../api/", import.meta.url)),
    env: { ...process.env, OFRECORD_ORGANIZATION: slug },
  });
}

export const test = base.extend<
  {
    /**
     * Whether the page keeps the filters a test chooses as the reader's remembered filter (wave 6,
     * filter memory). Off by default: the people a worker signs in as serve every test it runs, so a filter
     * one test left would come back on another's plain list; the test of the memory turns it on.
     */
    rememberFilters: boolean;
    /**
     * Whether the page keeps what a test types on an intake form on the server (wave 7, CP-5). Off by
     * default, as filters are, since the people a worker signs in as serve every test it runs; the test of
     * the kept form turns it on.
     */
    keepIntake: boolean;
    origin: string;
    person: (username: string, organization?: string) => Promise<SignedIn>;
    signedIn: (username: string, organization?: string) => Promise<SignedIn & { page: Page }>;
    atApproval: DrivenCase & { approver: SignedIn & { page: Page }; run: string };
    atReviews: DrivenCase & { reviewer: SignedIn; run: string };
    /** A case of the test's own at its reviews, the admin signed in on the page; removed after. */
    adminAtReviews: DrivenCase & { admin: SignedIn };
    /** As `atApproval`, in a project whose Approval two people may decide, so a claim is offered. */
    atPool: DrivenCase & { approver: SignedIn & { page: Page }; run: string };
  },
  {
    /**
     * Whether the worker signs in to the shared seeded Organization rather than its own. Off by
     * default; the Slack and Teams specs turn it on, and run in workers of their own for it.
     */
    sharedOrganization: boolean;
    /**
     * The Organization the worker's tests sign in to: its own, `e2e-w<parallelIndex>`, seeded at its
     * first use (Playwright's one account per parallel worker), so no other worker running beside it
     * changes what it reads; tests in one worker still share it one after another, in both projects.
     */
    organization: string;
  }
>({
  sharedOrganization: [false, { scope: "worker", option: true }],
  organization: [
    async ({ sharedOrganization, playwright }, use, workerInfo) => {
      if (sharedOrganization) return use(sharedOrganizationSlug());
      const slug = `e2e-w${workerInfo.parallelIndex}`;
      await seedOrganization(slug);
      // The seed invites its people; each signs in once, so every test finds them active Members
      // whichever test runs first in the worker, as the shared Organization did once it was warm.
      const origin = workerInfo.project.use.baseURL;
      if (!origin) throw new Error("The e2e projects set a baseURL.");
      for (const username of SEEDED_PEOPLE) {
        await (await signIn(playwright, origin, slug, username)).ctx.dispose();
      }
      await use(slug);
    },
    { scope: "worker", timeout: SETUP_MS },
  ],
  rememberFilters: [false, { option: true }],
  keepIntake: [false, { option: true }],
  // A list read that other workers' events start can still be in flight as a test ends.
  page: async ({ page, rememberFilters, keepIntake }, use) => {
    if (!rememberFilters) await forgetFilters(page);
    if (!keepIntake) await forgetIntake(page);
    await use(page);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  },
  origin: async ({ baseURL }, use) => {
    if (!baseURL) throw new Error("The e2e projects set a baseURL.");
    await use(baseURL);
  },
  person: async ({ playwright, origin, organization: own }, use) => {
    const opened: APIRequestContext[] = [];
    await use(async (username, organization = own) => {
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
      await actAs(page, signedIn);
      return { ...signedIn, page };
    });
  },
  // Driving a case through its requirements is some twenty commands and a check's job, which a
  // loaded machine stretches from about 3 s to over 25 s (work.spec.ts under four workers): each
  // runs on a timeout of its own, so setting up never eats the time the test's own steps have.
  atApproval: [
    async ({ person, signedIn, origin }, use) => {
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
    { timeout: SETUP_MS },
  ],
  atPool: [
    async ({ person, signedIn, origin }, use) => {
      const [requester, reviewer, admin] = [
        await person("requester"),
        await person("reviewer"),
        await person("admin"),
      ];
      const run = marker();
      const projectSlug = await poolProject(admin.ctx, run);
      const approver = await signedIn("approver");
      const driven = await driveToApproval({
        requester: requester.ctx,
        reviewer: reviewer.ctx,
        marker: run,
        baseURL: origin,
        projectSlug,
      });
      await use({ ...driven, approver, run });
    },
    { timeout: SETUP_MS },
  ],
  atReviews: [
    async ({ person, signedIn, origin }, use) => {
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
    { timeout: SETUP_MS },
  ],
  adminAtReviews: [
    async ({ person, signedIn, origin }, use) => {
      const requester = await person("requester");
      // Signed in once, so the reviewer is a member the reviews may ask.
      await person("reviewer");
      const driven = await driveToReviews({
        requester: requester.ctx,
        marker: marker(),
        baseURL: origin,
      });
      const admin = await signedIn("admin");
      try {
        await use({ ...driven, admin });
      } finally {
        await cleanUp(admin.ctx, driven.casePath);
      }
    },
    { timeout: SETUP_MS },
  ],
});

export { expect } from "@playwright/test";
