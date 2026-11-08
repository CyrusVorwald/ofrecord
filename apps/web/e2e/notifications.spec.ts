import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { message, search } from "./support/mailpit.ts";
import { sendSummariesNow, sendWaitingNotices } from "./support/notices.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { cleanUp } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

// Notification settings and the daily summary: a person sets how they hear of each kind, a mention
// they hold for the summary sends nothing at once, and the hourly run at their 08:00 sends one
// summary of it. The summary runs once, as the approver, since its result does not depend on the
// width; the approver is not the reviewer, whose mentions the comments tests read at once.

type Preferences = { modes: { mentioned: string }; time_zone: string | null };
const PREFERENCES = "/api/v1/notification-preferences";

/** A fixed-offset IANA zone whose clock reads 08:xx now: `Etc/GMT-9` is nine hours ahead of UTC. */
function zoneAtEight(now: Date): string {
  let offset = 8 - now.getUTCHours();
  if (offset > 14) offset -= 24;
  if (offset < -12) offset += 24;
  return offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
}

/** The date in `zone` now, as the summary's key names it. */
const dayIn = (zone: string, now: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now);

const modes = (page: Page, kind: string) => page.getByRole("group", { name: kind });

test("a member chooses how they hear of each kind, and the choice holds", async ({
  page,
  signedIn,
}, testInfo) => {
  // Check ceiling is offered to an administrator alone: the desktop changes the administrator's,
  // and the phone, as the reviewer, is offered none.
  const onPhone = testInfo.project.name === "phone";
  await signedIn(onPhone ? "reviewer" : "admin");
  await page.goto("/work");
  await page.goto("/settings/notifications");
  await expect(page.getByRole("heading", { name: "Notifications", level: 1 })).toBeAttached();
  await expect(modes(page, "Mentions").getByRole("radio")).toHaveCount(3);
  await expect(page.getByText(/^Each morning at 08:00, /)).toBeVisible();
  await expect(page.getByText("Something is waiting on you")).toBeVisible();
  await expectNoAxeViolations(page);
  if (onPhone) {
    await expect(modes(page, "Check ceiling")).toHaveCount(0);
    // A phone taps a choice at touch size.
    const box = await modes(page, "Mentions").locator("label").first().boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    return;
  }
  const ceiling = modes(page, "Check ceiling");
  await expect(ceiling.getByRole("radio")).toHaveCount(3);
  const saved = () =>
    page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith(PREFERENCES));
  try {
    const off = saved();
    await ceiling.getByText("Off", { exact: true }).click();
    expect((await off).status()).toBe(200);
    await page.reload();
    await expect(modes(page, "Check ceiling").getByRole("radio", { name: "Off" })).toBeChecked();
  } finally {
    const back = saved();
    await modes(page, "Check ceiling").getByText("Daily summary", { exact: true }).click();
    expect((await back).status()).toBe(200);
  }
  await expect(
    modes(page, "Check ceiling").getByRole("radio", { name: "Daily summary" }),
  ).toBeChecked();
});

test("a mention held for the summary sends nothing at once, and the summary at 08:00 tells of it", {
  tag: "@once",
}, async ({ person, organization }) => {
  test.setTimeout(120_000);
  const inbox = requireService("MAILPIT_URL");
  const databaseUrl = requireService("DATABASE_URL");
  test.skip(
    !inbox || !databaseUrl,
    "MAILPIT_URL and DATABASE_URL are needed to read the mail and run the hourly job now.",
  );
  const reader = await person("approver");
  const admin = await person("admin");
  const calls = api(reader.ctx);
  const me = await calls.get<{
    actor: { id: string; display_name: string };
    member: { email: string };
  }>("/api/v1/whoami");
  const before = await calls.get<Preferences>(PREFERENCES);
  // The zone whose clock reads 08:xx in this hour, and the run for this hour's slot: the run
  // judges each Member's 08:00 at the slot it names, so however late it runs, the zone holds.
  const now = new Date();
  const zone = zoneAtEight(now);
  const slot = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000).toISOString();
  await calls.patch(PREFERENCES, { modes: { mentioned: "daily" }, time_zone: zone });
  const run = marker();
  const requester = await person("requester");
  const driven = await startPurchase({ requester: requester.ctx, marker: run });
  try {
    await api(admin.ctx).post("/api/v1/comments", {
      case_id: driven.caseId,
      body: `${mentionMarkdown(me.actor.display_name, me.actor.id)} please look at ${run}`,
    });
    // Nothing waits to be sent at once: moving the case's waiting notices on sends none to them.
    await sendWaitingNotices(databaseUrl as string, driven.caseId);
    await sendSummariesNow(databaseUrl as string, {
      organizationSlug: organization,
      actorId: me.actor.id,
      day: dayIn(zone, now),
      slot,
    });
    const to = `to:${me.member.email} ${run}`;
    await expect
      .poll(async () => (await search(inbox as string, to)).map((m) => m.Subject), pollOptions)
      .toEqual([expect.stringMatching(/^Your OfRecord summary: \d+ cases? with new comments/)]);
    const [hit] = await search(inbox as string, to);
    const summary = await message(inbox as string, (hit as { ID: string }).ID);
    expect(summary.Text).toContain(
      `Avery Admin mentioned you: @${me.actor.display_name} please look at ${run}`,
    );
    expect(summary.Text).toContain(`Open Case ${driven.caseNumber}`);
    expect(summary.Text).toContain("Open my work");
    expect(summary.Text).toContain(encodeURIComponent("/work"));
    // Only the summary: no notice of the mention went at once.
    expect((await search(inbox as string, to)).length).toBe(1);
  } finally {
    // A zone once set cannot be cleared through the API; the reader is the worker's own.
    await calls.patch(PREFERENCES, {
      modes: { mentioned: before.modes.mentioned },
      ...(before.time_zone && { time_zone: before.time_zone }),
    });
    await cleanUp(admin.ctx, driven.casePath);
  }
  // The reader hears of mentions as they did before the test.
  expect((await calls.get<Preferences>(PREFERENCES)).modes.mentioned).toBe(before.modes.mentioned);
});
