import type { CaseDetail } from "@ofrecord/schemas";
import type { Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { chooseRecord, expectNoAxeViolations, startFromIntake } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

// A Party's cases against the running app, in a project of the test's own: a purchase request
// that names the Party as its supplier on the intake form is listed on the Party's page and found
// by the case list's Party filter, and one that does not name it is not.

const rowOf = (page: Page, caseNumber: number) =>
  page.getByRole("link").filter({ hasText: new RegExp(`^Case ${caseNumber}\\D`) });

test("a case names its party at intake, the party's page lists it, and the case list filters by the party", async ({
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
    // The intake form asks for the supplier, saving to that reference.
    const forms = await calls.get<ListPage<{ id: string; slug: string }>>(
      `/api/v1/forms?project_id=${projectId}`,
    );
    const formId = forms.items.find((f) => f.slug === "purchase-request")?.id;
    const { current_version: current } = await calls.get<{
      current_version: { id: string; schema: { schemaVersion: 1; fields: object[] } };
    }>(`/api/v1/forms/${formId}`);
    const supplier = {
      slug: "supplier",
      label: "Supplier",
      type: "record_reference",
      attribute: "supplier",
    };
    await calls.post(`/api/v1/forms/${formId}/versions`, {
      schema: { ...current.schema, fields: [...current.schema.fields, supplier] },
      base_version_id: current.id,
    });

    // The case names the party at intake.
    await page.goto(`/projects/${slug}/cases/new`);
    await page.getByRole("textbox", { name: "Item" }).fill(`Northwind ${run}`);
    await page.getByRole("textbox", { name: "Amount" }).fill("30,000.00");
    await page.getByRole("textbox", { name: "Vendor" }).fill(`Northwind ${run}`);
    await page.getByRole("textbox", { name: "Reason for the purchase" }).fill(`E2E ${run}`);
    await chooseRecord(page.getByRole("combobox", { name: "Supplier (optional)" }), `Party ${run}`);
    await expectNoAxeViolations(page);
    const { caseId, casePath } = await startFromIntake(page, slug, projectId);
    started.push(casePath);
    const naming = { caseId, caseNumber: (await calls.get<CaseDetail>(casePath)).case.number };
    const other = await startPurchase({
      requester: admin.ctx,
      marker: `${run}-other`,
      projectSlug: slug,
    });
    started.push(other.casePath);

    await page.goto(`/projects/${slug}/objects/party/records/${party.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Party ${run}`);
    const cases = page.getByRole("region", { name: "Cases" });
    await expect(rowOf(page, naming.caseNumber)).toBeVisible();
    await expect(cases.getByRole("link", { name: /^Case / })).toHaveCount(1);
    await expectNoAxeViolations(page);
    // "Cases 1", and Open in case list: every state of the party's cases in the case list (RL-15).
    await expect(page.getByRole("heading", { name: "Cases 1" })).toBeVisible();
    await page.getByRole("link", { name: /^Open in case list/ }).click();
    await expect(page).toHaveURL(new RegExp(`view=all.*party_record_id=${party.id}`));
    await expect(rowOf(page, naming.caseNumber)).toBeVisible();
    await expect(rowOf(page, other.caseNumber)).toHaveCount(0);
    await page.goBack();
    await rowOf(page, naming.caseNumber).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases/${naming.caseId}`));

    await page.goto(`/projects/${slug}/cases`);
    await expect(rowOf(page, other.caseNumber)).toBeVisible();
    // The one Filter menu at every width, a sheet on a phone (RL-17).
    await page.getByRole("combobox", { name: "Filter", exact: true }).click();
    await page.getByRole("combobox", { name: "Filter by" }).fill(`Party ${run}`);
    await page.getByRole("option", { name: `Party ${run}`, exact: true }).click();
    await expect(page.getByText(new RegExp(`^Party: Party ${run}$`)).first()).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`party_record_id=${party.id}`));
    await expect(rowOf(page, naming.caseNumber)).toBeVisible();
    await expect(rowOf(page, other.caseNumber)).toHaveCount(0);
    await expectNoAxeViolations(page);
  } finally {
    for (const path of started) await cleanUp(admin.ctx, path);
    await cleanUp(admin.ctx, undefined, slug);
  }
});
