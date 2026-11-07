import type { ProcessDefinition } from "@ofrecord/schemas";
import { operations } from "@ofrecord/schemas/operations";
import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";

// A policy's pages against the running app, with a policy of the test's own project, never the
// organization's, which other workers' cases cite.

test("an administrator creates a policy, saves a version in force today and one from a later day, and the page shows the first in force, lists both, and names the requirement that cites it in the engine's sentence", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const { id: projectId, slug } = await projectWithTemplate(admin.ctx, `Policies ${marker()}`);
  const policyPage = `/projects/${slug}/policies/travel-rule`;
  try {
    await page.goto(`/settings/projects/${slug}`);
    await page.getByRole("button", { name: "New policy" }).click();
    const form = page.getByRole("form", { name: "New policy" });
    await form.getByRole("textbox", { name: "Name" }).fill("Travel rule");
    await form.getByRole("button", { name: "More" }).click();
    await expect(form.getByRole("textbox", { name: "Address" })).toHaveValue("travel-rule");
    await form.getByRole("textbox", { name: "Citation" }).fill("Rule 7");
    await form.getByRole("button", { name: "Create policy" }).click();
    await expect(page).toHaveURL(`${policyPage}/edit`);
    await expect(page.getByRole("heading", { level: 1, name: "Travel rule" })).toBeFocused();

    await page.getByRole("textbox", { name: "Text" }).fill("Book travel through the desk.");
    await page.getByRole("button", { name: "Publish version 1" }).click();
    await expect(page).toHaveURL(policyPage);
    await expect(page.getByRole("heading", { level: 1, name: "Travel rule" })).toBeFocused();
    await expect(page.getByText("Rule 7")).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Version 1" })).toBeVisible();
    await expectNoAxeViolations(page);

    // The editor opens with focus on its name however it is reached, a link from the keyboard too.
    await page.getByRole("link", { name: "New version" }).press("Enter");
    await expect(page).toHaveURL(`${policyPage}/edit`);
    await expect(page.locator("#editor-heading")).toBeFocused();
    await expect(page.getByRole("textbox", { name: "Text" })).toHaveValue(
      "Book travel through the desk.",
    );
    // Nothing changed, nothing to save (AUT-X3); a change shows its lines before Save.
    const next = page.getByRole("button", { name: "Publish version 2" });
    await expect(next).toHaveAccessibleDescription(/No changes to publish\.$/);
    await page.getByRole("textbox", { name: "Text" }).fill("Each team books its own travel.");
    await expect(page.getByRole("region", { name: "What changes" })).toContainText(
      "1 line added, 1 line removed.",
    );
    await page.getByLabel("In force from").fill("2099-01-01");
    // The save's confirmation, the registry's sentence with the day it is in force from.
    const confirmation = operations["save-policy-version"].confirmation?.replace(
      "{effective_from}",
      "1 January 2099",
    );
    await expect(page.getByText(confirmation as string, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Publish version 2" }).click();
    await expect(page).toHaveURL(policyPage);
    await expect(page.getByRole("heading", { level: 2, name: "Version 1" })).toBeVisible();
    await expect(page.getByText("Book travel through the desk.")).toBeVisible();
    await expect(page.getByRole("list", { name: "Versions" }).getByRole("listitem")).toHaveText([
      /^Version 2From1 January 2099/,
      /^Version 1In force/,
    ]);
    const cited = page.getByRole("list", { name: "Cited in this project" });
    await expect(page.getByText("No step in this project cites it.")).toBeVisible();

    // The purchase request's first requirement cites it, saved through the API.
    const calls = api(admin.ctx);
    const processes = `/api/v1/projects/${projectId}/processes`;
    const { items } = await calls.get<{ items: { id: string; slug: string }[] }>(processes);
    const process = items.find((p) => p.slug === "purchase-request") as { id: string };
    const { current_version: current } = await calls.get<{
      current_version: { id: string; definition: ProcessDefinition };
    }>(`${processes}/${process.id}`);
    const [first, ...rest] = current.definition.requirements;
    if (!first) throw new Error("The purchase request has no requirement.");
    const saved = await calls.post<{ sentences: { requirements: Record<string, string> } }>(
      `${processes}/${process.id}/versions`,
      {
        definition: {
          ...current.definition,
          requirements: [{ ...first, cites: [...(first.cites ?? []), "travel-rule"] }, ...rest],
        },
        base_version_id: current.id,
      },
    );
    await page.reload();
    await expect(cited.getByRole("listitem")).toHaveCount(1);
    await expect(cited.getByRole("listitem")).toContainText(
      saved.sentences.requirements[first.id] as string,
    );
    await cited.getByRole("link", { name: "Purchase request" }).click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);

    await page.goto(`${policyPage}/versions/2`);
    await expect(page.getByRole("heading", { level: 2, name: "Version 2" })).toBeVisible();
    // What it changed from version 1, line by line (AU-9).
    const changes = page.getByRole("region", { name: "Changes from version 1" });
    await expect(changes).toContainText("1 line added, 1 line removed.");
    await expect(page.getByText("Each team books its own travel.").first()).toBeVisible();
    await expect(page.getByRole("link", { name: "In force today: version 1" })).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

/** The procurement policy's page once its decisions show; its link to all of them. */
async function policyDecisions(page: Page) {
  await page.goto("/projects/purchasing/policies/procurement-policy");
  const decisions = page.getByRole("list", { name: "Decisions under this version" });
  await expect(decisions.getByRole("link").first()).toBeVisible();
  return page.getByRole("link", { name: /^All \d+ decisions$|^Open in Decisions$/ });
}

test("a policy's page lists the decisions made under the version in force, each opening its case, and All opens the Decisions list filtered to the version", async ({
  page,
  atApproval,
}) => {
  expect(atApproval.caseId).toBeTruthy();
  const all = await policyDecisions(page);
  await all.click();
  await expect(page).toHaveURL(/\/projects\/purchasing\/decisions\?filter=/);
  await expect(page.getByText(/Policy version is Procurement policy, version \d+/)).toBeVisible();
  await expectNoAxeViolations(page);
});

test("hovering All decisions on a policy's page reads the Decisions list before the click, which reads it no more @desktop", async ({
  page,
  atApproval,
}) => {
  expect(atApproval.caseId).toBeTruthy();
  const all = await policyDecisions(page);
  // The list reads a page of 50; the policy's own read of the latest ten is told apart by its limit.
  const reads: string[] = [];
  page.on("request", (request) => {
    if (/\/decisions\?.*limit=50/.test(request.url())) reads.push(request.url());
  });
  await all.hover();
  await expect.poll(() => reads.length).toBe(1);
  await all.click();
  await expect(page).toHaveURL(/\/projects\/purchasing\/decisions\?filter=/);
  await expect(page.getByRole("list", { name: "Decisions" })).toBeVisible();
  expect(reads).toHaveLength(1);
});
