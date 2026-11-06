import type { CaseDetail } from "@ofrecord/schemas";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker, onlyWorkOn, test } from "./support/fixtures.ts";
import { magicLink } from "./support/mailpit.ts";
import { chooseRecord, expectNoAxeViolations, startFromIntake } from "./support/page.ts";
import { cleanUp, grantRole } from "./support/projects.ts";
import { addFile } from "./support/purchase.ts";
import {
  addOnPage,
  awardedSubaward,
  emailTo,
  participantSubject,
  returnQuarter1,
} from "./support/subaward.ts";
import { inboxRow } from "./support/work.ts";

// The subrecipient monitoring templates against the running app (docs/subrecipient-monitoring-
// plan.md, T3), in a project of the test's own: both enabled on the project's page, a subaward
// started naming its subrecipient through the intake's Party field with a repeat finding, its site
// visit explained by the rule and the policies, and the subrecipient's page packaging its cases;
// then (T4) an audit year started from the new case page's choice of process, its management
// decision's due sentence, and a sustained finding holding Resolved until its verifier accepts,
// the subrecipient's person providing its corrective action from her link; then (External
// Participants plan, EP3) her returned Quarter 1 reports sent again from her phone, the review in
// the grants manager's work, her Party's People with what disabling her would close, and a Party
// with no one invited saying so.

