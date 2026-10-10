import type { Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, phone } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

// A Party's cases against the running app, in a project of the test's own: a purchase request
// whose record names the Party as its supplier is listed on the Party's page and found by the case
// list's Party filter, and one that does not name it is not.

const rowOf = (page: Page, caseNumber: number) =>
  page.getByRole("link").filter({ hasText: new RegExp(`^Case ${caseNumber}\\D`) });

test("a party's page lists the cases naming it, and the case list filters by the party", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const calls = api(admin.ctx);
  const run = marker();
  const { id: projectId, slug } = await projectWithTemplate(admin.ctx, `Parties ${run}`);
  const started: string[] = [];
  try {
    const objects = await calls.get<ListPage<{ id: string; slug: string }>>(
      `/api/v1/objects?project_id=${projectId}`,
    );
    const objectId = (slug: string) => objects.items.find((o) => o.slug === slug)?.id;
    const party = await calls.post<{ id: string }>("/api/v1/records", {
      object_id: objectId("party"),
      values: { name: `Party ${run}` },
    });
    await calls.post("/api/v1/attributes", {
      object_id: objectId("purchase-request"),
      name: "Supplier",
      slug: "supplier",
      type: "record_reference",
      config: { object_id: objectId("party") },
    });
    const naming = await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug });
    const other = await startPurchase({
      requester: admin.ctx,
      marker: `${run}-other`,
      projectSlug: slug,
    });
    started.push(naming.casePath, other.casePath);
    const read = await calls.get<{ case: { record_id: string } }>(naming.casePath);
    const changed = await admin.ctx.patch(`/api/v1/records/${read.case.record_id}`, {
      data: { values: { supplier: { record_id: party.id } } },
    });
    expect(changed.ok()).toBe(true);

    await page.goto(`/projects/${slug}/objects/party/records/${party.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Party ${run}`);
    const cases = page.getByRole("region", { name: "Cases" });
    await expect(rowOf(page, naming.caseNumber)).toBeVisible();
    await expect(cases.getByRole("link")).toHaveCount(1);
    expect(await axe(page)).toEqual([]);
    await rowOf(page, naming.caseNumber).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases/${naming.caseId}`));

    await page.goto(`/projects/${slug}/cases`);
    await expect(rowOf(page, other.caseNumber)).toBeVisible();
    if (phone(page)) {
      await page.getByRole("button", { name: /^Filter/ }).click();
      await page
        .getByRole("dialog")
        .getByRole("combobox", { name: "Party" })
        .selectOption({ label: `Party ${run}` });
      await page.getByRole("button", { name: "Done" }).click();
    } else {
      await page.getByRole("combobox", { name: "Filter", exact: true }).click();
      await page.getByRole("combobox", { name: "Filter by" }).fill(`Party ${run}`);
      await page.getByRole("option", { name: `Party ${run}`, exact: true }).click();
      await expect(page.getByText(`Party: Party ${run}`)).toBeVisible();
    }
    await expect(page).toHaveURL(new RegExp(`party_record_id=${party.id}`));
    await expect(rowOf(page, naming.caseNumber)).toBeVisible();
    await expect(rowOf(page, other.caseNumber)).toHaveCount(0);
    expect(await axe(page)).toEqual([]);
  } finally {
    for (const path of started) await cleanUp(admin.ctx, path);
    await cleanUp(admin.ctx, undefined, slug);
  }
});
