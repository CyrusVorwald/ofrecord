/**
 * The hand-run live check of the Graph meetings adapter (ADR 0006, section 7): run before a profile
 * selects it and when its version is raised, never in CI, by `pnpm adapter-contracts:live`. It
 * reads a real meeting of the owner's test tenant by its join link, lists its transcripts, and
 * reads the oldest, then writes every exchange it made, credentials redacted, to
 * `exchanges/graph-meetings.recorded.json`, which the replay test then reads in place of
 * Microsoft's published examples. Record the run, with the adapter's version, in DECISIONS.md.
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

it("reads a real meeting's transcript from Graph, and records the exchanges", async () => {
  const exchanges: Exchange[] = [];
  // Before the adapter is imported, since its clients take the fetch there is when they are made.
  globalThis.fetch = recordingFetch(globalThis.fetch, exchanges);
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
  writeExchanges(new URL("./exchanges/graph-meetings.recorded.json", import.meta.url), {
    vendor: "Microsoft Graph",
    source: {
      kind: "recorded",
      at: new Date().toISOString().slice(0, 10),
      adapter: "teams graphMeetings",
    },
    hosts: { graph: clouds.commercial.graph, login: clouds.commercial.loginEndpoint },
    exchanges,
  });
}, 60_000);
