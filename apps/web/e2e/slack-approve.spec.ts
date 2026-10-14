import { expectChatDecision } from "./support/chat.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { pollOptions } from "./support/poll.ts";
import { driveToApproval } from "./support/purchase.ts";

/**
 * Approving from Slack (ADR 0014), the whole loop without a workspace: the dev profile's local
 * fake Slack plays Slack's side, signing each press with the app's signing secret as Slack does,
 * which the real Slack adapter verifies. An administrator adds OfRecord to the workspace from
 * Organization settings; the approver connects their own Slack account by Sign in with Slack from
 * Notifications settings; a case reaches its Approval and the card arrives in their direct
 * message; the press is answered at once and the message replaced by "Recording your decision…"
 * with no button; and the message is rewritten to the recorded outcome.
 */
type Json = Record<string, unknown>;
interface Conversation {
  id: string;
  user: string;
  messages: { ts: string; versions: Json[] }[];
}

const buttonsOf = (message: Json | undefined): Json[] =>
  ((message?.blocks as Json[] | undefined) ?? [])
    .filter((b) => b.type === "actions")
    .flatMap((b) => b.elements as Json[]);
const labels = (message: Json | undefined) =>
  buttonsOf(message).map((b) => String((b.text as Json).text));

test("an administrator adds Slack, an approver connects their account, approves from the card, and sees it rewritten", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(120_000);
  const run = marker();
  // A Slack account of this run's own, so runs in parallel never share one.
  const slackUser = `U${run
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase()
    .slice(-12)}`;
  const vendor = `Slack ${run}`;

  /** The message carrying this run's card, wherever the fake holds it, as it now stands. */
  const card = async () => {
    const all = (await (
      await page.request.get(`${origin}/fake-slack/conversations`)
    ).json()) as Conversation[];
    for (const conversation of all)
      for (const message of conversation.messages)
        if (JSON.stringify(message.versions[0]).includes(vendor))
          return { user: conversation.user, ts: message.ts, shown: message.versions.at(-1) };
    return undefined;
  };

  const [requester, reviewer] = [await person("requester"), await person("reviewer")];

  await test.step("an administrator adds OfRecord to the Slack workspace from Organization settings", async () => {
    // The page is one browser's: the administrator's session first, the approver's after.
    const admin = await signedIn("admin");
    await admin.page.goto("/settings/organization");
    const slack = admin.page.getByRole("region", { name: "Slack" });
    await expect(slack).toBeVisible();
    const add = slack.getByRole("link", { name: "Add to Slack" });
    // Another run may have added it already; Add to Slack is offered only while none is.
    if (await add.isVisible()) {
      await add.click();
      await expect(
        admin.page.getByRole("heading", { name: "Add OfRecord to Kettle Basin" }),
      ).toBeVisible();
      await admin.page.getByRole("button", { name: "Allow" }).click();
      await admin.page.waitForURL(/\/settings\/organization/);
    }
    await expect(
      admin.page.getByRole("list", { name: "Slack workspaces" }).getByText("Kettle Basin"),
    ).toBeVisible();
    await slack.scrollIntoViewIfNeeded();
    await admin.page.screenshot({ path: test.info().outputPath("organization.png") });
  });

  const approver = await signedIn("approver");
  await test.step("the approver connects their Slack account by Sign in with Slack from Notifications settings", async () => {
    await approver.page.goto("/settings/notifications");
    const slack = approver.page.getByRole("region", { name: "Slack" });
    await expect(slack).toBeVisible();
    const connect = slack.getByRole("link", { name: "Connect Slack" });
    // Another run's account may be listed already, which hides Connect Slack; start it directly then.
    if (await connect.isVisible()) await connect.click();
    else await approver.page.goto("/chat/slack/connect");
    await expect(
      approver.page.getByRole("heading", { name: "Sign in to Kettle Basin" }),
    ).toBeVisible();
    await approver.page.getByLabel("Slack user id").fill(slackUser);
    await approver.page.getByRole("button", { name: "Continue as this user" }).click();
    await approver.page.waitForURL(/\/settings\/notifications/);
    const account = approver.page
      .getByRole("list", { name: "Slack accounts" })
      .getByRole("listitem")
      .filter({ hasText: `Slack user ${slackUser}` });
    await expect(account).toBeVisible();
    await expect(account).toContainText(/Connected on \d+ \w+ \d{4}\./);
    await slack.scrollIntoViewIfNeeded();
    await approver.page.screenshot({ path: test.info().outputPath("notifications.png") });
  });

  const driven = await driveToApproval({
    requester: requester.ctx,
    reviewer: reviewer.ctx,
    marker: run,
    baseURL: origin,
    vendor,
  });

  const sent =
    await test.step("the Approval's card arrives in a direct message, the confirmation sentence above Approve", async () => {
      let found: Awaited<ReturnType<typeof card>>;
      await expect
        .poll(async () => {
          found = await card();
          return labels(found?.shown);
        }, pollOptions)
        .toEqual(["Approve", "Open in OfRecord"]);
      const shown = JSON.stringify(found?.shown);
      expect(found?.shown?.text).toBe(`Approval is waiting on you. ${vendor}.`);
      expect(shown).toMatch(/Approve ends Case \d+ as approved\./);
      expect(shown).toContain("To choose Return or Reject, open it in OfRecord.");
      expect(buttonsOf(found?.shown)[0]).toMatchObject({
        style: "primary",
        accessibility_label: `Approve: ${vendor}`,
      });
      return found as NonNullable<typeof found>;
    });

  await test.step("the press is answered at once with nothing, the message reads Recording your decision… with no button, then the outcome", async () => {
    const pressed = await page.request.post(`${origin}/fake-slack/deliver`, {
      data: { user: sent.user, ts: sent.ts, label: "Approve" },
    });
    expect(pressed.ok()).toBe(true);
    expect(await pressed.json()).toMatchObject({ status: 200, body: "" });
    await expect
      .poll(async () => {
        const now = await card();
        return now?.shown && JSON.stringify(now.shown);
      }, pollOptions)
      .toMatch(/Recording your decision…|You chose Approve on/);
    await expect
      .poll(async () => JSON.stringify((await card())?.shown), pollOptions)
      .toMatch(/You chose Approve on \d+ \w+ \d{4}\./);
    expect(labels((await card())?.shown)).toEqual(["Open in OfRecord"]);
  });

  await test.step("the Decision is the approver's own, on channel slack, identified by the connected account", async () => {
    await expectChatDecision({
      ctx: approver.ctx,
      actorId: approver.actorId,
      casePath: driven.casePath,
      platform: "slack",
    });
  });
});
