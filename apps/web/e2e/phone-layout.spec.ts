import { readFileSync } from "node:fs";
import { newestApiVersion } from "@ofrecord/schemas/api-versions";
import { api } from "./support/api.ts";
import { processIdOf, untilKept } from "./support/drafts.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { layoutProblems } from "./support/layout.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

/**
 * The phone layout of every page (wave 7, CMP-12; interaction standard PH-1, PH-2, ZM-1): each
 * route pattern at 390×844 and at 320×256 (1280×1024 at 400% zoom) scrolls no page sideways, keeps
 * the page's name in view, reads its sections in the order they stand, and leaves every control
 * clear of a bar held at the screen's foot or top once focused (`support/layout.ts`). Every pattern of the route tree is here, by an address or by why it is not; a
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
  "/drafts/$draftId":
    "Sends to its case's page with the Draft in the decision panel (mcp.spec.ts makes one), a page checked under the case's pattern.",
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
  // A case of the run's own where the seed holds none, which a seeded database alone does not.
  const caseId =
    (await first(`/api/v1/projects/${project.id}/cases?limit=1`, "id")) ??
    (await startPurchase({ requester: ctx, marker: `Phone layout ${marker()}` })).caseId;
  // What the five patterns of one thing need, each made for this run (final review CMP-12): an
  // app installed, a webhook, a meeting and a page on the case.
  const run = marker()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  const installation = await call.post<{ id: string }>("/api/v1/installations", {
    manifest: {
      slug: `layout-${run}`,
      name: `Layout ${run}`,
      api_version: newestApiVersion,
      scopes: [{ operation: "list-cases", purpose: "Read cases." }],
    },
    project_ids: [project.id],
  });
  const webhook = await call.post<{ id: string }>("/api/v1/webhooks", {
    url: "http://127.0.0.1:9/phone-layout",
    description: `Layout ${run}`,
  });
  // Turned off at once: its page is what is checked, and on, it would be sent every event of the
  // worker's Organization for the rest of the run, to an address that never answers, and its
  // retries would hold the jobs' slots that the other tests' checks wait on.
  await call.patch(`/api/v1/webhooks/${webhook.id}`, { active: false });
  const meeting = await call.post<{ id: string }>(`/api/v1/projects/${project.id}/meetings`, {
    case_id: caseId,
    title: `Layout ${run}`,
    starts_at: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const casePage = await call.post<{ id: string }>(
    `/api/v1/projects/${project.id}/cases/${caseId}/pages`,
    { kind: "memo", title: `Layout ${run}` },
  );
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
    caseId,
    installationId: installation.id,
    webhookId: webhook.id,
    meetingId: meeting.id,
    pageId: casePage.id,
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
  installationId: "a",
  webhookId: "w",
  meetingId: "mt",
  pageId: "pg",
};

/** What a page breaks at the width shown. */
const problems = layoutProblems;

// One list is enough, so it is checked on the phone alone.
test("every route pattern is checked here or says why not", { tag: "@phone" }, () => {
  expect(patterns.length).toBeGreaterThan(40);
  expect(patterns.filter((p) => !NOT_HERE[p] && !addressOf(p, ANY_SEED))).toEqual([]);
});

for (const [width, height] of [
  [390, 844],
  [320, 256],
] as const) {
  test(`every page at ${width}×${height}: no sideways scroll, its name in view, nothing under a bar`, {
    tag: "@phone",
  }, async ({ page, signedIn }) => {
    // The phone's layout.
    // Some sixty pages, each with every control focused, on a loaded machine.
    test.setTimeout(480_000);
    const admin = await signedIn("admin");
    await page.setViewportSize({ width, height });
    const seed = await seedOf(admin.ctx);
    const failed: Record<string, string[]> = {};
    for (const pattern of patterns.filter((p) => !NOT_HERE[p])) {
      const address = addressOf(pattern, seed);
      expect(address, `${pattern} has an address in the seed`).toBeTruthy();
      await page.goto(address as string);
      // A first load of each page, read cold, on a machine other runs share.
      await expect(page.locator("#main"), pattern).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("progressbar", { name: "Loading the page" })).toHaveCount(0, {
        timeout: 15_000,
      });
      // Every part of the page read, so the overflow scan reads the whole page, never a half.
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
test("a process page with a kept draft fits the phone", { tag: "@phone" }, async ({
  page,
  signedIn,
}) => {
  // The phone's layout.
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Kept draft ${marker()}`);
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await page.getByLabel("Description").first().fill("A draft kept for the phone's header.");
    await untilKept(admin.ctx, `process_id=${await processIdOf(admin.ctx, slug)}`);
    await page.goto(`/projects/${slug}/processes/purchase-request`);
    await expect(page.getByRole("link", { name: "Continue editing" })).toBeVisible();
    expect(await problems(page)).toEqual([]);
    await expectNoAxeViolations(page);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("a dialog's Close is at least 44 by 44", {
  tag: ["@phone", "@touch"],
}, async ({ page, signedIn }) => {
  // A coarse pointer's target, a phone's and a tablet's (PH-3).
  await signedIn("admin");
  await page.goto("/settings/projects/purchasing");
  await page.getByRole("button", { name: "New object" }).click();
  const dialog = page.getByRole("dialog", { name: "New object" });
  const close = await dialog.getByRole("button", { name: "Close" }).boundingBox();
  expect(close?.width).toBeGreaterThanOrEqual(44);
  expect(close?.height).toBeGreaterThanOrEqual(44);
});

test("a menu sheet's items read at 16 px", { tag: "@phone" }, async ({ page, signedIn }) => {
  // The phone's type (VS-2).
  await signedIn("admin");
  await page.goto("/projects/purchasing/cases");
  await page.getByRole("button", { name: "Case list actions" }).click();
  const items = page.getByRole("menuitem");
  await expect(items.first()).toBeVisible();
  const sizes = await items.evaluateAll((all) => all.map((el) => getComputedStyle(el).fontSize));
  expect(new Set(sizes)).toEqual(new Set(["16px"]));
});
