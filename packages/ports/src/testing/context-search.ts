import { describe, expect, it } from "vitest";
import type { ContextSearchPort } from "../context-search.ts";
import type { ContextCandidate, ContextGrant } from "../context-source.ts";
import { isPortError, PortError } from "../errors.ts";

export interface ContextSearchFixture {
  port: ContextSearchPort;
  /** A grant of a person who can read what `query` finds. */
  grant: ContextGrant;
  /** A query that finds at least one lead in `source`, and one in another app it covers. */
  query: string;
  source: string;
  /** A grant the provider no longer takes. */
  ended: ContextGrant;
  /** Deletes everything `query` finds in the app. */
  remove(): Promise<void>;
}

const kinds = ["meeting", "mail_thread", "chat_thread", "document", "request"];

function wellFormedCandidate(c: ContextCandidate) {
  expect(kinds).toContain(c.kind);
  expect(c.externalId.length).toBeGreaterThan(0);
  expect(c.externalId.length).toBeLessThanOrEqual(500);
  if (c.url !== null) expect(new URL(c.url).protocol).toBe("https:");
  expect(c.title.trim().length).toBeGreaterThan(0);
  expect(typeof c.outside).toBe("boolean");
}

/** Behaviour every federated search provider must show (ADR 0014, section 7). */
export function contextSearchContract(name: string, make: () => Promise<ContextSearchFixture>) {
  describe(`${name} context search contract`, () => {
    it("names its provider, the apps it covers, and signs the person in read only", async () => {
      const { port } = await make();
      expect(port.provider).toMatch(/^[a-z][a-z_]*$/);
      expect(port.signIn.provider).toBe(port.provider);
      expect(port.covers.length).toBeGreaterThan(0);
      for (const s of port.signIn.scopes) expect(s).not.toMatch(/write|send|manage/i);
    });

    it("answers well-formed leads, within the limit, only from apps it covers", async () => {
      const { port, grant, query, source } = await make();
      const found = await port.search({ grant, query, limit: 25 });
      expect(found.leads.length).toBeGreaterThan(0);
      expect(found.leads.length).toBeLessThanOrEqual(25);
      expect(found.leads.some((l) => l.source === source)).toBe(true);
      for (const l of found.leads) {
        expect(port.covers).toContain(l.source);
        expect(kinds).toContain(l.kind);
        expect(l.ref.length).toBeGreaterThan(0);
        expect(l.ref.length).toBeLessThanOrEqual(1000);
        if (l.url !== null) expect(new URL(l.url).protocol).toBe("https:");
        expect(l.title.trim().length).toBeGreaterThan(0);
        if (l.excerpt !== null) expect(l.excerpt.length).toBeLessThanOrEqual(500);
        expect(l.excerpt ?? "").not.toMatch(/<\/?[a-z][^>]*>/i);
        expect(Number.isNaN(l.occurredAt.getTime())).toBe(false);
      }
      for (const s of [...found.searched, ...found.gaps.map((g) => g.source)])
        expect(port.covers).toContain(s);
      const one = await port.search({ grant, query, limit: 1 });
      expect(one.leads.length).toBeLessThanOrEqual(1);
    });

    it("narrows to the apps asked for", async () => {
      const { port, grant, query, source } = await make();
      const found = await port.search({ grant, query, sources: [source], limit: 25 });
      expect(found.searched).toEqual([source]);
      for (const l of found.leads) expect(l.source).toBe(source);
    });

    it("reads a lead again to attach it, the same item each time, and null once it is gone", async () => {
      const { port, grant, query, source, remove } = await make();
      const [lead] = (await port.search({ grant, query, sources: [source], limit: 25 })).leads;
      if (!lead) throw new Error("The query found nothing.");
      const first = await port.read({ grant, ref: lead.ref });
      const again = await port.read({ grant, ref: lead.ref });
      if (!first) throw new Error("The lead could not be read.");
      wellFormedCandidate(first);
      expect(first.source).toBe(lead.source);
      expect(again?.externalId).toBe(first.externalId);
      await remove();
      expect(await port.read({ grant, ref: lead.ref })).toBeNull();
    });

    it("refuses a grant that ended", async () => {
      const { port, ended, query } = await make();
      await expect(port.search({ grant: ended, query, limit: 5 })).rejects.toSatisfy((e) =>
        isPortError(e, "access_revoked"),
      );
    });
  });
}

/**
 * A search provider over items held in memory, for the service's tests and the contract's own: it
 * covers the apps its items are in, finds by words in the title or text, and takes one live grant.
 */
export function memoryContextSearch(
  items: (ContextCandidate & { source: string })[],
  options: { provider?: string; covers?: string[]; refreshToken?: string } = {},
): ContextSearchPort & { items: typeof items; searches: string[] } {
  const provider = options.provider ?? "microsoft";
  const covers = options.covers ?? [...new Set(items.map((i) => i.source))];
  const live = options.refreshToken ?? "refresh-search";
  const searches: string[] = [];
  const held = { items };
  const use = (grant: ContextGrant) => {
    if (grant.refreshToken !== live) throw new PortError("access_revoked", "That grant ended.");
  };
  return {
    provider,
    covers,
    items,
    searches,
    // Each app's scope is `<app>.Read`, asked when the person first connects that app.
    signIn: {
      provider,
      scopes: ["openid", ...covers.map((a) => `${a}.Read`)],
      authorizeUrl: ({ state, scopes }) =>
        `https://login.example/authorize?state=${state}&scope=${encodeURIComponent((scopes ?? []).join(" "))}`,
      async exchange({ code, scopes }) {
        return {
          account: code,
          refreshToken: live,
          scopes: [...(scopes ?? ["openid", ...covers.map((a) => `${a}.Read`)])],
        };
      },
      scopesFor: (apps) => ["openid", ...apps.map((a) => `${a}.Read`)],
      appsGranted: (scopes) => covers.filter((a) => scopes.includes(`${a}.Read`)),
    },
    async search({ grant, query, sources, limit }) {
      use(grant);
      searches.push(query);
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const searched = covers.filter((s) => !sources || sources.includes(s));
      const leads = held.items
        .filter((i) => searched.includes(i.source))
        .filter((i) => words.every((w) => `${i.title} ${i.text ?? ""}`.toLowerCase().includes(w)))
        .slice(0, limit)
        .map((i) => ({
          source: i.source,
          kind: i.kind,
          ref: `${i.source}|${i.externalId}`,
          url: i.url,
          title: i.title,
          excerpt: i.text?.slice(0, 200) ?? null,
          author: i.author,
          occurredAt: i.occurredAt,
        }));
      return { leads, searched, gaps: [] };
    },
    async read({ grant, ref }) {
      use(grant);
      return held.items.find((i) => `${i.source}|${i.externalId}` === ref) ?? null;
    },
  };
}
