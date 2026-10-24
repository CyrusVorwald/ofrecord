import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { isPortError } from "@ofrecord/ports";
import { contextSearchContract, serve } from "@ofrecord/ports/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeTeams } from "./fake.ts";
import { graphOutlook } from "./outlook.ts";
import { graphSearch } from "./search.ts";
import { graphTeamsMessages } from "./teams-messages.ts";

/**
 * Microsoft 365 search as the person, against the fake Teams' drafted Graph (`drafted-graph/`):
 * no tenant is signed in to and no one's mail is read.
 */
const APP_ID = "00000000-0000-4000-8000-0000000000aa";
const clock = { now: () => new Date() };
const verifier = "a-verifier-of-at-least-forty-three-characters-long-xyz";

let server: Server;
let origin = "";
let fake: ReturnType<typeof fakeTeams>;
let handle: (r: Request) => Promise<Response> = async () => new Response(null, { status: 503 });

beforeAll(async () => {
  const served = await serve((request) => handle(request));
  server = served.server;
  origin = served.origin;
});
afterAll(() => new Promise<void>((done) => server?.close(() => done())));

const fresh = () => {
  fake = fakeTeams({ publicUrl: origin, appId: APP_ID, botEndpoint: `${origin}/bot` });
  handle = (request) => fake.surface.fetch(request);
};
const options = () => ({ cloud: fake.cloud, appId: APP_ID, appSecret: "secret", clock });

/** A person's grant through the fake's sign-in, keeping each rotated token. */
async function grantFor(account: string) {
  const search = graphSearch(options());
  const redirectUri = `${origin}/accounts/connected`;
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const back = await fetch(
    search.signIn.authorizeUrl({ state: "s", challenge, redirectUri, loginHint: account }),
    { redirect: "manual" },
  );
  const code = new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const granted = await search.signIn.exchange({ code, verifier, redirectUri });
  const grant = {
    refreshToken: granted.refreshToken,
    rotated(next: string) {
      grant.refreshToken = next;
    },
  };
  return { search, grant };
}

contextSearchContract("graph search on the recording", async () => {
  fresh();
  const { search, grant } = await grantFor("reviewer@example.com");
  return {
    port: search,
    grant,
    query: "retention",
    source: "sharepoint",
    ended: { refreshToken: "revoked-refresh-token" },
    remove: async () => fake.graph.removeDriveItem("01RETENTIONPOLICY"),
  };
});

describe("graph search", () => {
  it("finds mail, Teams, files, and events as the person, excerpts without Graph's highlights", async () => {
    fresh();
    const { search, grant } = await grantFor("reviewer@example.com");
    const found = await search.search({ grant, query: "retention", limit: 25 });
    expect(found.searched).toEqual(["outlook", "teams", "sharepoint", "onedrive"]);
    expect(found.gaps).toEqual([]);
    const by = (s: string) => found.leads.filter((l) => l.source === s).map((l) => l.kind);
    // The Cedar & Pike thread's two messages are one lead; the budget mail does not match.
    expect(by("outlook").sort()).toEqual(["mail_thread", "meeting"]);
    expect(by("teams")).toContain("chat_thread");
    expect(by("sharepoint")).toEqual(["document"]);
    expect(by("onedrive")).toEqual(["document"]);
    const policy = found.leads.find((l) => l.source === "sharepoint");
    expect(policy?.excerpt).toBe("the retention review must follow the schedule in section 4");
  });

  it("names an app the person may not search as a gap, and searches the rest", async () => {
    fresh();
    const { search, grant } = await grantFor("approver@example.com");
    const found = await search.search({ grant, query: "retention", limit: 25 });
    expect(found.gaps).toEqual([
      { source: "sharepoint", reason: "not_allowed" },
      { source: "onedrive", reason: "not_allowed" },
    ]);
    expect(found.searched).toEqual(["outlook", "teams"]);
  });

  it("reads a mail lead as the same item a pasted link of it is", async () => {
    fresh();
    const { search, grant } = await grantFor("reviewer@example.com");
    const found = await search.search({
      grant,
      query: "certificate",
      sources: ["outlook"],
      limit: 5,
    });
    const mail = found.leads.find((l) => l.kind === "mail_thread");
    const attached = await search.read({ grant, ref: mail?.ref ?? "" });
    const pasted = await graphOutlook(options()).resolve({
      account: null,
      url: fake.graph.outlookLink("AAMkAGreviewer-cedar-1"),
      access: { grant },
    });
    expect(attached).toMatchObject({ source: "outlook", outside: true });
    expect(attached?.externalId).toBe(pasted?.externalId);
  });

  it("reads a Teams lead as its thread, keyed as a pasted link of it is", async () => {
    fresh();
    const { search, grant } = await grantFor("reviewer@example.com");
    const found = await search.search({ grant, query: "harbor", sources: ["teams"], limit: 5 });
    const [lead] = found.leads;
    const attached = await search.read({ grant, ref: lead?.ref ?? "" });
    const pasted = await graphTeamsMessages(options()).resolve({
      account: null,
      url: fake.graph.teamsLink("1760000000102", "1760000000101"),
      access: {
        tenantId: fake.graph.teamsTenantId,
        member: fake.graph.oidOf("reviewer@example.com"),
      },
    });
    expect(attached?.source).toBe("teams");
    expect(attached?.externalId).toBe(pasted?.externalId);
    expect(attached?.outside).toBe(true);
  });

  it("reads a file another domain last changed as outside, and an event as a meeting", async () => {
    fresh();
    const { search, grant } = await grantFor("reviewer@example.com");
    const found = await search.search({ grant, query: "retention", limit: 25 });
    const quote = found.leads.find((l) => l.source === "onedrive");
    expect(await search.read({ grant, ref: quote?.ref ?? "" })).toMatchObject({
      kind: "document",
      outside: true,
      title: "Cedar & Pike quote.pdf",
    });
    const event = found.leads.find((l) => l.kind === "meeting");
    expect(await search.read({ grant, ref: event?.ref ?? "" })).toMatchObject({
      kind: "meeting",
      outside: false,
      externalId: "040000008200E00074C5B7101A82E008-retention",
    });
  });

  it("answers null for a reference it does not know", async () => {
    fresh();
    const { search, grant } = await grantFor("reviewer@example.com");
    expect(await search.read({ grant, ref: "nonsense" })).toBeNull();
    // A drive reference with a broken escape, as a truncated one would be.
    expect(await search.read({ grant, ref: "drive:%E0/x" })).toBeNull();
    await expect(
      search.search({ grant: { refreshToken: "revoked-refresh-token" }, query: "x", limit: 1 }),
    ).rejects.toSatisfy((e) => isPortError(e, "access_revoked"));
  });
});
