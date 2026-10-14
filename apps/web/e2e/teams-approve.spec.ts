import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { pollOptions } from "./support/poll.ts";
import { driveToApproval } from "./support/purchase.ts";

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

test("an approver connects Teams, approves from the card, and sees the card rewritten to the outcome", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(120_000);
  const run = marker();
  const user = { tenantId: "e2e-tenant", userId: `aad-${run}`, name: `Ada in Teams ${run}` };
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
  const latest = async (title: string) => {
    const found = (await conversation())?.messages.find((m) =>
      JSON.stringify(m.cards[0]).includes(title),
    );
    return found && { id: found.id, card: found.cards.at(-1) as Json };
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
      approver.page.getByText(
        "Connect this Teams account. It can then decide as you on approval cards.",
      ),
    ).toBeVisible();
    await approver.page.screenshot({ path: test.info().outputPath("connect.png") });
    await approver.page.getByRole("button", { name: "Connect" }).click();
    await expect(
      approver.page.getByRole("heading", { name: "Teams account connected" }),
    ).toBeVisible();
  });

  const vendor = `Teams ${run}`;
  const driven = await driveToApproval({
    requester: requester.ctx,
    reviewer: reviewer.ctx,
    marker: run,
    baseURL: origin,
    vendor,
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
      return found as { id: string; card: Json };
    });

  await test.step("the press answers Recording your decision… with no button, then the copy shows the outcome", async () => {
    const [button] = actionsOf(sent.card, "Action.Execute");
    const answered = await deliver({
      kind: "action",
      user,
      conversationId,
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
    const detail = await api(approver.ctx).get<CaseDetail>(driven.casePath);
    const decision = detail.decisions.find((d) => d.requirement_id === "approval");
    expect(decision).toMatchObject({
      channel: "teams",
      actor_id: approver.actorId,
      outcome: "Approve",
    });
    const history = await api(approver.ctx).get<{
      items: (HistoryEntryPublic & { sentence: string })[];
    }>(`${driven.casePath}/history`);
    expect(history.items.map((h) => h.sentence)).toContainEqual(
      expect.stringMatching(/^You chose Approve on Approval in Teams\./),
    );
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
