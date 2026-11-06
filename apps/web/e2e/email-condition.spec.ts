import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { emailedReview, legalReviewer } from "./support/emailed.ts";
import { requireService } from "./support/env.ts";
import { expect, marker as runMarker, test } from "./support/fixtures.ts";
import { decidedBy } from "./support/mailpit.ts";
import { decideBar, scanStatic } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { conditional } from "./support/purchase.ts";

/**
 * Acceptance row C10 from the emailed page (docs/core-depth-plan.md; Principle 5): a reviewer
 * approves Legal review with the second of two conditions from the emailed link on a phone with
 * JavaScript off, the condition's text required as a reason is. Runs in the phone-no-js project only.
 */

test("a reviewer approves with a condition from the emailed page with JavaScript off", async ({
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
  const project = await projectWithTemplate(admin.ctx, `Email condition ${run}`);
  let casePath: string | undefined;
  try {
    const driven = await emailedReview({
      admin: admin.ctx,
      project,
      step: "Legal review approves with a condition",
      edit: (current) => ({ ...current, requirements: current.requirements.map(conditional) }),
      ...legalReviewer(requester.ctx, origin),
      started: (path) => {
        casePath = path;
      },
      inbox,
      run,
    });
    const { link, secretPath } = driven;
    const form = page.locator("form#decision");
    const conditioned = decideBar(page).getByRole("button", {
      name: "Approve until closed",
      exact: true,
    });
    const decided = decidedBy(page, secretPath, conditioned);
    const text = `Provide the insurance certificate ${run}`;

    await test.step("the page offers the outcome with the condition's field and its hint", async () => {
      expect((await page.goto(link))?.status()).toBe(200);
      // The field posts with every button, so it says the hint of each Outcome that sets a condition.
      await expect(form.getByLabel("Condition")).toHaveAccessibleDescription(
        "Name what the vendor must send before the order goes out. Name what must come before the case closes.",
      );
      await expect(decideBar(page).locator('button[type="submit"][name="outcome"]')).toHaveText([
        "Approve",
        "Approve with conditions",
        "Approve until closed",
      ]);
      const size = await conditioned.boundingBox();
      expect(size?.height, "the button's height").toBeGreaterThanOrEqual(44);
      await scanStatic(browser, await page.content());
    });

    await test.step("no condition is refused at the field, then recorded with one", async () => {
      await decided(422);
      await expect(form.getByLabel("Condition")).toHaveAccessibleDescription(
        /Approve until closed on Legal review needs a condition\./,
      );
      await form.getByLabel("Condition").fill(text);
      // The fixture model finds concerns on the quote: the press names them again, nothing
      // recorded, and one more records it (clarity critique, decider).
      await decided(409);
      await expect(form.getByLabel("Condition")).toHaveValue(text);
      // Recorded, the post sends the browser on to the page after it.
      await decidedBy(
        page,
        secretPath,
        page.getByRole("button", { name: "Approve until closed anyway" }),
      )(303);
      await expect(page.getByRole("status")).toContainText("Decision recorded");
    });

    await test.step("the case holds the condition, set by email", async () => {
      const detail = await api(admin.ctx).get<CaseDetail>(driven.casePath);
      expect(detail.evaluation.conditions?.[0]).toMatchObject({
        text,
        owner: "Riley Requester",
        status: "open",
      });
      const entries = await api(admin.ctx).get<ListPage<HistoryEntryPublic>>(
        `${driven.casePath}/history?limit=200`,
      );
      // Rowan's Approve until closed on Legal review, recorded by email.
      const rowan = (await person("reviewer")).actorId;
      const decision = detail.evaluation.requirements
        .find((r) => r.id === "legal")
        ?.satisfiedBy.at(-1);
      expect(decision).toMatchObject({ actorId: rowan, outcome: "Approve until closed" });
      expect(entries.items.at(-1)).toMatchObject({
        command: "decide",
        requirement_id: "legal",
        decision_id: decision?.id,
        actor_id: rowan,
        channel: "email",
      });
    });
  } finally {
    await cleanUp(admin.ctx, casePath, project.slug);
  }
});
