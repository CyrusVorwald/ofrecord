import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker, onlyWorkOn, test } from "./support/fixtures.ts";
import { cleanUp, grantRole, projectWithTemplate, saveDefinition } from "./support/projects.ts";
import { startPurchase, submitDocuments } from "./support/purchase.ts";
import { assignFromMenu } from "./support/work.ts";

/**
 * Acceptance rows C6 and C7 (docs/core-depth-plan.md) in the web app, in a project of the test's
 * own whose Legal review takes a veto and asks a pool of Rowan Reviewer and Ada Approver: Ada takes
 * the review from My work and releases it on the case page; Rowan vetoes it; the Admin overrides
 * the veto with a reason, its confirmation shown before it is sent.
 */
test("a member takes and releases a pool, and the admin overrides a veto with a reason", async ({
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
  await person("approver");
  const project = await projectWithTemplate(admin.ctx, `Veto ${run}`);
  let casePath: string | undefined;
  try {
    for (const [email, role] of [
      ["requester@example.com", "Requester"],
      ["reviewer@example.com", "Finance"],
      ["reviewer@example.com", "Legal"],
      ["approver@example.com", "Legal"],
    ] as const)
      await grantRole(admin.ctx, email, role, project.id);
    await saveDefinition(admin.ctx, project.id, "purchase-request", (current) => ({
      ...current,
      requirements: current.requirements.map((r) =>
        r.id === "legal"
          ? {
              ...r,
              outcomes: [
                { name: "Approve", effect: "satisfies" },
                { name: "Veto", effect: "vetoes" },
              ],
            }
          : r,
      ),
    }));
    const driven = await startPurchase({
      requester: requester.ctx,
      marker: run,
      projectSlug: project.slug,
    });
    casePath = driven.casePath;
    await submitDocuments({ requester: requester.ctx, marker: run, baseURL: origin, ...driven });
    const casePage = `/projects/${project.slug}/cases/${driven.caseId}`;
    const legal = page.getByRole("region", { name: "Legal review" });

    await test.step("Ada takes the legal review from My work", async () => {
      await signedIn("approver");
      await onlyWorkOn(page, driven.caseId);
      await page.goto("/work");
      const row = page
        .getByRole("region", { name: "Waiting on you" })
        .getByRole("listitem")
        .filter({ hasText: "Legal review" });
      const link = row.getByRole("link");
      // A pool no one took shows no owner on its row; the row's menu takes it.
      await expect(row.getByRole("img", { name: /^Assigned to/ })).toHaveCount(0);
      await link.click({ button: "right" });
      await assignFromMenu(page);
      // The row keeps its place, says whose it is, and focus returns to it.
      await expect(row.getByRole("img", { name: "Assigned to you" })).toBeVisible();
      await expect(link).toBeFocused();
    });

    await test.step("on the case page she releases it, and it is the pool's again", async () => {
      await page.goto(`${casePage}?requirement=legal`);
      await expect(legal.getByText("You assigned yourself this requirement.")).toBeVisible();
      await expect(legal.getByText("Assigned to you", { exact: true })).toBeVisible();
      await legal.getByRole("button", { name: "Unassign me" }).click();
      await expect(legal.getByText("Unassigned", { exact: true })).toBeVisible();
      await expect(legal.getByRole("button", { name: "Assign to me" })).toBeVisible();
      const entries = await api(admin.ctx).get<ListPage<HistoryEntryPublic>>(
        `${casePath}/history?limit=200`,
      );
      expect(entries.items.slice(-2).map((e) => e.sentence)).toEqual([
        "Ada Approver assigned themselves Legal review.",
        "Ada Approver unassigned themselves from Legal review.",
      ]);
    });

    await test.step("Rowan vetoes; the admin overrides it with a reason, confirmed first", async () => {
      await api(reviewer.ctx).post(`${casePath}/decide`, {
        requirement_id: "legal",
        outcome: "Veto",
        rationale: `The indemnity is missing ${run}.`,
      });
      await page.context().clearCookies();
      await signedIn("admin");
      await page.goto(`${casePage}?requirement=legal`);
      await expect(legal.getByText("Vetoed", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Actions for Legal review" }).click();
      await page.getByRole("menuitem", { name: "Override veto" }).click();
      const form = page.getByRole("dialog", { name: "Override veto" });
      const reason = `Covered by the master agreement ${run}`;
      const sent: string[] = [];
      page.on("request", (r) => {
        if (r.url().includes("/override-veto")) sent.push(r.url());
      });
      // A press with no reason asks for the dry run alone, whose problem lands at the field and
      // clears as the reason is written.
      const field = form.getByRole("textbox", { name: "Reason" });
      const button = form.getByRole("button", { name: "Override veto" });
      await button.click();
      await expect(field).toHaveAttribute("aria-invalid", "true");
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.every((url) => url.includes("dry_run=true"))).toBe(true);
      await field.fill(reason);
      await expect(field).not.toHaveAttribute("aria-invalid", "true");
      // The pointer leaves the act and comes back: on a phone's sheet the act does not move from
      // under it after the first press, so resting on it again means entering it again.
      await field.hover();
      await button.hover();
      await expect(button).toHaveAccessibleDescription(
        `Overriding the veto on Legal review returns Legal review to open. Waiting on Rowan Reviewer for Budget review and on Rowan Reviewer or Ada Approver for Legal review. Reason: ${reason}.`,
      );
      await button.click();
      await expect(form).toHaveCount(0);
      await expect(legal.getByText("Open", { exact: true })).toBeVisible();
      // Sent once, and once applied nothing asks for its dry run again.
      expect(sent.filter((url) => !url.includes("dry_run")).length).toBe(1);
      expect(sent.at(-1)).not.toContain("dry_run");
      const detail = await api(admin.ctx).get<CaseDetail>(driven.casePath);
      expect(detail.evaluation.requirements.find((r) => r.id === "legal")?.status).toBe("open");
      const entries = await api(admin.ctx).get<ListPage<HistoryEntryPublic>>(
        `${casePath}/history?limit=200`,
      );
      expect(entries.items.at(-1)?.sentence).toBe(
        `You overrode the veto on Legal review: ${reason}.`,
      );
    });
  } finally {
    await cleanUp(admin.ctx, casePath, project.slug);
  }
});
