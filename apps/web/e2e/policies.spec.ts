import type { ProcessDefinition } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { signedInPage } from "./support/session.ts";

// A policy's pages against the running app, with a policy of the test's own project, never the
// organization's, which other workers' cases cite.

test("an administrator creates a policy, saves a version in force today and one from a later day, and the page shows the first in force, lists both, and names the requirement that cites it in the engine's sentence", async ({
  page,
  playwright,
  baseURL,
}) => {
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  const { id: projectId, slug } = await projectWithTemplate(admin.ctx, `Policies ${marker()}`);
  const policyPage = `/projects/${slug}/policies/travel-rule`;
  try {
    await page.goto(`/settings/projects/${slug}`);
    await page.getByRole("button", { name: "New policy" }).click();
    const form = page.getByRole("form", { name: "New policy" });
    await form.getByRole("textbox", { name: "Name" }).fill("Travel rule");
    await expect(form.getByRole("textbox", { name: "Slug" })).toHaveValue("travel-rule");
    await form.getByRole("textbox", { name: "Citation" }).fill("Rule 7");
    await form.getByRole("button", { name: "Create policy" }).click();
    await expect(page).toHaveURL(`${policyPage}/edit`);
    await expect(page.getByRole("heading", { level: 1, name: "Travel rule" })).toBeFocused();

    await page.getByRole("textbox", { name: "Text" }).fill("Book travel through the desk.");
    await page.getByRole("button", { name: "Save as version 1" }).click();
    await expect(page).toHaveURL(policyPage);
    await expect(page.getByRole("heading", { level: 1, name: "Travel rule" })).toBeFocused();
    await expect(page.getByText("Rule 7")).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Version 1" })).toBeVisible();
    expect(await axe(page)).toEqual([]);

    // The editor opens with focus on its name however it is reached, a link from the keyboard too.
    await page.getByRole("link", { name: "New version" }).press("Enter");
    await expect(page).toHaveURL(`${policyPage}/edit`);
    await expect(page.locator("#editor-heading")).toBeFocused();
    await expect(page.getByRole("textbox", { name: "Text" })).toHaveValue(
      "Book travel through the desk.",
    );
    await page.getByRole("textbox", { name: "Text" }).fill("Each team books its own travel.");
    await page.getByLabel("In force from").fill("2099-01-01");
    await expect(
      page.getByText("Save a new version of the policy, in force from 1 January 2099."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Save as version 2" }).click();
    await expect(page).toHaveURL(policyPage);
    await expect(page.getByRole("heading", { level: 2, name: "Version 1" })).toBeVisible();
    await expect(page.getByText("Book travel through the desk.")).toBeVisible();
    await expect(page.getByRole("list", { name: "Versions" }).getByRole("listitem")).toHaveText([
      /^Version 2From1 January 2099/,
      /^Version 1In force/,
    ]);
    const cited = page.getByRole("list", { name: "Cited in this project" });
    await expect(page.getByText("No requirement in this project cites it.")).toBeVisible();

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
    await expect(page.getByText("Each team books its own travel.")).toBeVisible();
    await expect(page.getByRole("link", { name: "In force today: version 1" })).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
