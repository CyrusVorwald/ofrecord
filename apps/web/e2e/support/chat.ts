import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import { type ChatPlatform, chatPlatformNames } from "@ofrecord/schemas/lists";
import type { APIRequestContext, Page } from "@playwright/test";
import { api } from "./api.ts";
import { expect } from "./fixtures.ts";

/**
 * A Decision made from an approval card (ADR 0014): the approver's own, Approve, on the
 * platform's channel, and the history saying where, "You chose Approve on Approval in Slack.".
 */
export async function expectChatDecision(input: {
  ctx: APIRequestContext;
  actorId: string;
  casePath: string;
  platform: ChatPlatform;
}): Promise<void> {
  const detail = await api(input.ctx).get<CaseDetail>(input.casePath);
  const decision = detail.decisions.find((d) => d.requirement_id === "approval");
  expect(decision).toMatchObject({
    channel: input.platform,
    actor_id: input.actorId,
    outcome: "Approve",
  });
  const history = await api(input.ctx).get<{
    items: (HistoryEntryPublic & { sentence: string })[];
  }>(`${input.casePath}/history`);
  const where = chatPlatformNames[input.platform];
  expect(history.items.map((h) => h.sentence)).toContainEqual(
    expect.stringMatching(new RegExp(`^You chose Approve on Approval in ${where}\\.`)),
  );
}

/**
 * Adds OfRecord to the fake Slack's workspace from Organization settings, as an administrator's
 * page; another run may have added it already, and Add to Slack is offered only while none is.
 */
export async function addSlackWorkspace(admin: Page): Promise<void> {
  await admin.goto("/settings/organization");
  const slack = admin.getByRole("region", { name: "Slack" });
  await expect(slack).toBeVisible();
  const add = slack.getByRole("link", { name: "Add to Slack" });
  if (await add.isVisible()) {
    await add.click();
    await expect(
      admin.getByRole("heading", { name: "Add OfRecord to Kettle Basin" }),
    ).toBeVisible();
    await admin.getByRole("button", { name: "Allow" }).click();
    await admin.waitForURL(/\/settings\/organization/);
  }
  await expect(
    admin.getByRole("list", { name: "Slack workspaces" }).getByText("Kettle Basin"),
  ).toBeVisible();
}
