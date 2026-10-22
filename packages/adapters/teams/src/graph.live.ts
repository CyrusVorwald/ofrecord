/**
 * The hand-run live check of the Graph meetings adapter (ADR 0006, section 7): run before a profile
 * selects it and when its version is raised, never in CI, by `pnpm --filter @ofrecord/adapter-teams test:live`. It
 * reads a real meeting of the owner's test tenant by its join link, lists its transcripts, and
 * reads the oldest, then writes every exchange it made to `exchanges/graph-meetings.recorded.json`,
 * with credentials and people redacted and the tenant, the organizer, the join link and the app's id
 * swapped for placeholders, the meeting id too, which is base64 of the organizer's id and the
 * meeting's thread; the write refuses a file that still holds any of them, plainly or in base64. The replay test then reads it in
 * place of Microsoft's published examples. Record the run, with the adapter's version, in
 * DECISIONS.md.
 *
 * The tenant needs the app registration's `OnlineMeetings.Read.All` and
 * `OnlineMeetingTranscript.Read.All` application permissions, granted by its administrator, and an
 * application access policy that names the organizer.
 */
import {
  type Exchange,
  liveEnvironment,
  recordingFetch,
  writeExchanges,
} from "@ofrecord/ports/testing";
import { expect, it } from "vitest";
import { clouds } from "./cloud.ts";

const env = liveEnvironment([
  "OFRECORD_LIVE_GRAPH_TENANT",
  "OFRECORD_LIVE_GRAPH_APP_ID",
  "OFRECORD_LIVE_GRAPH_APP_SECRET",
  "OFRECORD_LIVE_GRAPH_ORGANIZER",
  "OFRECORD_LIVE_GRAPH_JOIN_URL",
]);

/** The placeholders that stand for the live tenant's own values in the recording. */
const PLACEHOLDER = {
  tenant: "00000000-0000-4000-8000-000000000001",
  organizer: "00000000-0000-4000-8000-000000000002",
  appId: "00000000-0000-4000-8000-000000000003",
};
/**
 * A placeholder thread exactly as long as `thread`, so the meeting id built from it has the real
 * one's shape and padding in base64, and the replay's paths match.
 */
const placeholderThread = (thread: string) =>
  `19:meeting_${"0".repeat(Math.max(1, Buffer.byteLength(thread) - "19:meeting_@thread.v2".length))}@thread.v2`;
/** The thread a Teams join link names, its escapes undone. */
const threadOf = (joinUrl: string) =>
  decodeURIComponent(joinUrl.split("/l/meetup-join/")[1]?.split("/")[0] ?? "");
/** Graph's id of an online meeting: base64 of `1*<organizer>*0**<thread>`. */
const meetingIdOf = (organizer: string, thread: string) => `1*${organizer}*0**${thread}`;

it("reads a real meeting's transcript from Graph, and records the exchanges", async () => {
  const exchanges: Exchange[] = [];
  // Before the adapter is imported, since its clients take the fetch there is when they are made.
  const thread = threadOf(env.OFRECORD_LIVE_GRAPH_JOIN_URL);
  const meetingId = meetingIdOf(env.OFRECORD_LIVE_GRAPH_ORGANIZER, thread);
  const threadStandIn = placeholderThread(thread);
  globalThis.fetch = recordingFetch(globalThis.fetch, exchanges, {
    base64: { [meetingId]: meetingIdOf(PLACEHOLDER.organizer, threadStandIn) },
    replace: {
      [env.OFRECORD_LIVE_GRAPH_JOIN_URL]: `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(threadStandIn)}/0`,
      [thread]: threadStandIn,
      [env.OFRECORD_LIVE_GRAPH_TENANT]: PLACEHOLDER.tenant,
      [env.OFRECORD_LIVE_GRAPH_ORGANIZER]: PLACEHOLDER.organizer,
      [env.OFRECORD_LIVE_GRAPH_APP_ID]: PLACEHOLDER.appId,
    },
  });
  const { graphMeetings } = await import("./meetings.ts");
  const graph = graphMeetings({
    cloud: clouds.commercial,
    cloudName: "commercial",
    appId: env.OFRECORD_LIVE_GRAPH_APP_ID,
    appSecret: env.OFRECORD_LIVE_GRAPH_APP_SECRET,
    clock: { now: () => new Date() },
  });
  const m = await graph.resolve({
    tenantId: env.OFRECORD_LIVE_GRAPH_TENANT,
    organizerId: env.OFRECORD_LIVE_GRAPH_ORGANIZER,
    joinUrl: env.OFRECORD_LIVE_GRAPH_JOIN_URL,
  });
  expect(m.participants[0]?.organizer).toBe(true);
  const [oldest] = await graph.transcripts(m);
  if (!oldest) throw new Error("The meeting has no transcript yet; record one in Teams first.");
  expect((await graph.transcript(m, oldest.id)).body).toMatch(/^WEBVTT/);
  writeExchanges(
    new URL("./exchanges/graph-meetings.recorded.json", import.meta.url),
    {
      vendor: "Microsoft Graph",
      source: {
        kind: "recorded",
        at: new Date().toISOString().slice(0, 10),
        adapter: "teams graphMeetings",
      },
      hosts: { graph: clouds.commercial.graph, login: clouds.commercial.loginEndpoint },
      exchanges,
    },
    { ...env, MEETING_THREAD: thread, MEETING_ID: meetingId },
  );
}, 60_000);
