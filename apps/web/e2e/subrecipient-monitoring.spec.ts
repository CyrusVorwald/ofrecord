import type { CaseDetail } from "@ofrecord/schemas";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { cleanUp, grantRole } from "./support/projects.ts";
import { addFile } from "./support/purchase.ts";

// The subrecipient monitoring templates against the running app (docs/subrecipient-monitoring-
// plan.md, T3), in a project of the test's own: both enabled on the project's page, a subaward
// started naming its subrecipient through the intake's Party field with a repeat finding, its site
// visit explained by the rule and the policies, and the subrecipient's page packaging its cases;
// then (T4) an audit year started from the new case page's choice of process, its management
// decision's due sentence, and a sustained finding holding Resolved until its verifier accepts.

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

    // With two processes the new case page's address names the one it starts under.
    await page.goto(`/projects/${slug}/cases/new?process=subaward-monitoring`);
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

test("an audit year starts from the choice of process, its management decision reads its due sentence, and a sustained finding holds resolved until verified", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(240_000);
  const admin = await signedIn("admin");
  const [reviewer, approver, requester] = [
    await person("reviewer"),
    await person("approver"),
    await person("requester"),
  ];
  const calls = api(admin.ctx);
  const run = marker();
  const { id: projectId, slug } = await calls.post<{ id: string; slug: string }>(
    "/api/v1/projects",
    { name: `Audit years ${run}` },
  );
  const started: string[] = [];
  try {
    for (const template of ["subaward-monitoring", "single-audit-follow-up"])
      await calls.post(`/api/v1/projects/${projectId}/enable-template`, { template });
    for (const [email, role] of [
      ["reviewer@example.com", "Grants manager"],
      ["approver@example.com", "Finance director"],
      ["requester@example.com", "Subrecipient liaison"],
    ] as const)
      await grantRole(admin.ctx, email, role, projectId);
    const objects = await calls.get<ListPage<{ id: string; slug: string }>>(
      `/api/v1/objects?project_id=${projectId}`,
    );
    const subrecipient = `Ferncliff Housing Alliance ${run}`;
    const party = await calls.post<{ id: string }>("/api/v1/records", {
      object_id: objects.items.find((o) => o.slug === "party")?.id,
      values: { name: subrecipient, external_id: "DEMO0000FH01" },
    });
    const processes = await calls.get<ListPage<{ id: string; slug: string }>>(
      `/api/v1/projects/${projectId}/processes`,
    );
    const usd = (amount: string) => ({ amount, currency: "USD" });
    const no = { option_id: "no" };
    const subaward = await api(reviewer.ctx).post<CaseDetail>(
      `/api/v1/projects/${projectId}/cases`,
      {
        process_id: processes.items.find((p) => p.slug === "subaward-monitoring")?.id,
        intake_values: {
          party: { record_id: party.id },
          federal_award_date: "2026-01-15",
          period_of_performance_start: "2026-02-01",
          period_of_performance_end: "2027-01-31",
          budget_period_start: "2026-02-01",
          budget_period_end: "2027-01-31",
          amount_obligated: usd("240000"),
          total_obligated: usd("480000"),
          total_committed: usd("480000"),
          latest_audit: { option_id: "material weakness" },
          repeat_finding: { option_id: "yes" },
          fraud_indicators: no,
          open_corrective_action: { option_id: "yes" },
          prior_experience: { option_id: "same" },
          new_personnel_or_systems: no,
          federal_monitoring: { option_id: "none known" },
        },
      },
    );
    started.push(`/api/v1/projects/${projectId}/cases/${subaward.case.id}`);

    // With two processes the new case page asks which; the audit year's form follows.
    await page.goto(`/projects/${slug}/cases/new`);
    const choices = page.getByRole("list", { name: "Processes" });
    for (const name of ["Subaward monitoring", "Single audit follow-up"])
      await expect(choices.getByRole("link", { name })).toBeVisible();
    expect(await axe(page)).toEqual([]);
    // Keyboard first: j to the first, j to the second, Enter to follow it.
    for (const key of ["j", "j", "Enter"]) await page.keyboard.press(key);
    await expect(page).toHaveURL(/\?process=single-audit-follow-up$/);
    await page
      .getByRole("combobox", { name: "Subrecipient", exact: true })
      .selectOption({ label: subrecipient });
    await page
      .getByRole("combobox", { name: "Entity type", exact: true })
      .selectOption({ label: "Nonprofit" });
    await page.getByLabel("Fiscal year end", { exact: true }).fill("2025-12-31");
    await page
      .getByRole("textbox", { name: "Federal expenditures (optional)", exact: true })
      .fill("2900000.00");
    await page
      .getByRole("textbox", { name: "Assistance listings (optional)", exact: true })
      .fill("93.568");
    await page.getByRole("button", { name: "Start case" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases/[0-9a-f-]{36}$`));
    const caseId = page.url().split("/").pop() as string;
    const casePath = `/api/v1/projects/${projectId}/cases/${caseId}`;
    started.push(casePath);
    const { case: year } = await calls.get<CaseDetail>(casePath);

    // The subrecipient's page lists its subaward and its audit year.
    await page.goto(`/projects/${slug}/objects/party/records/${party.id}`);
    const cases = page.getByRole("region", { name: "Cases" });
    for (const n of [subaward.case.number, year.number])
      await expect(cases.getByRole("link", { name: new RegExp(`^Case ${n} `) })).toBeVisible();

    // The grants manager obtains the audit, the FAC's acceptance five months ago, and finds a finding on our subaward.
    const accepted = new Date();
    accepted.setUTCMonth(accepted.getUTCMonth() - 5);
    const file = (by: typeof reviewer, type: string, requirementId: string, text: string) =>
      addFile({
        requester: by.ctx,
        baseURL: origin,
        projectId,
        casePath,
        type,
        name: `${type} ${run}`,
        fileName: `${type}-${run}.txt`,
        contentType: "text/plain",
        bytes: Buffer.from(text),
        requirementId,
      });
    const edit = async (values: Record<string, unknown>) => {
      const patched = await reviewer.ctx.patch(`/api/v1/records/${year.record_id}`, {
        data: { values },
      });
      expect(patched.ok(), await patched.text()).toBe(true);
    };
    const decide = (by: typeof reviewer, requirementId: string, outcome: string, extra = {}) =>
      api(by.ctx).post(`${casePath}/decide`, { requirement_id: requirementId, outcome, ...extra });
    await file(
      reviewer,
      "single-audit-reporting-package",
      "audit-obtained",
      `Reporting package ${run}`,
    );
    await edit({ audit_accepted: accepted.toISOString().slice(0, 10) });
    await decide(reviewer, "audit-obtained", "Accept");
    await edit({ findings_on_subaward: { option_id: "yes" } });
    await decide(reviewer, "audit-review", "Accept");

    const read = async () => calls.get<CaseDetail>(casePath);
    const due = (await read()).evaluation.requirements.find(
      (r) => r.id === "management-decision",
    )?.dueSentence;
    expect(due).toMatch(/^It is due on \d{1,2} \w+ \d{4}, 6 months after Audit accepted\.$/);
    await signedIn("approver");
    await page.goto(`/projects/${slug}/cases/${caseId}?requirement=management-decision`);
    await expect(page.getByText(due as string)).toBeVisible();
    expect(await axe(page)).toEqual([]);

    // A7: sustained with corrective action, the year is not resolved until the grants manager verifies it.
    const condition = `Carry out the corrective action for finding 2026-002 ${run}`;
    await file(
      approver,
      "management-decision-letter",
      "management-decision",
      `Management decision ${run}`,
    );
    await decide(approver, "management-decision", "Sustain with corrective action", {
      condition_text: condition,
    });
    await decide(approver, "records-adjusted", "Acknowledge");
    const held = await read();
    expect(held.case.final_state).toBeNull();
    expect(held.evaluation.milestones.find((m) => m.id === "resolved")?.blockedBy).toEqual([
      "management-decision-condition-1-verify",
    ]);
    const provide = "management-decision-condition-1-provide";
    await file(requester, "financial-report", provide, `Corrective action ${run}`);
    await decide(requester, provide, "Submit");
    expect((await read()).case.final_state).toBeNull();

    // The page says what Resolved waits for, as the engine words it for the grants manager.
    await signedIn("reviewer");
    const waits = (await api(reviewer.ctx).get<CaseDetail>(casePath)).evaluation.milestones.find(
      (m) => m.id === "resolved",
    )?.explanation;
    expect(waits).toMatch(/^The Resolved milestone waits for the condition /);
    await page.goto(`/projects/${slug}/cases/${caseId}`);
    await expect(page.getByText(waits as string)).toBeVisible();
    await page.goto(
      `/projects/${slug}/cases/${caseId}?requirement=management-decision-condition-1-verify`,
    );
    const verify = page.getByRole("region", { name: `${condition} (verification)` });
    await verify.getByRole("button", { name: "Accept" }).click();
    await expect(verify.getByText("Satisfied", { exact: true })).toBeVisible();
    await expect.poll(async () => (await read()).case.final_state).toBe("approved");
  } finally {
    for (const path of started) await cleanUp(admin.ctx, path);
    await cleanUp(admin.ctx, undefined, slug);
  }
});
