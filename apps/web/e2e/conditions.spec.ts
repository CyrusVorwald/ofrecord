import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { cleanUp, grantRole, projectWithTemplate, saveDefinition } from "./support/projects.ts";
import { conditional, startPurchase, submitDocuments } from "./support/purchase.ts";

/**
 * Acceptance row C10 (docs/core-depth-plan.md) in the web app: the reviewer approves Legal review
 * with the second of two conditions from the decision form, the field described by the hint of the
 * Outcome intended, and the case page lists the condition's two requirements.
 */
test("a reviewer approves with a condition, and the case page lists its requirements", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(150_000);
  const run = marker();
  const admin = await person("admin");
  const requester = await person("requester");
  await person("reviewer");
  const project = await projectWithTemplate(admin.ctx, `Condition ${run}`);
  let casePath: string | undefined;
  try {
    for (const [email, role] of [
      ["requester@example.com", "Requester"],
      ["reviewer@example.com", "Legal"],
    ] as const)
      await grantRole(admin.ctx, email, role, project.id);
    await saveDefinition(admin.ctx, project.id, "purchase-request", (current) => ({
      ...current,
      requirements: current.requirements.map(conditional),
    }));
    const driven = await startPurchase({
      requester: requester.ctx,
      marker: run,
      projectSlug: project.slug,
    });
    casePath = driven.casePath;
    await submitDocuments({ requester: requester.ctx, marker: run, baseURL: origin, ...driven });
    const legal = page.getByRole("region", { name: "Legal review" });
    const text = `Provide the insurance certificate ${run}`;

    await test.step("the decision shows the condition's field with the hint, and asks for it", async () => {
      await signedIn("reviewer");
      await page.goto(`/projects/${project.slug}/cases/${driven.caseId}?requirement=legal`);
      const field = legal.getByRole("textbox", { name: "Condition" });
      await expect(field).toHaveAccessibleDescription(
        "Name what the vendor must send before the order goes out.",
      );
      const button = legal.getByRole("button", { name: "Approve until closed" });
      await button.hover();
      await expect(field).toHaveAccessibleDescription(
        "Name what must come before the case closes.",
      );
      await expect(button).toHaveAccessibleDescription(/needs a condition\./);
      await button.click();
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(field).toHaveAccessibleDescription(/needs a condition\./);
      await field.fill(text);
      await expect(field).not.toHaveAttribute("aria-invalid", "true");
      // The pointer comes back to the button, which asks for the body with the text now.
      await field.hover();
      await button.hover();
      await expect(button).toHaveAccessibleDescription(
        new RegExp(
          `^Approve until closed satisfies Legal review and sets the condition ${text}\\.`,
        ),
      );
      await button.click();
      await expect(legal.getByText("Satisfied", { exact: true })).toBeVisible();
    });

    await test.step("the case page lists the condition's two requirements", async () => {
      // Below 1280 px a requirement is a view of its own; the list is the case's.
      await page.goto(`/projects/${project.slug}/cases/${driven.caseId}`);
      await expect(page.getByText(text, { exact: true })).toBeVisible();
      await expect(page.getByText(`${text} (verification)`, { exact: true })).toBeVisible();
      const detail = await api(admin.ctx).get<CaseDetail>(driven.casePath);
      expect(detail.evaluation.conditions?.[0]).toMatchObject({ text, status: "open" });
      expect(
        detail.evaluation.requirements.find((r) => r.id === "legal-condition-1-provide")
          ?.whyRequired,
      ).toMatch(
        / Name what must come before the case closes\. It blocks the end of the case until it is met\.$/,
      );
      const entries = await api(admin.ctx).get<ListPage<HistoryEntryPublic>>(
        `${casePath}/history?limit=200`,
      );
      expect(entries.items.at(-1)?.sentence).toBe(
        `Rowan Reviewer chose Approve until closed on Legal review: ${text}.`,
      );
    });
  } finally {
    await cleanUp(admin.ctx, casePath, project.slug);
  }
});
