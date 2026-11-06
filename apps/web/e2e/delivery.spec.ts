import type { CaseDetail } from "@ofrecord/schemas";
import type { Page } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { clearBouncedAddress, deliveryFailuresOf } from "./support/notices.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";
import { driveToApproval } from "./support/purchase.ts";
import type { SignedIn } from "./support/session.ts";

// Nothing is silently undeliverable (docs/api-surface.md, Notices, Delivery failures): the
// approver's notice bounces, the requester is asked to sort it out in the engine's words, and the
// case is listed under Delivery failed until they do. The approver is the realm's Bo Bouncer,
// whose address the local mail adapter reports bounced to /hooks/email a moment after it takes the
// notice, as a provider's webhook would (docs/deployment-profiles.md, Email).

const databaseUrl = requireService("DATABASE_URL");
const BOUNCER = "approver@bounce.ofrecord.test";
// The requester may not reassign, so is told whom to ask, with the address the notice went to.
const SENTENCE =
  /^Bo Bouncer's notice to \S+@\S+ bounced\. Check the address with them, or ask an admin to reassign Approval\./;

/**
 * A purchase driven to its approval in a project of the run's own, whose one approver is Bo
 * Bouncer: invited to the worker's Organization the first time (their invitation's own notice
 * bounces too, a failure about no case), granted Approver there, and signed in, so an active
 * Member the Approval asks. The case is listed with delivery failures once the report is recorded.
 */
async function bouncedAtApproval(
  admin: SignedIn,
  requester: Parameters<typeof driveToApproval>[0]["requester"],
  reviewer: Parameters<typeof driveToApproval>[0]["reviewer"],
  origin: string,
  person: (username: string) => Promise<SignedIn>,
) {
  const run = marker();
  const calls = api(admin.ctx);
  // Named apart from the run, so the case's row is the one link the run's marker names.
  const project = await projectWithTemplate(admin.ctx, `Bounce ${marker()}`);
  for (const [email, role] of [
    ["requester@example.com", "Requester"],
    ["reviewer@example.com", "Finance"],
    ["reviewer@example.com", "Legal"],
  ] as const)
    await grantRole(admin.ctx, email, role, project.id);
  const roles = await calls.get<Page<{ id: string; name: string }>>("/api/v1/roles?limit=200");
  const approverRole = roles.items.find((r) => r.name === "Approver")?.id;
  // Invited with the grant the first time; once they are an active Member the invitation is
  // refused as a conflict, and the grant goes to them by their own member id.
  const invited = await admin.ctx.post("/api/v1/members", {
    data: {
      email: BOUNCER,
      display_name: "Bo Bouncer",
      grants: [{ role_id: approverRole, project_id: project.id }],
    },
  });
  expect([200, 201, 409], "the bouncer is invited, or already a member").toContain(
    invited.status(),
  );
  const bouncer = await person("bouncer");
  if (invited.status() === 409) {
    const me = await api(bouncer.ctx).get<{ member: { id: string } }>("/api/v1/whoami");
    await calls.post("/api/v1/role-grants", {
      member_id: me.member.id,
      role_id: approverRole,
      project_id: project.id,
    });
  }
  const driven = await driveToApproval({
    requester,
    reviewer,
    marker: run,
    baseURL: origin,
    projectSlug: project.slug,
  });
  const failures = async () =>
    Object.keys((await calls.get<CaseDetail>(driven.casePath)).delivery_failures).length;
  await expect.poll(failures, { message: "the bounce was recorded", ...pollOptions }).toBe(1);
  return { run, driven, project };
}

test("a bounced notice asks the requester, and Delivery failed lists the case until they acknowledge it", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(120_000);
  const admin = await person("admin");
  const reviewer = await person("reviewer");
  const requester = await signedIn("requester");
  const { run, driven, project } = await bouncedAtApproval(
    admin,
    requester.ctx,
    reviewer.ctx,
    origin,
    person,
  );
  try {
    const asRequester = api(requester.ctx);
    const listed = () =>
      asRequester
        .get<Page<{ id: string }>>(
          `/api/v1/projects/${driven.projectId}/cases?delivery_failed=true&limit=200`,
        )
        .then((p) => p.items.some((c) => c.id === driven.caseId));
    await expect.poll(listed, pollOptions).toBe(true);

    await page.goto(
      `/projects/${project.slug}/cases?view=delivery-failed&delivery_failed=true&final_state=active`,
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
  } finally {
    await cleanUp(admin.ctx, driven.casePath, project.slug);
  }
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
  test.setTimeout(120_000);
  const reviewer = await person("reviewer");
  const requester = await person("requester");
  const admin = await signedIn("admin");
  const { driven, project } = await bouncedAtApproval(
    admin,
    requester.ctx,
    reviewer.ctx,
    origin,
    person,
  );
  const detail = await api(admin.ctx).get<CaseDetail>(driven.casePath);
  const raised = detail.evaluation.requirements.find((r) => r.id.startsWith("delivery-failed-"));
  return { driven, project, raised: raised?.id, admin };
}

test("whoever may reassign is told a member's still-bouncing address waits for their invitation, and offered Reassign, not Send again", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  const { driven, project, raised, admin } = await bouncedToAdmin({ person, signedIn, origin });
  try {
    await page.goto(`/projects/${project.slug}/cases/${driven.caseId}?requirement=${raised}`);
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
  } finally {
    await cleanUp(admin.ctx, driven.casePath, project.slug);
  }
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
  test.skip(!databaseUrl, "DATABASE_URL is needed to clear the bounced address.");
  const { driven, project, raised, admin } = await bouncedToAdmin({ person, signedIn, origin });
  try {
    // The address is corrected, so the notice may go again now.
    await clearBouncedAddress(databaseUrl as string, driven.caseId);
    await page.goto("/inbox");
    await page.goto(`/projects/${project.slug}/cases/${driven.caseId}?requirement=${raised}`);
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
    // Sent again, the notice bounces again a moment later: waited for here, so its report lands
    // in this test, never in a later one's.
    await expect
      .poll(() => deliveryFailuresOf(databaseUrl as string, driven.caseId), {
        message: "the notice sent again bounced too",
        ...pollOptions,
      })
      .toBe(2);
  } finally {
    await cleanUp(admin.ctx, driven.casePath, project.slug);
  }
});
