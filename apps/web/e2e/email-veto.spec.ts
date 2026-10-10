import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker as runMarker, test } from "./support/fixtures.ts";
import { type MailpitSummary, magicLink, message, search } from "./support/mailpit.ts";
import { scanStatic } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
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

    const link = await test.step("find the reviewer's email in Mailpit", async () => {
      let hits: MailpitSummary[] = [];
      await expect
        .poll(
          async () => {
            hits = await search(inbox, `to:${reviewerAddress} ${run}`);
            return hits.length;
          },
          { message: "one email to the reviewer for this run", ...pollOptions },
        )
        .toBe(1);
      const found = magicLink((await message(inbox, (hits[0] as MailpitSummary).ID)).Text);
      expect(found, "the email text carries the magic link").toBeTruthy();
      return found as string;
    });
    const secretPath = new URL(link).pathname;
    const form = page.locator(`form[action="${secretPath}/decide#decision"]`);
    const veto = form.getByRole("button", { name: "Veto", exact: true });
    const decided = (status: number) =>
      Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === "POST" && new URL(r.url()).pathname === `${secretPath}/decide`,
        ),
        veto.click(),
      ]).then(([answer]) => expect(answer.status()).toBe(status));

    await test.step("the page offers Veto after the reason, which it says Veto needs", async () => {
      expect(page.viewportSize()?.width).toBe(390);
      expect((await page.goto(link))?.status()).toBe(200);
      await expect(form.getByText("Needed for Veto.")).toBeVisible();
      await expect(form.locator('button[type="submit"][name="outcome"]')).toHaveText([
        "Approve",
        "Veto",
      ]);
      const size = await veto.boundingBox();
      expect(size?.height, "the Veto button's height").toBeGreaterThanOrEqual(44);
      await scanStatic(browser, await page.content());
    });

    await test.step("a veto with no reason is refused at the field, then recorded with one", async () => {
      await decided(422);
      await expect(form.getByText("Veto on Legal review needs a reason.")).toBeVisible();
      await form.getByLabel("Reason").fill(`The indemnity is missing ${run}.`);
      await decided(200);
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
