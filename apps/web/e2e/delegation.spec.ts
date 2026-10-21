import type { HistoryEntryPublic } from "@ofrecord/schemas";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker, onlyWorkOn, test } from "./support/fixtures.ts";
import { isDecide } from "./support/page.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";
import { startPurchase, submitDocuments } from "./support/purchase.ts";

/**
 * Acceptance row C11 (docs/core-depth-plan.md) in the web app, in a project of the test's own: Ada
 * Approver, going away, delegates approvals to Rowan Reviewer in Settings, Delegations; Rowan finds
 * the approval in My work marked for Ada, decides it for Ada, and the history records both.
 */
test("an approver delegates approvals in settings, and the delegate decides for them", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(150_000);
  const run = marker();
  const admin = await person("admin");
  const requester = await person("requester");
  const reviewer = await person("reviewer");
  const approver = await person("approver");
  const projectName = `Delegation ${run}`;
  const project = await projectWithTemplate(admin.ctx, projectName);
  let casePath: string | undefined;
  let delegationId: string | undefined;
  try {
    for (const [email, role] of [
      ["requester@example.com", "Requester"],
      ["reviewer@example.com", "Finance"],
      ["reviewer@example.com", "Legal"],
      ["approver@example.com", "Approver"],
    ] as const)
      await grantRole(admin.ctx, email, role, project.id);
    const driven = await startPurchase({
      requester: requester.ctx,
      marker: run,
      projectSlug: project.slug,
    });
    casePath = driven.casePath;
    await submitDocuments({ requester: requester.ctx, marker: run, baseURL: origin, ...driven });
    for (const requirement_id of ["budget", "legal"])
      await api(reviewer.ctx).post(`${casePath}/decide`, { requirement_id, outcome: "Approve" });

    await test.step("Ada delegates approvals to Rowan in Settings, Delegations", async () => {
      await signedIn("approver");
      // Settings opens on the approver's own notifications; Delegations is beside it.
      await page.goto("/settings");
      await expect(page).toHaveURL(/\/settings\/notifications$/);
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("link", { name: "Delegations" })
        .click();
      await expect(page).toHaveURL(/\/settings\/delegations$/);
      await page.getByRole("button", { name: "Delegate", expanded: false }).click();
      const form = page.getByRole("form", { name: "Delegate decisions" });
      const projects = form.getByRole("combobox", { name: "Project" });
      if (await projects.count()) await projects.selectOption({ label: projectName });
      await form.getByRole("combobox", { name: "To" }).selectOption({ label: "Rowan Reviewer" });
      await form.getByRole("checkbox", { name: "Approvals" }).check();
      const ends = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      await form.getByLabel("Until").fill(ends);
      const [answer] = await Promise.all([
        page.waitForResponse(
          (r) => r.url().endsWith("/delegations") && r.request().method() === "POST",
        ),
        form.getByRole("button", { name: "Delegate" }).click(),
      ]);
      expect(answer.status()).toBe(201);
      delegationId = ((await answer.json()) as { id: string }).id;
      const row = page.locator(`#delegation-${delegationId}-row`);
      await expect(row).toBeFocused();
      await expect(row).toContainText(
        /^You delegated approvals to Rowan Reviewer until \d{1,2} \w+ \d{4}\./,
      );
    });

    await test.step("Rowan finds the approval in My work, marked for Ada", async () => {
      await page.context().clearCookies();
      await signedIn("reviewer");
      await onlyWorkOn(page, driven.caseId);
      await page.goto("/work");
      const row = page.getByRole("listitem").filter({ hasText: "Approval" });
      await expect(row.getByText("For Ada Approver")).toBeVisible();
      await row.getByRole("link").click();
    });

    await test.step("a misspelled on_behalf_of is refused, never recorded as Rowan's own approval", async () => {
      const ada = await api(approver.ctx).get<{ actor: { id: string } }>("/api/v1/whoami");
      const history = async () =>
        (await api(admin.ctx).get<ListPage<HistoryEntryPublic>>(`${casePath}/history?limit=200`))
          .items.length;
      const before = await history();
      const answer = await reviewer.ctx.post(`${casePath}/decide`, {
        data: { requirement_id: "approval", outcome: "Approve", on_behalf_ofx: ada.actor.id },
      });
      expect(answer.status()).toBe(400);
      expect(await answer.json()).toMatchObject({
        error: {
          code: "invalid",
          message:
            "This request has a field OfRecord does not accept: on_behalf_ofx. Did you mean on_behalf_of?",
        },
        issues: [
          {
            path: ["on_behalf_ofx"],
            message: "OfRecord does not know this field. Did you mean on_behalf_of?",
            code: "unknown_field",
          },
        ],
      });
      expect(await history()).toBe(before);
    });

    await test.step("Rowan decides it for Ada, and the history records both", async () => {
      const approval = page.getByRole("region", { name: "Approval" });
      await expect(
        approval.getByText(/^Ada Approver delegated approvals to you until \d{1,2} \w+ \d{4}\.$/),
      ).toBeVisible();
      await expect(approval.getByText("Decide for Ada Approver")).toBeVisible();
      const approve = approval.getByRole("button", { name: "Approve" });
      await expect(approve).toHaveAccessibleDescription(/.+/);
      const [answer] = await Promise.all([
        page.waitForResponse((r) => isDecide(r.url())),
        approve.click(),
      ]);
      expect(answer.status()).toBe(200);
      const entries = await api(admin.ctx).get<ListPage<HistoryEntryPublic>>(
        `${casePath}/history?limit=200`,
      );
      expect(entries.items.at(-1)?.sentence).toBe(
        "Rowan Reviewer chose Approve on Approval for Ada Approver. The case ended as approved.",
      );
    });
  } finally {
    if (delegationId)
      await api(approver.ctx)
        .post(`/api/v1/projects/${project.id}/delegations/${delegationId}/revoke`)
        .catch(() => {});
    await cleanUp(admin.ctx, casePath, project.slug);
  }
});
