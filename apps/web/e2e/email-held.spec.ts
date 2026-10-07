import type { CheckRunView } from "@ofrecord/schemas";
import type { Page } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker as runMarker, test } from "./support/fixtures.ts";
import { type MailpitSummary, magicLink, message, search } from "./support/mailpit.ts";
import { scanStatic } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { cleanUp, grantRole, projectWithTemplate, saveDefinition } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

/**
 * Acceptance criterion A3 (docs/assisted-submission.md): a `require` Check holds a submit from the
 * emailed page on a phone with JavaScript off, and the requester submits with a reason the reviewer
 * then sees. Runs in the phone-no-js project only, in a project of the test's own, so the shared
 * Purchasing process never gains the Check. The dev profile's fixture adapter answers the Check
 * with a concern unless both the vendor and the quote name Acme.
 */
const requesterAddress = "requester@example.com";
const held = "This cannot be submitted yet. 1 check needs a fix or a reason.";
const concern = "The check Vendor on quote found a concern.";

test("a requester submits past a held check from the emailed page with JavaScript off", async ({
  page,
  browser,
  person,
}) => {
  test.setTimeout(120_000);
  const mailpitUrl = requireService("MAILPIT_URL");
  test.skip(!mailpitUrl, "MAILPIT_URL is not set, so there is no inbox to read the email from.");
  const inbox = mailpitUrl as string;
  const run = runMarker();
  const reason = `Northwind trades as Acme ${run}.`;
  const admin = await person("admin");
  const calls = api(admin.ctx);
  // Signed in once, so the requester is an active Member a role can be granted to.
  await person("requester");
  const project = await projectWithTemplate(admin.ctx, `Held ${run}`);
  let casePath: string | undefined;

  try {
    const started =
      await test.step("the quote's check holds the submit; the requester is asked", async () => {
        await grantRole(admin.ctx, requesterAddress, "Requester", project.id);
        await saveDefinition(admin.ctx, project.id, "purchase-request", (current) => ({
          ...current,
          // Asked by name, so the Requester is asked though the Admin starts the case.
          requirements: current.requirements.map((r) =>
            r.id === "documents" ? { ...r, assignment: { members: [requesterAddress] } } : r,
          ),
          documentTypes: [
            {
              type: "quote",
              checks: [
                {
                  id: "vendor-on-quote",
                  name: "Vendor on quote",
                  question: "Does the quote name the vendor of the request?",
                  answer: { type: "yes_no" },
                  reads: [{ document: "quote" }, { field: "vendor" }],
                  setting: "require",
                },
              ],
            },
          ],
        }));
        // Started by the Admin, so the Requester is told by email.
        const driven = await startPurchase({
          requester: admin.ctx,
          marker: run,
          projectSlug: project.slug,
        });
        casePath = driven.casePath;
        return driven;
      });

    const link = await test.step("find the requester's email in Mailpit", async () => {
      let hits: MailpitSummary[] = [];
      await expect
        .poll(
          async () => {
            hits = await search(inbox, `to:${requesterAddress} ${run}`);
            return hits.length;
          },
          { message: "one email to the requester for this run", ...pollOptions },
        )
        .toBe(1);
      const found = magicLink((await message(inbox, (hits[0] as MailpitSummary).ID)).Text);
      expect(found, "the email text carries the magic link").toBeTruthy();
      return found as string;
    });
    const secretPath = new URL(link).pathname;
    const form = page.locator(`form[action="${secretPath}/decide#decision"]`);
    const submit = page.getByRole("button", { name: "Submit", exact: true });
    const decided = (status: number) =>
      Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === "POST" && new URL(r.url()).pathname === `${secretPath}/decide`,
        ),
        submit.click(),
      ]).then(([answer]) => expect(answer.status()).toBe(status));

    await test.step("add the quote and the justification on the page; the check lists its concern", async () => {
      expect(page.viewportSize()?.width).toBe(390);
      expect((await page.goto(link))?.status()).toBe(200);
      for (const [type, text] of [
        ["quote", `Quote from Northwind ${run}: six laptops.`],
        ["justification", `Justification ${run}: the old laptops fail.`],
      ] as const) {
        await page.getByLabel("What is it?").selectOption(type);
        await page.locator('input[type="file"][name="file"]').setInputFiles({
          name: `${type}-${run}.txt`,
          mimeType: "text/plain",
          buffer: Buffer.from(text),
        });
        await page.getByRole("button", { name: "Add file", exact: true }).click();
        await expect(page.getByRole("status")).toContainText("File added");
      }
      await expect(form.getByText(concern)).toBeVisible();
    });

    await test.step("submit: held, with a reason asked for under the check", async () => {
      await decided(422);
      await expect(page.getByRole("alert")).toContainText(held);
      const group = form.getByRole("group", { name: "Vendor on quote" });
      await expect(group.getByText(concern)).toBeVisible();
      await expect(group.getByRole("radio")).toHaveCount(3);
      for (const radio of await group.getByRole("radio").all()) {
        const size = await radio.locator("xpath=..").boundingBox();
        expect(size?.height, "a reason's row height").toBeGreaterThanOrEqual(44);
      }
      await scanStatic(browser, await page.content());
    });

    await test.step("Other with no reason marks the field", async () => {
      const group = form.getByRole("group", { name: "Vendor on quote" });
      await group.getByLabel("Other", { exact: true }).check();
      await decided(400);
      const field = form
        .getByRole("group", { name: "Vendor on quote" })
        .getByLabel("More about the reason");
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(form.getByText("Enter a reason.")).toBeVisible();
      await expect(
        form.getByRole("group", { name: "Vendor on quote" }).getByLabel("Other", { exact: true }),
      ).toBeChecked();
    });

    await test.step("a reason submits past the check", async () => {
      await form
        .getByRole("group", { name: "Vendor on quote" })
        .getByLabel("More about the reason")
        .fill(reason);
      await decided(200);
      await expect(page.getByRole("status")).toContainText("Decision recorded");
    });

    await test.step("the reviewer sees the reason beside the run", async () => {
      const runs = await calls.get<Page<CheckRunView>>(
        `/api/v1/projects/${project.id}/check-runs?case_id=${started.caseId}&limit=200`,
      );
      const past = runs.items.find((r) => r.override);
      expect(past?.override?.reason_kind).toBe("other");
      expect(past?.reviewer_sentences.at(-1)).toBe(
        `Riley Requester submitted despite this concern. Reason: Other. ${reason}`,
      );
    });
  } finally {
    await cleanUp(admin.ctx, casePath, project.slug);
  }
});
