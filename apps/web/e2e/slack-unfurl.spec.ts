import { expect, marker, test } from "./support/fixtures.ts";
import { pollOptions } from "./support/poll.ts";
import { driveToApproval } from "./support/purchase.ts";

/**
 * A case's address posted in Slack is previewed (wave 7, CMP-7), the whole loop without a
 * workspace: the dev profile's fake Slack sends `link_shared`, signed as Slack signs it, to the
 * app's Events URL, and records the `chat.unfurl` the app answers with. The approver, whose Slack
 * account is connected, posts the link: the channel sees the case's process and number alone, and
 * the approver alone is asked whether to show where it stands; Show sends that, dated. An account
 * not connected is asked, privately, to connect (review B1).
 */
type Json = Record<string, unknown>;

test("a posted case link unfurls for a connected member who reads it, and asks anyone else to connect", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(120_000);
  const run = marker();
  const id = run.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const slackUser = `U${id.slice(-12)}`;
  const stranger = `W${id.slice(-12)}`;

  await test.step("the workspace is added and the approver's own Slack account connected", async () => {
    const admin = await signedIn("admin");
    await admin.page.goto("/settings/organization");
    // The section shows once its read answered: Add to Slack while no workspace is added.
    const slack = admin.page.getByRole("region", { name: "Slack" });
    await expect(slack).toBeVisible();
    const add = slack.getByRole("link", { name: "Add to Slack" });
    if (await add.isVisible()) {
      await add.click();
      await admin.page.getByRole("button", { name: "Allow" }).click();
      await admin.page.waitForURL(/\/settings\/organization/);
    }
    const approver = await signedIn("approver");
    await approver.page.goto("/chat/slack/connect");
    await approver.page.getByLabel("Slack user id").fill(slackUser);
    await approver.page.getByRole("button", { name: "Continue as this user" }).click();
    await approver.page.waitForURL(/\/settings\/notifications/);
  });

  const [requester, reviewer] = [await person("requester"), await person("reviewer")];
  const driven = await driveToApproval({
    requester: requester.ctx,
    reviewer: reviewer.ctx,
    marker: run,
    baseURL: origin,
    vendor: `Unfurl ${run}`,
  });
  const url = `${origin}/projects/purchasing/cases/${driven.caseId}`;

  /** The `chat.unfurl` the app sent for a share at `ts`, once it has. */
  const unfurled = async (ts: string) => {
    const sent = (await (await page.request.get(`${origin}/fake-slack/sent`)).json()) as Json[];
    return sent.find((s) => typeof s.unfurl_id === "string" && s.unfurl_id.endsWith(ts));
  };
  const share = async (user: string) => {
    const shared = await page.request.post(`${origin}/fake-slack/share`, { data: { user, url } });
    expect(shared.ok()).toBe(true);
    const said = (await shared.json()) as { status: number; body: string; ts: string };
    // Answered at once with nothing; the preview follows by chat.unfurl.
    expect(said).toMatchObject({ status: 200, body: "" });
    return said.ts;
  };

  await test.step("the channel sees only the case's process and number, and the poster alone is asked", async () => {
    const ts = await share(slackUser);
    await expect.poll(async () => Boolean(await unfurled(ts)), pollOptions).toBe(true);
    const unfurls = (await unfurled(ts))?.unfurls as Json | undefined;
    const preview = JSON.stringify(unfurls?.[url]);
    expect(preview).toContain(`Case ${driven.caseNumber}`);
    expect(preview).toContain("Purchase request");
    // What a channel member who cannot read the case would see: no stage, no one, no title.
    expect(preview).not.toMatch(/Waiting on|In Decision/);
    expect(preview).not.toContain(`Unfurl ${run}`);
    const asked = async () => {
      const sent = (await (await page.request.get(`${origin}/fake-slack/sent`)).json()) as Json[];
      return sent.findLast((s) => s.user === slackUser && JSON.stringify(s).includes("Show where"));
    };
    await expect.poll(async () => Boolean(await asked()), pollOptions).toBe(true);
  });

  await test.step("Show sends where the case stands, dated, to the channel", async () => {
    const pressed = await page.request.post(`${origin}/fake-slack/choose`, {
      data: { user: slackUser, label: "Show" },
    });
    expect(pressed.ok()).toBe(true);
    const detailed = async () => {
      const sent = (await (await page.request.get(`${origin}/fake-slack/sent`)).json()) as Json[];
      const found = sent.findLast(
        (s) =>
          s.unfurls &&
          JSON.stringify(s.unfurls).includes(`Case ${driven.caseNumber}.`) &&
          JSON.stringify(s).includes("As of"),
      );
      return found && JSON.stringify((found.unfurls as Json)[url]);
    };
    await expect.poll(async () => Boolean(await detailed()), pollOptions).toBe(true);
    const shown = (await detailed()) as string;
    expect(shown).toContain("In Decision.");
    expect(shown).toMatch(/Waiting on .+ for Approval\./);
    expect(shown).toMatch(/As of \d+ \w+ \d{4}, \d{2}:\d{2}:\d{2} UTC\./);
  });

  await test.step("an account not connected is asked, privately, to connect", async () => {
    const ts = await share(stranger);
    await expect.poll(async () => Boolean(await unfurled(ts)), pollOptions).toBe(true);
    expect(await unfurled(ts)).toMatchObject({
      user_auth_required: true,
      user_auth_url: expect.stringContaining("/chat/connect/"),
      user_auth_message: "Connect your Slack account to OfRecord to see previews of case links.",
    });
  });
});
