/**
 * The hand-run live check of the Slack adapter (ADR 0006, section 7): run before a profile selects
 * it and when its version is raised, never in CI, by `pnpm --filter @ofrecord/adapter-slack test:live`. With a test
 * workspace's bot token it opens a conversation with one person, posts a card there, and rewrites
 * it. It writes every exchange it made to `exchanges/chat.recorded.json`, with credentials and
 * people redacted and the person's id swapped for a placeholder, and refuses a file that still
 * holds the token or the id. The replay test then reads it in place of Slack's published examples.
 * Record the run, with the adapter's version, in DECISIONS.md.
 *
 * The bot token needs the `chat:write` and `im:write` scopes.
 */
import type { ChatCard } from "@ofrecord/ports";
import {
  type Exchange,
  liveEnvironment,
  recordingFetch,
  writeExchanges,
} from "@ofrecord/ports/testing";
import { expect, it } from "vitest";
import { slackHost } from "./hosts.ts";

const env = liveEnvironment(["OFRECORD_LIVE_SLACK_BOT_TOKEN", "OFRECORD_LIVE_SLACK_USER"]);

it("posts a card to a real person on Slack and rewrites it, and records the exchanges", async () => {
  const exchanges: Exchange[] = [];
  // Before the adapter is imported, so every call it makes goes through the recording.
  globalThis.fetch = recordingFetch(globalThis.fetch, exchanges, {
    replace: { [env.OFRECORD_LIVE_SLACK_USER]: "U00000000" },
  });
  const { slackChat } = await import("./slack.ts");
  const host = slackHost("slack.com");
  const chat = slackChat({
    host,
    appId: "live-check",
    clientId: "live-check",
    clientSecret: "live-check",
    signingSecret: "live-check",
    clock: { now: () => new Date() },
  });
  const access = { token: env.OFRECORD_LIVE_SLACK_BOT_TOKEN };
  const card: ChatCard = {
    summary: "OfRecord's live check: this message is rewritten at once.",
    title: "Live check",
    blocks: [],
    actions: [],
  };
  const posted = await chat.post(
    { user: { tenantId: "live", userId: env.OFRECORD_LIVE_SLACK_USER }, access },
    card,
  );
  expect(posted.messageId).toMatch(/^\d+\.\d+$/);
  await chat.update(posted, { ...card, summary: "OfRecord's live check passed." }, access);
  writeExchanges(
    new URL("./exchanges/chat.recorded.json", import.meta.url),
    {
      vendor: "Slack Web API",
      source: {
        kind: "recorded",
        at: new Date().toISOString().slice(0, 10),
        adapter: "slack slackChat",
      },
      hosts: { slack: new URL(host.api).origin },
      exchanges,
    },
    env,
  );
}, 60_000);
