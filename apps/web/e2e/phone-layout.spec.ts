import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { processIdOf, untilKept } from "./support/drafts.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";

/**
 * The phone layout of every page (wave 7, CMP-12; interaction standard PH-1, PH-2, ZM-1): each
 * route pattern at 390×844 and at 320×256 (1280×1024 at 400% zoom) scrolls no page sideways, keeps
 * the page's name in view, and leaves its last control clear of a bar held at the screen's foot
 * once focused. Every pattern of the route tree is here, by an address or by why it is not; a
 * pattern added without either fails, so the check grows with the app.
 */

const tree = readFileSync(new URL("../src/routeTree.gen.ts", import.meta.url), "utf8");
/** Every pattern of the route tree, from its own list of full paths. */
const patterns = [
  ...tree.slice(0, tree.indexOf("fileRoutesByTo: FileRoutesByTo")).matchAll(/^ {4}\| '([^']+)'$/gm),
].map((m) => m[1] as string);

/** The patterns this check cannot reach without a fixture of its own, and why. */
const NOT_HERE: Record<string, string> = {
  "/": "Opens the reader's home view, a page checked under its own pattern.",
  "/teams": "The Microsoft Teams tab, outside the app's shell, checked by teams-tab.spec.ts.",
  "/projects/$projectSlug": "Sends to the project's cases, checked under that pattern.",
  "/drafts/$draftId": "Needs a Draft the assistant made; draft pages are held by the drafts specs.",
  "/settings/apps/$installationId": "Needs an installed app; apps.spec.ts installs one.",
  "/settings/webhooks/$webhookId": "Needs a webhook; settings-admin.spec.ts adds one.",
  "/projects/$projectSlug/cases/$caseId/meetings/$meetingId": "Needs a meeting; meetings.spec.ts.",
  "/projects/$projectSlug/cases/$caseId/pages/$pageId": "Needs a page; pages.spec.ts.",
  "/exports/$exportId":
    "Needs a list export the reader asked for; list-export.spec.ts asks one and checks its page here.",
};

/** What the seeded organization holds that a pattern's parameters name. */
type Seed = Record<string, string | undefined>;

/**
 * The address that stands for a pattern: each parameter from the seed, a trailing slash dropped,
 * and the search with words to find; none when the seed lacks a parameter it names.
 */
function addressOf(pattern: string, seed: Seed): string | undefined {
  let missing = false;
  const path = pattern
    .replace(/\$(\w+)/g, (_, name: string) => {
      const value = seed[name];
      if (value === undefined) missing = true;
      return value ?? "";
    })
    .replace(/(.)\/$/, "$1");
  if (missing) return undefined;
  return path === "/search" ? "/search?q=laptop" : path;
}

/** The seed's parameters, read through the API as the admin. */
async function seedOf(ctx: Parameters<typeof api>[0]): Promise<Seed> {
  const call = api(ctx);
  const projects = await call.get<{ items: { id: string; slug: string }[] }>("/api/v1/projects");
  const project = projects.items.find((p) => p.slug === "purchasing");
  if (!project) throw new Error("The seed has no Purchasing project.");
  const first = async (path: string, key: "slug" | "id") =>
    (await call.get<{ items: Record<string, string>[] }>(path)).items[0]?.[key];
  const objects = await call.get<{ items: { id: string; slug: string }[] }>(
    `/api/v1/objects?project_id=${project.id}`,
  );
  const requests = objects.items.find((o) => o.slug === "purchase-request");
  if (!requests) throw new Error("The seed has no purchase request object.");
  let recordId = await first(`/api/v1/records?object_id=${requests.id}&limit=1`, "id");
  // A record of its own when the seed holds none, named for this run.
  recordId ??= (
    await call.post<{ id: string }>("/api/v1/records", {
      object_id: requests.id,
      values: { item: `Phone layout ${marker()}`, vendor: "Layout vendor" },
    })
  ).id;
  // A draft import of one row, named for this run, which both import addresses open: by its id
  // alone (`/imports/$importId`, where an import_done notice leads) and under its object.
  const draft = await call.post<{ id: string }>("/api/v1/imports", {
    object_id: requests.id,
    file_name: "phone-layout.csv",
    text: `Item,Vendor\nPhone layout ${marker()},Layout vendor`,
  });
  return {
    projectSlug: project.slug,
    slug: project.slug,
    objectSlug: "purchase-request",
    number: "1",
    processSlug: await first(`/api/v1/projects/${project.id}/processes`, "slug"),
    formSlug: await first(`/api/v1/forms?project_id=${project.id}`, "slug"),
    policySlug: await first(`/api/v1/policies?project_id=${project.id}`, "slug"),
    caseId: await first(`/api/v1/projects/${project.id}/cases?limit=1`, "id"),
    recordId,
    memberId: await first("/api/v1/members", "id"),
    importId: draft.id,
  };
}