/** The inbox the participants' emails reach; the tests that read it skip without one outside CI. */
const mailpit = () => {
  const url = requireService("MAILPIT_URL");
  test.skip(!url, "MAILPIT_URL is not set, so there is no inbox to read the email from.");
  return url as string;
};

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
    for (const name of ["Subaward monitoring", "Single audit follow-up"]) {
      // Templates open from New process (AU-12); enabling one opens its process's page.
      await page.goto(`/settings/projects/${slug}`);
      await page.getByRole("button", { name: "New process" }).click();
      await page.getByRole("tab", { name: "From a template" }).click();
      const template = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("heading", { name, level: 3 }) });
      await template.getByRole("button", { name: "Enable" }).click();
      await expect(page.getByRole("heading", { name, level: 1 })).toBeFocused({ timeout: 20_000 });
      await expect(page.getByRole("heading", { name: "Verification report" })).toBeVisible();
      await expectNoAxeViolations(page);
    }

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
    await chooseRecord(page.getByRole("combobox", { name: "Subrecipient's name" }), subrecipient);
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
    await expectNoAxeViolations(page);
    const { caseId, casePath } = await startFromIntake(page, slug, projectId);
    started.push(casePath);
    const { case: subaward } = await calls.get<CaseDetail>(casePath);

    // The site visit applies by the table's rule 5, under its own policies and the table's.
    await page.goto(`/projects/${slug}/cases/${caseId}?requirement=site-visit`);
    await expect(
      page.getByText(
        "Site visit applies when Monitoring level is high, under 2 CFR 200.332(f), Subrecipient monitoring procedures, and 2 CFR 200.332(c). Repeat finding is yes. Monitoring level is high: rule 5 matched. A repeat finding shows corrective action did not hold.",
      ),
    ).toBeVisible();
    await expectNoAxeViolations(page);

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
    // From the project's menu in Cases, followed in a toast (wave 7, RL-12).
    await cases.getByRole("button", { name: /^Actions for the cases in / }).click();
    await page.getByRole("menuitem", { name: "Audit package for these cases" }).click();
    await expect(page.getByText("Audit package ready")).toBeVisible({ timeout: READY_MS });
    const download = page.getByRole("button", { name: "Download" });
    const saved = page.waitForEvent("download");
    await download.click();
    expect((await saved).suggestedFilename()).toMatch(/\.zip$/);
    await expectNoAxeViolations(page);
  } finally {
    for (const path of started) await cleanUp(admin.ctx, path);
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("an audit year starts from the choice of process, its management decision reads its due sentence, and a sustained finding holds resolved until verified", async ({
  page,
  browser,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(240_000);
  const inbox = mailpit();
  const admin = await signedIn("admin");
  const [reviewer, approver] = [await person("reviewer"), await person("approver")];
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
    const dana = `dana-${run}@ferncliff.example`;
    await calls.post(`/api/v1/records/${party.id}/participants`, {
      email: dana,
      display_name: "Dana Reyes",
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
    await expectNoAxeViolations(page);
    // Keyboard first: j to the first, j to the second, Enter to follow it.
    for (const key of ["j", "j", "Enter"]) await page.keyboard.press(key);
    await expect(page).toHaveURL(/\?process=single-audit-follow-up$/);
    await chooseRecord(
      page.getByRole("combobox", { name: "Subrecipient", exact: true }),
      subrecipient,
    );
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
    const { caseId, casePath } = await startFromIntake(page, slug, projectId);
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
    expect(due).toMatch(
      /^It is due on \d{1,2} \w+ \d{4}, 6 months after Audit accepted \(\d{1,2} \w+ \d{4}\)\.$/,
    );
    await signedIn("approver");
    await page.goto(`/projects/${slug}/cases/${caseId}?requirement=management-decision`);
    await expect(page.getByText(due as string)).toBeVisible();
    await expectNoAxeViolations(page);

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
    // The subrecipient's person provides the corrective action from the page her email opens.
    const org = (await calls.get<{ organization: { name: string } }>("/api/v1/whoami")).organization
      .name;
    const asked = await emailTo(inbox, dana, /^Meet a condition for /);
    const theirs = await browser.newContext();
    try {
      const hers = await theirs.newPage();
      await hers.goto(magicLink(asked.Text) as string);
      // A short heading, the condition's own words quoted under it (ET-10).
      await expect(hers.getByRole("heading", { level: 1 })).toHaveText(
        `${org} asks ${subrecipient} to meet a condition.`,
      );
      await expect(hers.locator("blockquote")).toHaveText(condition);
      // The condition names no type: she may send any type the process takes that an outside
      // party sends, by default every one (review B2), never one only the organization holds.
      // One type alone is said, not offered as a list of one (ET-10).
      const type = hers.locator("#upload-type");
      const offered = (await type.locator("option").count())
        ? await type.locator("option").allTextContents()
        : [(await type.textContent()) ?? ""];
      expect(offered).toContain("Single audit reporting package");
      expect(offered).not.toContain("Site visit report");
      expect(offered).not.toContain("Management decision letter");
      await addOnPage(hers, "corrective-action-plan.pdf", run, "Single audit reporting package");
      await hers.getByRole("button", { name: "Submit" }).click();
      await expect(hers.getByRole("heading", { level: 1 })).toHaveText("Sent");
    } finally {
      await theirs.close();
    }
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
    const verify = page.getByRole("region", {
      name: `Confirm the condition was met: ${condition}`,
    });
    await verify.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(verify.getByText("Satisfied", { exact: true })).toBeVisible();
    await expect.poll(async () => (await read()).case.final_state).toBe("approved");
  } finally {
    for (const path of started) await cleanUp(admin.ctx, path);
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("the subrecipient's person sends returned reports again from her phone, the grants manager's work shows the review, and a party with no one invited says so", async ({
  page,
  browser,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(300_000);
  const inbox = mailpit();
  const admin = await signedIn("admin");
  const [reviewer, approver] = [await person("reviewer"), await person("approver")];
  const calls = api(admin.ctx);
  const run = marker();
  const { id: projectId, slug } = await calls.post<{ id: string; slug: string }>(
    "/api/v1/projects",
    { name: `Participants ${run}` },
  );
  const started: string[] = [];
  try {
    await calls.post(`/api/v1/projects/${projectId}/enable-template`, {
      template: "subaward-monitoring",
    });
    await grantRole(admin.ctx, "reviewer@example.com", "Grants manager", projectId);
    await grantRole(admin.ctx, "approver@example.com", "Finance director", projectId);
    const org = (await calls.get<{ organization: { name: string } }>("/api/v1/whoami")).organization
      .name;
    const objects = await calls.get<ListPage<{ id: string; slug: string }>>(
      `/api/v1/objects?project_id=${projectId}`,
    );
    const partyNamed = (name: string) =>
      calls.post<{ id: string }>("/api/v1/records", {
        object_id: objects.items.find((o) => o.slug === "party")?.id,
        values: { name, kind: { option_id: "organization" } },
      });
    const ferncliffName = `Ferncliff Housing Alliance ${run}`;
    const marrowName = `Marrow Hill Senior Services ${run}`;
    const [ferncliff, marrow] = [await partyNamed(ferncliffName), await partyNamed(marrowName)];
    const dana = `dana-${run}@ferncliff.example`;
    await calls.post(`/api/v1/records/${ferncliff.id}/participants`, {
      email: dana,
      display_name: "Dana Reyes",
    });
    const award = (partyId: string) =>
      awardedSubaward({
        starter: admin.ctx,
        reviewer: reviewer.ctx,
        approver: approver.ctx,
        baseURL: origin,
        projectId,
        partyId,
        marker: run,
      });
    const subaward = await award(ferncliff.id);
    started.push(subaward.path);
    // Quarter 1 has ended, so its reports are asked; the later quarters wait for their ends.
    const subject = participantSubject(
      { act: "Submit", requirement: "Quarter 1 reports" },
      ferncliffName,
    );

    // Dana sends Quarter 1 reports from her phone, as the page her email opens shows them.
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const hers = await phone.newPage();
      const firstAsk = await emailTo(inbox, dana, subject);
      // Who asks is who it is from, the organization's name while it has no short one (O1).
      expect(firstAsk.From.Name).toBe(`${org} via OfRecord`);
      await hers.goto(magicLink(firstAsk.Text) as string);
      await addOnPage(hers, "financial.pdf", run, "Financial report");
      await addOnPage(hers, "performance-july.pdf", run, "Performance report");
      await hers.getByRole("button", { name: "Submit" }).click();
      await expect(hers.getByRole("heading", { level: 1 })).toHaveText("Sent");

      // The review waits in Rowan Reviewer's work.
      await signedIn("reviewer");
      await onlyWorkOn(page, subaward.id);
      await page.goto("/work");
      await expect(inboxRow(page, subaward.number)).toContainText("Quarter 1 review");
      await expectNoAxeViolations(page);
      await returnQuarter1(reviewer.ctx, subaward.path);

      // Ferncliff's page lists Dana among its People; Disable says the case that asks her would
      // wait on no one, and Cancel leaves her be.
      await signedIn("admin");
      await page.goto(`/projects/${slug}/objects/party/records/${ferncliff.id}`);
      const people = page.getByRole("region", { name: /^People 1$/ });
      await expect(people.getByRole("listitem")).toContainText(`Dana Reyes${dana}`);
      await people.getByRole("button", { name: "Disable Dana Reyes" }).click();
      await page.getByRole("menuitem", { name: "Disable" }).click();
      // It asks first in a dialog over the page (wave 7, FB-4).
      const confirm = page.getByRole("alertdialog");
      await expect(
        confirm.getByText(
          "Disable Dana Reyes. Their links stop working, and the open case that asks them waits on no one until someone else is invited.",
        ),
      ).toBeVisible();
      await expectNoAxeViolations(page);
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await expect(confirm).toBeHidden();

      // Her new link: the reason, the ask, her two files (the one sent back struck), then the
      // report for the whole quarter.
      // Her Return replies in the ask's thread, after her receipt, and says why (outside O1, O2).
      const back = await emailTo(inbox, dana, /^Re: Submit: Quarter 1 reports for .*$/, 2);
      expect(back.Text).toContain("> The performance report covers July only.");
      await hers.goto(magicLink(back.Text) as string);
      await expect(hers.getByText("The performance report covers July only.")).toBeVisible();
      await expect(hers.getByText("Send a performance report for the whole quarter")).toBeVisible();
      const asked = hers
        .locator("section")
        .filter({ has: hers.getByRole("heading", { name: "Asked for", exact: true }) });
      for (const file of ["financial.pdf", "performance-july.pdf"])
        await expect(asked.getByRole("link", { name: file })).toBeVisible();
      await expect(asked.locator("del")).toContainText("performance-july.pdf");
      await addOnPage(hers, "performance-quarter.pdf", run, "Performance report");
      await hers.getByRole("button", { name: "Submit" }).click();
      await expect(hers.getByRole("heading", { level: 1 })).toHaveText("Sent");
    } finally {
      await phone.close();
    }

    // Marrow Hill has no one invited: its Quarter 1 reports say so, linking to its People.
    const unasked = await award(marrow.id);
    started.push(unasked.path);
    await page.goto(`/projects/${slug}/cases/${unasked.id}?requirement=q1-reports`);
    await page
      .getByRole("link", { name: `No one at ${marrowName} is invited.`, exact: true })
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/objects/party/records/${marrow.id}\\?invite=true#people$`),
    );
    // The invite opens as the page does, a dialog over it (wave 7, CT-3).
    await expect(
      page.getByRole("dialog", { name: "Invite someone" }).getByRole("textbox", { name: "Email" }),
    ).toBeVisible();
    await expectNoAxeViolations(page);
  } finally {
    for (const path of started) await cleanUp(admin.ctx, path);
    await cleanUp(admin.ctx, undefined, slug);
  }
});
