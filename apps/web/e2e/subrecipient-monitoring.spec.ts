import type { CaseDetail } from "@ofrecord/schemas";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { cleanUp } from "./support/projects.ts";

// The subrecipient monitoring templates against the running app (docs/subrecipient-monitoring-
// plan.md, T3), in a project of the test's own: both enabled on the project's page, a subaward
// started naming its subrecipient through the intake's Party field with a repeat finding, its site
// visit explained by the rule and the policies, and the subrecipient's page packaging its cases.

/** Long enough for a render that waits its turn behind the other tests' packages. */
const READY_MS = 120_000;

test("both templates enable, a subaward names its subrecipient, its site visit says why, and the subrecipient's cases package", async ({
  page,
  signedIn,
}) => {
  test.setTimeout(READY_MS + 120_000);
  const admin = await signedIn("admin");
  const calls = api(admin.ctx);
  const run = marker();
  const { id: projectId, slug } = await calls.post<{ id: string; slug: string }>(
    "/api/v1/projects",
    { name: `Subrecipients ${run}` },
  );
  const started: string[] = [];
  try {
    await page.goto(`/settings/projects/${slug}`);
    for (const name of ["Subaward monitoring", "Single audit follow-up"]) {
      const template = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("heading", { name, level: 3 }) });
      await template.getByRole("button", { name: "Enable" }).click();
      await expect(template).toContainText("Enabled");
      await expect(template.getByRole("heading", { name: "Verification report" })).toBeFocused();
    }
    expect(await axe(page)).toEqual([]);

    const objects = await calls.get<ListPage<{ id: string; slug: string }>>(
      `/api/v1/objects?project_id=${projectId}`,
    );
    const subrecipient = `Kettle Basin Pantry ${run}`;
    const party = await calls.post<{ id: string }>("/api/v1/records", {
      object_id: objects.items.find((o) => o.slug === "party")?.id,
      values: { name: subrecipient, external_id: "DEMO0000KB01" },
    });

    await page.goto(`/projects/${slug}/cases/new`);
    // The new case page starts under the project's first process, Subaward monitoring.
    await page
      .getByRole("combobox", { name: "Subrecipient's name" })
      .selectOption({ label: subrecipient });
    const dates: [string, string][] = [
      ["Federal award date", "2026-06-01"],
      ["Subaward period of performance start date", "2026-07-01"],
      ["Subaward period of performance end date", "2027-06-30"],
      ["Subaward budget period start date", "2026-07-01"],
      ["Subaward budget period end date", "2027-06-30"],
    ];
    for (const [label, day] of dates) await page.getByLabel(label, { exact: true }).fill(day);
    for (const label of [
      "Amount of Federal funds obligated in the subaward",
      "Total amount of Federal funds obligated to the subrecipient by the pass-through entity",
      "Total amount of the Federal award committed to the subrecipient by the pass-through entity",
    ])
      await page.getByRole("textbox", { name: label, exact: true }).fill("120,000.00");
    const choices: [string, string][] = [
      ["Latest audit", "Clean"],
      ["Repeat finding", "Yes"],
      ["Fraud indicators", "No"],
      ["Open corrective action", "No"],
      ["Prior experience", "Same"],
      ["New personnel or systems", "No"],
      ["Federal monitoring", "None known"],
    ];
    for (const [label, option] of choices)
      await page
        .getByRole("combobox", { name: label, exact: true })
        .selectOption({ label: option });
    expect(await axe(page)).toEqual([]);
    await page.getByRole("button", { name: "Start case" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases/[0-9a-f-]{36}$`));
    const caseId = page.url().split("/").pop() as string;
    const casePath = `/api/v1/projects/${projectId}/cases/${caseId}`;
    started.push(casePath);
    const { case: subaward } = await calls.get<CaseDetail>(casePath);

    // The site visit applies by the table's rule 5, under its own policies and the table's.
    await page.goto(`/projects/${slug}/cases/${caseId}?requirement=site-visit`);
    await expect(
      page.getByText(
        "Site visit applies when Monitoring level is high, under 2 CFR 200.332(f), Subrecipient monitoring procedures, and 2 CFR 200.332(c). Repeat finding is yes. Monitoring level is high: rule 5 matched. A repeat finding shows corrective action did not hold.",
      ),
    ).toBeVisible();
    expect(await axe(page)).toEqual([]);

    // The subrecipient's fiscal year, started through the API, joins its subaward on its page.
    const processes = await calls.get<ListPage<{ id: string; slug: string }>>(
      `/api/v1/projects/${projectId}/processes`,
    );
    const year = await calls.post<CaseDetail>(`/api/v1/projects/${projectId}/cases`, {
      process_id: processes.items.find((p) => p.slug === "single-audit-follow-up")?.id,
      intake_values: {
        party: { record_id: party.id },
        entity_type: { option_id: "nonprofit" },
        fiscal_year_end: "2026-06-30",
      },
    });
    started.push(`/api/v1/projects/${projectId}/cases/${year.case.id}`);

    await page.goto(`/projects/${slug}/objects/party/records/${party.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(subrecipient);
    const cases = page.getByRole("region", { name: "Cases" });
    for (const n of [subaward.number, year.case.number])
      await expect(
        cases.getByRole("link").filter({ hasText: new RegExp(`^Case ${n}\\D`) }),
      ).toBeVisible();
    await cases.getByRole("button", { name: "Audit package for these cases" }).click();
    const download = cases.getByRole("button", { name: /^Download the package as of/ });
    await expect(download).toBeVisible({ timeout: READY_MS });
    const saved = page.waitForEvent("download");
    await download.click();
    expect((await saved).suggestedFilename()).toMatch(/\.zip$/);
    expect(await axe(page)).toEqual([]);
  } finally {
    for (const path of started) await cleanUp(admin.ctx, path);
    await cleanUp(admin.ctx, undefined, slug);
  }
});