/** Every parameter a pattern can name, as the coverage check fills them. */
const ANY_SEED: Seed = {
  projectSlug: "p",
  slug: "p",
  objectSlug: "o",
  number: "1",
  processSlug: "pr",
  formSlug: "f",
  policySlug: "po",
  caseId: "c",
  recordId: "r",
  memberId: "m",
  importId: "i",
};

/** Whether the page scrolls sideways, and by how much. */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth > window.innerWidth + 1
      ? [`scrolls sideways: ${root.scrollWidth} over ${window.innerWidth}`]
      : [];
  });

/** Whether the page's name, the breadcrumb's page or a heading, is in view and not cut away. */
const named = (page: Page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>('#main header [aria-current="page"], #main h1'),
    ].some((el) => {
      const box = el.getBoundingClientRect();
      return el.checkVisibility() && box.width >= 24 && box.right <= window.innerWidth + 1;
    })
      ? []
      : ["the page's name is not in view"],
  );

/**
 * Each of the page's last 40 controls, focused, is clear of every bar held at the screen's foot or
 * top (the tab bar, a page's own bar, the Inbox's bar on a case), as WCAG 2.4.11 asks.
 */
const underBars = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const bars = [
      ...document.querySelectorAll<HTMLElement>(
        "[data-sticky-bar], [data-tab-bar], [data-sticky-top]",
      ),
    ].filter((bar) => bar.checkVisibility());
    if (!bars.length) return found;
    const controls = [
      ...document.querySelectorAll<HTMLElement>(
        '#main a[href], #main button:not([disabled]), #main input:not([type="hidden"]), #main select, #main textarea',
      ),
    ].filter((el) => el.checkVisibility() && !bars.some((bar) => bar.contains(el)));
    for (const control of controls.slice(-40)) {
      control.focus();
      const box = control.getBoundingClientRect();
      const covered = bars.some((bar) => {
        const edge = bar.getBoundingClientRect();
        return box.bottom > edge.top + 1 && box.top < edge.bottom - 1;
      });
      if (covered)
        found.push(`a focused control is under a bar: ${control.outerHTML.slice(0, 80)}`);
      control.blur();
    }
    return found;
  });

/** What a page breaks at the width shown, as sentences, none when it holds. */
const problems = async (page: Page) => [
  ...(await sideways(page)),
  ...(await named(page)),
  ...(await underBars(page)),
];

test("every route pattern is checked here or says why not", () => {
  test.skip(test.info().project.name !== "phone", "One list is enough.");
  expect(patterns.length).toBeGreaterThan(40);
  expect(patterns.filter((p) => !NOT_HERE[p] && !addressOf(p, ANY_SEED))).toEqual([]);
});

for (const [width, height] of [
  [390, 844],
  [320, 256],
] as const) {
  test(`every page at ${width}×${height}: no sideways scroll, its name in view, nothing under a bar`, async ({
    page,
    signedIn,
  }) => {
    test.skip(test.info().project.name !== "phone", "The phone's layout.");
    test.setTimeout(240_000);
    const admin = await signedIn("admin");
    await page.setViewportSize({ width, height });
    const seed = await seedOf(admin.ctx);
    const failed: Record<string, string[]> = {};
    for (const pattern of patterns.filter((p) => !NOT_HERE[p])) {
      const address = addressOf(pattern, seed);
      expect(address, `${pattern} has an address in the seed`).toBeTruthy();
      await page.goto(address as string);
      await expect(page.locator("#main"), pattern).toBeVisible();
      await expect(page.getByRole("progressbar", { name: "Loading the page" })).toHaveCount(0);
      await page.waitForLoadState("networkidle");
      const found = await problems(page);
      if (found.length) failed[pattern] = found;
    }
    expect(failed).toEqual({});
  });
}

/**
 * A process page whose reader keeps a draft of it, which the seed has none of: the header's count,
 * Continue editing, and More fit 390 px (found by the inline-reveal-2 re-check at 448 px).
 */
test("a process page with a kept draft fits the phone", async ({ page, signedIn }) => {
  test.skip(test.info().project.name !== "phone", "The phone's layout.");
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Kept draft ${marker()}`);
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await page.getByLabel("Description").first().fill("A draft kept for the phone's header.");
    await untilKept(admin.ctx, `process_id=${await processIdOf(admin.ctx, slug)}`);
    await page.goto(`/projects/${slug}/processes/purchase-request`);
    await expect(page.getByRole("link", { name: "Continue editing" })).toBeVisible();
    expect(await problems(page)).toEqual([]);
    expect(await axe(page)).toEqual([]);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
