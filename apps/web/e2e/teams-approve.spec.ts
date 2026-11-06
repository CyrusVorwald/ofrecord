import { expectChatDecision } from "./support/chat.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { pollOptions } from "./support/poll.ts";
import { cleanQuote, driveToApproval } from "./support/purchase.ts";

/**
 * Approving from Teams (ADR 0014), the whole loop without a tenant: the dev profile's local fake
 * Teams plays Microsoft's side, signing each activity with a JWT the real Teams adapter verifies.
 * The app is added in Teams and its card offers Connect; the approver connects through OfRecord's
 * sign-in; a case reaches its Approval and the card arrives; the press answers "Recording your
 * decision…" with no button; and the copy is rewritten to the recorded outcome. Settings then
 * lists the account and disconnects it.
 */
type Json = Record<string, unknown>;
interface Conversation {
  id: string;
  members: Json[];
  messages: { id: string; cards: Json[] }[];
}

/** Every object in a card, depth first. */
function* objects(value: unknown): Generator<Json> {
  if (Array.isArray(value)) for (const v of value) yield* objects(v);
  else if (value && typeof value === "object") {
    yield value as Json;
    for (const v of Object.values(value)) yield* objects(v);
  }
}
const actionsOf = (card: unknown, type: string) =>
  [...objects((card as Json | undefined)?.body)].filter((o) => o.type === type);

test("an approver connects Teams, approves from the card, and sees the card rewritten to the outcome", {
  tag: "@once",
}, async ({ page, person, signedIn, origin }) => {
  test.setTimeout(120_000);
  const run = marker();
  // The dev profile's bot hears only its own tenant (static review C-3).
  const user = {
    tenantId: "00000000-0000-4000-8000-0000000000bb",
    userId: `aad-${run}`,
    name: `Ada in Teams ${run}`,
  };
  const conversationId = `a:${run}`;
  const deliver = async (asked: Json) => {
    const answered = await page.request.post(`${origin}/fake-teams/deliver`, { data: asked });
    expect(answered.ok()).toBe(true);
    return (await answered.json()) as { status: number; body: Json | null };
  };
  const conversation = async () => {
    const all = (await (
      await page.request.get(`${origin}/fake-teams/conversations`)
    ).json()) as Conversation[];
    return all.find((c) => c.id === conversationId);
  };
  /**
   * The message carrying a card, in whichever conversation the fake holds it: a run on another
   * project may connect another Teams account to the same approver later, and a card goes to the
   * newest, so the press comes from the account the card went to.
   */
  const latest = async (title: string) => {
    const all = (await (
      await page.request.get(`${origin}/fake-teams/conversations`)
    ).json()) as Conversation[];
    for (const c of all) {
      const found = c.messages.find((m) => JSON.stringify(m.cards[0]).includes(title));
      if (found)
        return {
          id: found.id,
          card: found.cards.at(-1) as Json,
          conversationId: c.id,
          user: c.members[0],
        };
    }
    return undefined;
  };

  const approver = await signedIn("approver");
  const [requester, reviewer] = [await person("requester"), await person("reviewer")];

  await test.step("the app added in Teams answers with Connect, and the approver connects through OfRecord's sign-in", async () => {
    expect((await deliver({ kind: "install", user, conversationId })).status).toBe(200);
    let connect: string | undefined;
    await expect
      .poll(async () => {
        const welcome = (await conversation())?.messages[0]?.cards[0];
        connect = actionsOf(welcome, "Action.OpenUrl").find((a) => a.title === "Connect")?.url as
          | string
          | undefined;
        return connect;
      }, pollOptions)
      .toContain("/chat/connect/");
    await approver.page.goto(connect as string);
    await expect(
      approver.page.getByText(
        `Connect the Teams account ${user.name} to OfRecord as Ada Approver?`,
      ),
    ).toBeVisible();
    await expect(
      approver.page.getByText("Connect this account. It can then decide as you on approval cards."),
    ).toBeVisible();
    await approver.page.screenshot({ path: test.info().outputPath("connect.png") });
    await approver.page.getByRole("button", { name: "Continue" }).click();
    // The account proves itself: OfRecord posts a code to its own conversation (static review C-2).
    let code = "";
    await expect
      .poll(async () => {
        const said = JSON.stringify((await conversation())?.messages.at(-1)?.cards[0] ?? {});
        code = /Your OfRecord code is (\d{3} \d{3})/.exec(said)?.[1] ?? "";
        return code;
      }, pollOptions)
      .toMatch(/^\d{3} \d{3}$/);
    await approver.page.getByLabel("Code").fill(code);
    await approver.page.screenshot({ path: test.info().outputPath("connect-code.png") });
    await approver.page.getByRole("button", { name: "Connect" }).click();
    await expect(
      approver.page.getByRole("heading", { name: "Teams account connected" }),
    ).toBeVisible();
  });

  // A quote the checks find nothing on, so the card offers Approve (clarity review, major 1).
  const vendor = `Acme Teams ${run}`;
  const driven = await driveToApproval({
    requester: requester.ctx,
    reviewer: reviewer.ctx,
    marker: run,
    baseURL: origin,
    vendor,
    quote: cleanQuote(vendor),
  });

  const sent =
    await test.step("the Approval's card arrives with the confirmation sentence beside Approve", async () => {
      let found: Awaited<ReturnType<typeof latest>>;
      await expect
        .poll(async () => {
          found = await latest(vendor);
          return found?.card ? actionsOf(found.card, "Action.Execute").map((a) => a.title) : [];
        }, pollOptions)
        .toEqual(["Approve"]);
      const card = JSON.stringify(found?.card);
      expect(card).toMatch(/Approve ends Case \d+ as approved\./);
      expect(card).toContain("To choose Return or Reject, open it in OfRecord.");
      return found as { id: string; card: Json; conversationId: string; user: Json };
    });

  await test.step("the press answers Recording your decision… with no button, then the copy shows the outcome", async () => {
    const [button] = actionsOf(sent.card, "Action.Execute");
    const answered = await deliver({
      kind: "action",
      user: sent.user,
      conversationId: sent.conversationId,
      verb: "decide",
      data: button?.data,
      replyToId: sent.id,
    });
    expect(answered.status).toBe(200);
    const value = (answered.body as { value: Json }).value;
    expect(JSON.stringify(value)).toContain("Recording your decision…");
    expect(actionsOf(value, "Action.Execute")).toEqual([]);
    expect(actionsOf(value, "Action.OpenUrl")).toEqual([]);
    await expect
      .poll(async () => JSON.stringify((await latest(vendor))?.card), pollOptions)
      .toMatch(/You chose Approve on \d+ \w+ \d{4}\./);
  });

  await test.step("the Decision is the approver's own, on channel teams", async () => {
    await expectChatDecision({
      ctx: approver.ctx,
      actorId: approver.actorId,
      casePath: driven.casePath,
      platform: "teams",
    });
  });

  await test.step("settings list the account, and disconnect it", async () => {
    await approver.page.goto("/settings/notifications");
    const teams = approver.page.getByRole("region", { name: "Microsoft Teams" });
    const account = teams.getByRole("listitem").filter({ hasText: user.name });
    await expect(account).toBeVisible();
    await expect(account).toContainText(/Connected on \d+ \w+ \d{4}\./);
    await teams.scrollIntoViewIfNeeded();
    await approver.page.screenshot({ path: test.info().outputPath("settings.png") });
    await account.getByRole("button", { name: "Disconnect" }).click();
    await expect(account).toHaveCount(0);
  });
});
