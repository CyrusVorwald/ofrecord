import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";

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
  "/projects/$projectSlug/objects/$objectSlug/imports/$importId":
    "Needs an import; import-records.spec.ts.",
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
};

/** What a page breaks at the width shown, as sentences, none when it holds. */
async function problems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > window.innerWidth + 1)
      found.push(`scrolls sideways: ${root.scrollWidth} over ${window.innerWidth}`);
    // The page's name: the breadcrumb's page, or a heading of the page, in view and not cut away.
    const named = [
      ...document.querySelectorAll<HTMLElement>('#main header [aria-current="page"], #main h1'),
    ].some((el) => {
      const box = el.getBoundingClientRect();
      return el.checkVisibility() && box.width >= 24 && box.right <= window.innerWidth + 1;
    });
    if (!named) found.push("the page's name is not in view");
    // The last control of the page, focused, sits above whatever bar is held at the foot.
    const bars = [
      ...document.querySelectorAll<HTMLElement>('[data-sticky-bar], nav[aria-label="Tabs"]'),
    ].filter((bar) => bar.checkVisibility());
    const controls = [
      ...document.querySelectorAll<HTMLElement>(
        '#main a[href], #main button:not([disabled]), #main input:not([type="hidden"]), #main select, #main textarea',
      ),
    ].filter((el) => el.checkVisibility() && !bars.some((bar) => bar.contains(el)));
    const last = controls.at(-1);
    if (last && bars.length) {
      last.focus();
      const box = last.getBoundingClientRect();
      for (const bar of bars) {
        const top = bar.getBoundingClientRect().top;
        if (box.bottom > top + 1 && box.top < top + bar.offsetHeight)
          found.push(`the last control is under a bar: ${last.outerHTML.slice(0, 80)}`);
      }
      last.blur();
    }
    return found;
  });
}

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
      await expect(page.locator("#main")).toBeVisible();
      await expect(page.getByRole("progressbar", { name: "Loading the page" })).toHaveCount(0);
      await page.waitForLoadState("networkidle");
      const found = await problems(page);
      if (found.length) failed[pattern] = found;
    }
    expect(failed).toEqual({});
  });
}
