import type { CaseDetail } from "@ofrecord/schemas";
import type { Page } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { clearBouncedAddress, reportBounce } from "./support/notices.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { driveToApproval } from "./support/purchase.ts";
import type { SignedIn } from "./support/session.ts";

// Nothing is silently undeliverable (docs/api-surface.md, Notices, Delivery failures): the
// approver's notice bounces, the requester is asked to sort it out in the engine's words, and the
// case is listed under Delivery failed until they do.

const databaseUrl = requireService("DATABASE_URL");
// The requester may not reassign, so is told whom to ask, with the address the notice went to.
const SENTENCE =
  /^Ada Approver's notice to \S+@\S+ bounced\. Check the address with them, or ask an admin to reassign Approval\./;

/** A purchase driven to its approval, whose approver's notice the provider then reports bounced. */
async function bouncedAtApproval(
  requester: Parameters<typeof driveToApproval>[0]["requester"],
  reviewer: Parameters<typeof driveToApproval>[0]["reviewer"],
  origin: string,
  person: (username: string) => Promise<SignedIn>,
) {
  // Ada Approver signs in once, as the atApproval fixture's approver does: the seed leaves her
  // invited, and only an active member may decide, so without it the Approval waits on no one and
  // she is sent nothing to bounce, whatever spec ran before this one.
  await person("approver");
  const run = marker();
  const driven = await driveToApproval({ requester, reviewer, marker: run, baseURL: origin });
  // The approver's notice goes out from the worker; then the provider reports it bounced.
  await expect
    .poll(() => reportBounce(databaseUrl as string, driven.caseId), pollOptions)
    .toBe(true);
  return { run, driven };
}

test("a bounced notice asks the requester, and Delivery failed lists the case until they acknowledge it", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.skip(!databaseUrl, "DATABASE_URL is needed to report the bounce.");
  test.setTimeout(120_000);
  const reviewer = await person("reviewer");
  const requester = await signedIn("requester");
  const { run, driven } = await bouncedAtApproval(requester.ctx, reviewer.ctx, origin, person);
  const asRequester = api(requester.ctx);
  const listed = () =>
    asRequester
      .get<Page<{ id: string }>>(
        `/api/v1/projects/${driven.projectId}/cases?delivery_failed=true&limit=200`,
      )
      .then((p) => p.items.some((c) => c.id === driven.caseId));
  await expect.poll(listed, pollOptions).toBe(true);

  await page.goto(
    "/projects/purchasing/cases?view=delivery-failed&delivery_failed=true&final_state=active",
  );
  const row = page.getByRole("link", { name: new RegExp(run) }).first();
  await expect(row).toBeVisible();
  await expectNoAxeViolations(page);
  await row.click();
  // A nudge on the case for the requester, and its page says what happened in the engine's words.
  await page
    .getByRole("link", { name: /^Delivery failed: Approval/ })
    .first()
    .click();
  await expect(page.getByText(SENTENCE).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Reassign" })).toHaveCount(0);

  // Acknowledged, it leaves the View; the record of the bounce stays on the case.
  const detail = await asRequester.get<CaseDetail>(driven.casePath);
  const raised = detail.evaluation.requirements.find((r) => r.id.startsWith("delivery-failed-"));
  expect(raised?.name).toMatch(/^Delivery failed: Approval, \S/);
  await asRequester.post(`${driven.casePath}/decide`, {
    requirement_id: raised?.id,
    outcome: "Acknowledge",
  });
  await expect.poll(listed, pollOptions).toBe(false);
});

/**
 * A case whose approval notice to the reviewer bounced, read by the admin once the failure is
 * listed: the case, and the id of the requirement the failure raised.
 */
async function bouncedToAdmin({
  person,
  signedIn,
  origin,
}: {
  person: (username: string) => Promise<SignedIn>;
  signedIn: (username: string) => Promise<SignedIn>;
  origin: string;
}) {
  test.skip(!databaseUrl, "DATABASE_URL is needed to report the bounce.");
  test.setTimeout(120_000);
  const reviewer = await person("reviewer");
  const requester = await person("requester");
  const admin = await signedIn("admin");
  const { driven } = await bouncedAtApproval(requester.ctx, reviewer.ctx, origin, person);
  const detail = () => api(admin.ctx).get<CaseDetail>(driven.casePath);
  await expect
    .poll(async () => Object.keys((await detail()).delivery_failures).length, pollOptions)
    .toBe(1);
  const raised = (await detail()).evaluation.requirements.find((r) =>
    r.id.startsWith("delivery-failed-"),
  );
  return { driven, raised: raised?.id };
}

test("whoever may reassign is told a member's still-bouncing address waits for their invitation, and offered Reassign, not Send again", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  const { driven, raised } = await bouncedToAdmin({ person, signedIn, origin });
  await page.goto(`/projects/purchasing/cases/${driven.caseId}?requirement=${raised}`);
  // A member's address comes from their invitation; one that still bounces is not sent to again
  // unchanged (AWS's guidance on hard bounces), so the way on is Reassign (wave 5 fix phase, P-D2).
  await expect(
    page
      .getByText(
        /Check the address with them and invite them at the right one, or reassign Approval\./,
      )
      .first(),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Reassign" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send again" })).toHaveCount(0);
  await expectNoAxeViolations(page);
});

/**
 * Send again's dialog (inline-reveal-2, review S4 and S5): Reassign inside it closes the dialog
 * before it opens Reassign, so Escape then one Back leaves the case, with no step left behind;
 * a send closes the dialog with focus on the line that says where it went.
 */
test("Send again's Reassign leaves no Back behind, and a send puts focus on what it says", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  const { driven, raised } = await bouncedToAdmin({ person, signedIn, origin });
  // The address is corrected, so the notice may go again now.
  await clearBouncedAddress(databaseUrl as string, driven.caseId);
  await page.goto("/inbox");
  await page.goto(`/projects/purchasing/cases/${driven.caseId}?requirement=${raised}`);
  const sendAgain = page.getByRole("button", { name: "Send again" });
  await sendAgain.click();
  const dialog = page.getByRole("dialog", { name: "Send again" });
  await dialog.getByRole("button", { name: "Reassign" }).click();
  await expect(dialog).toHaveCount(0);
  const reassign = page.getByRole("dialog", { name: "Reassign" });
  await expect(reassign).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(reassign).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/inbox$/);

  await page.goForward();
  await page.getByRole("button", { name: "Send again" }).click();
  await dialog.getByRole("button", { name: "Send again" }).click();
  await expect(dialog).toHaveCount(0);
  const sent = page.getByRole("status").filter({ hasText: /^Sent again to / });
  await expect(sent).toBeFocused();
});
