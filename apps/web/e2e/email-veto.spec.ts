import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker as runMarker, test } from "./support/fixtures.ts";
import { decidedBy, emailedLink } from "./support/mailpit.ts";
import { decideBar, scanStatic } from "./support/page.ts";
import { cleanUp, grantRole, projectWithTemplate, saveDefinition } from "./support/projects.ts";
import { startPurchase, submitDocuments } from "./support/purchase.ts";

/**
 * Acceptance row C6 from the emailed page (docs/core-depth-plan.md; Principle 5): a reviewer vetoes
 * Legal review from the emailed link on a phone with JavaScript off, the veto's reason required as
 * any reason is. Runs in the phone-no-js project only, in a project of the test's own whose Legal
 * review takes a veto.
 */
const reviewerAddress = "reviewer@example.com";

test("a reviewer vetoes from the emailed page with JavaScript off, giving the reason it needs", async ({
  page,
  browser,
  person,
  origin,
}) => {
  test.setTimeout(150_000);
  const mailpitUrl = requireService("MAILPIT_URL");
  test.skip(!mailpitUrl, "MAILPIT_URL is not set, so there is no inbox to read the email from.");
  const inbox = mailpitUrl as string;
  const run = runMarker();
  const admin = await person("admin");
  const requester = await person("requester");
  // Signed in once, so the reviewer is an active Member a role can be granted to.
  await person("reviewer");
  const project = await projectWithTemplate(admin.ctx, `Email veto ${run}`);
  let casePath: string | undefined;
  try {
    const driven =
      await test.step("Legal review takes a veto and asks the reviewer alone", async () => {
        await grantRole(admin.ctx, "requester@example.com", "Requester", project.id);
        await grantRole(admin.ctx, reviewerAddress, "Legal", project.id);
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
        const started = await startPurchase({
          requester: requester.ctx,
          marker: run,
          projectSlug: project.slug,
        });
        casePath = started.casePath;
        await submitDocuments({
          requester: requester.ctx,
          marker: run,
          baseURL: origin,
          ...started,
        });
        return started;
      });

    const { link, secretPath } = await test.step("find the reviewer's email in Mailpit", () =>
      emailedLink(inbox, reviewerAddress, run, "reviewer"));
    const form = page.locator(`form[action="${secretPath}/decide#problems"]`);
    const veto = decideBar(page).getByRole("button", { name: "Veto", exact: true });
    const decided = decidedBy(page, secretPath, veto);

    await test.step("the page offers Veto after the reason, which it says Veto needs", async () => {
      expect(page.viewportSize()?.width).toBe(390);
      expect((await page.goto(link))?.status()).toBe(200);
      await expect(form.getByText("Needed for Veto.")).toBeVisible();
      await expect(decideBar(page).locator('button[type="submit"][name="outcome"]')).toHaveText([
        "Approve",
        "Veto",
      ]);
      const size = await veto.boundingBox();
      expect(size?.height, "the Veto button's height").toBeGreaterThanOrEqual(44);
      await scanStatic(browser, await page.content());
    });

    await test.step("a veto with no reason is refused at the field, then recorded with one", async () => {
      await decided(422);
      await expect(form.locator("#reason-error")).toHaveText(
        "Veto on Legal review needs a reason.",
      );
      // The form opens on GOV.UK's summary, its problem a link to the field (owner, 24 October).
      await expect(
        form
          .locator("#problems")
          .getByRole("link", { name: "Veto on Legal review needs a reason." }),
      ).toHaveAttribute("href", "#reason");
      await form.getByLabel("Reason").fill(`The indemnity is missing ${run}.`);
      // Recorded, the post sends the browser on to the page after it.
      await decided(303);
      await expect(page.getByRole("status")).toContainText("Decision recorded");
    });

    await test.step("the case reads the review vetoed, by email", async () => {
      const detail = await api(admin.ctx).get<CaseDetail>(driven.casePath);
      const legal = detail.evaluation.requirements.find((r) => r.id === "legal");
      expect(legal?.status).toBe("vetoed");
      expect(legal?.explanation).toMatch(
        new RegExp(`^Vetoed by Rowan Reviewer on .*: The indemnity is missing ${run}\\.$`),
      );
      const entries = await api(admin.ctx).get<ListPage<HistoryEntryPublic>>(
        `${driven.casePath}/history?limit=200`,
      );
      expect(entries.items.at(-1)?.sentence).toBe(
        "Rowan Reviewer chose Veto on Legal review by email.",
      );
    });
  } finally {
    await cleanUp(admin.ctx, casePath, project.slug);
  }
});
