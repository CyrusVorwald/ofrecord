import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import type { APIRequestContext } from "@playwright/test";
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
  platform: "teams" | "slack";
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
  const where = input.platform === "teams" ? "Teams" : "Slack";
  expect(history.items.map((h) => h.sentence)).toContainEqual(
    expect.stringMatching(new RegExp(`^You chose Approve on Approval in ${where}\\.`)),
  );
}
