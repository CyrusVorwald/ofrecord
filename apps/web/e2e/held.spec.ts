import { api, type Refused } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, isStart } from "./support/page.ts";
import { dropFiles } from "./support/presses.ts";
import { cleanUp, grantRole, projectWithTemplate, saveDefinition } from "./support/projects.ts";
import { actAs } from "./support/session.ts";

/**
 * Acceptance criterion A3, the web half (docs/assisted-submission.md): the purchase request's
 * vendor check set to `require` holds the start; the requester gives a reason in place, sees the
 * confirmation, and starts the case; Finance sees the reason beside the response. In a project of
 * the test's own, so the shared Purchasing process never gains the hold.
 */
test("a requester starts a case past a held check with a reason the reviewer then sees", async ({
  page,
  browser,
  person,
}) => {
  test.setTimeout(120_000);
  const run = marker();
  const reason = `Northwind is still choosing a trading name ${run}`;
  const admin = await person("admin");
  const project = await projectWithTemplate(admin.ctx, `Held web ${run}`);
  let casePath: string | undefined;
  try {
    const requester = await person("requester");
    await grantRole(admin.ctx, "requester@example.com", "Requester", project.id);
    await grantRole(admin.ctx, "reviewer@example.com", "Finance", project.id);
    await saveDefinition(admin.ctx, project.id, "purchase-request", (current) => ({
      ...current,
      forms: current.forms?.map((f) => ({
        ...f,
        checks: f.checks.map((c) => ({ ...c, setting: "require" as const })),
      })),
    }));
    await actAs(page, requester);
    await page.goto(`/projects/${project.slug}/cases/new`);
    await page.getByRole("textbox", { name: "Item" }).fill(`Chairs ${run}`);
    await page.getByRole("textbox", { name: "Amount" }).fill("1,250.00");
    await page.getByRole("textbox", { name: "Vendor" }).fill(`TBD ${run}`);
    await page.getByRole("textbox", { name: "Reason for the purchase" }).fill(`Chairs ${run}`);
    // The quote, dropped on the form, which the one Submit binds and submits (wave 7).
    await dropFiles(page.getByRole("textbox", { name: "Item" }), [
      { name: `quote-${run}.txt`, mimeType: "text/plain", text: `TBD ${run} quote, 1,250.00 USD.` },
    ]);
    await expect(page.getByRole("button", { name: `Quote Type of quote-${run}.txt` })).toBeVisible({
      timeout: 30_000,
    });
    const start = page.getByRole("button", { name: "Submit request" });
    // The start is held, and the alert says the server's own sentence for it.
    // The press that sends is slowed, so the form's dry run of the start, sent on intent, answers
    // first as it does on a loaded machine; the test reads the answer to the press alone.
    await page.route(
      (url) => /\/cases$/.test(url.pathname) && !url.searchParams.has("dry_run"),
      async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        return route.fallback();
      },
    );
    const answered = page.waitForResponse((r) => isStart(r.request().method(), r.url()));
    await start.click();
    const held = (await (await answered).json()) as Refused;
    expect(held.refusal?.code).toBe("check-held");
    await expect(page.getByRole("alert")).toContainText(held.error.message);
    const group = page.getByRole("group", { name: "Vendor named" });
    await expect(group.getByRole("radio")).toHaveCount(3);
    await expectNoAxeViolations(page);

    // Other with no reason: the field says why.
    await group.getByRole("radio", { name: "Other" }).check();
    await start.click();
    const more = group.getByRole("textbox", { name: "More about the reason" });
    await expect(more).toHaveAccessibleDescription("Enter a reason.");
    await expect(more).toHaveAttribute("aria-invalid", "true");

    // A reason, the confirmation, then the press that sends.
    await more.fill(reason);
    await start.focus();
    await expect(
      page.getByText("This submits past the check Vendor named.", { exact: false }),
    ).toBeVisible();
    await expect(start).toHaveAccessibleDescription(/This submits past the check Vendor named\./);
    await start.click();
    // The case opens, started and submitted in one command.
    await expect(page).toHaveURL(
      new RegExp(`/projects/${project.slug}/cases/[0-9a-f-]{36}(\\?.*)?$`),
    );
    const caseId = new URL(page.url()).pathname.split("/").pop() as string;
    casePath = `/api/v1/projects/${project.id}/cases/${caseId}`;
    expect((await api(requester.ctx).get<{ case: { id: string } }>(casePath)).case.id).toBe(caseId);

    // Finance reads the reason beside the purchase request's response.
    const reviewer = await person("reviewer");
    const reviewing = await browser.newContext();
    await actAs(reviewing, reviewer);
    const finance = await reviewing.newPage();
    await finance.goto(`/projects/${project.slug}/cases/${caseId}?tab=evidence`);
    await expect(
      finance.getByText(`Riley Requester submitted despite this concern. Reason: Other. ${reason}`),
    ).toBeVisible();
    await expectNoAxeViolations(finance);
    await reviewing.close();
  } finally {
    await cleanUp(admin.ctx, casePath, project.slug);
  }
});
