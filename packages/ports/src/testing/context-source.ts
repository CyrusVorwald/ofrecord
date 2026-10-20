import { describe, expect, it } from "vitest";
import type { ContextCandidate, ContextSourcePort } from "../context-source.ts";
import { isPortError } from "../errors.ts";

export interface ContextSourceFixture {
  source: ContextSourcePort;
  account: string | null;
  /** A link to an item the account reads, and that item's id. */
  item: { url: string; externalId: string };
  /** A link of this app to an item that is not there. */
  missingUrl: string;
  /** A link of another app, or none at all. */
  foreignUrl: string;
  /** Deletes `item` in the app. */
  remove(): Promise<void>;
}

const kinds = ["meeting", "mail_thread", "chat_thread", "document", "request"];

/** The shape every candidate keeps, whatever the app (`candidateProblems` in the engine checks it whole). */
function wellFormed(c: ContextCandidate, source: ContextSourcePort) {
  expect(source.kinds).toContain(c.kind);
  expect(c.externalId.trim().length).toBeGreaterThan(0);
  expect(c.externalId.length).toBeLessThanOrEqual(500);
  if (c.url !== null) expect(new URL(c.url).protocol).toBe("https:");
  expect(c.title.trim().length).toBeGreaterThan(0);
  expect(c.title.length).toBeLessThanOrEqual(300);
  if (c.text !== null) expect(c.text.length).toBeLessThanOrEqual(100_000);
  expect(c.author.name.trim().length).toBeGreaterThan(0);
  expect(Number.isNaN(c.occurredAt.getTime())).toBe(false);
  expect(typeof c.outside).toBe("boolean");
}

/** Behaviour every context connector must show (ADR 0014, section 7). */
export function contextSourceContract(name: string, make: () => Promise<ContextSourceFixture>) {
  describe(`${name} context source contract`, () => {
    it("names its app and the kinds it gives", async () => {
      const { source } = await make();
      expect(source.source).toMatch(/^[a-z][a-z_]*$/);
      expect(source.kinds.length).toBeGreaterThan(0);
      for (const k of source.kinds) expect(kinds).toContain(k);
    });

    it("resolves its own link to a well-formed item, the same id each time", async () => {
      const { source, account, item } = await make();
      const first = await source.resolve({ account, url: item.url });
      const again = await source.resolve({ account, url: item.url });
      expect(first?.externalId).toBe(item.externalId);
      expect(again?.externalId).toBe(item.externalId);
      wellFormed(first as ContextCandidate, source);
    });

    it("answers null for a link that is not its app's", async () => {
      const { source, account, foreignUrl } = await make();
      expect(await source.resolve({ account, url: foreignUrl })).toBeNull();
      expect(await source.resolve({ account, url: "not a link" })).toBeNull();
    });

    it("refuses a link of its app to an item that is not there", async () => {
      const { source, account, missingUrl } = await make();
      await expect(source.resolve({ account, url: missingUrl })).rejects.toSatisfy((e) =>
        isPortError(e, "not_found"),
      );
    });

    it("fetches the item by its id, and answers null once it is gone", async () => {
      const { source, account, item, remove } = await make();
      const fetched = await source.fetch({ account, externalId: item.externalId });
      expect(fetched?.externalId).toBe(item.externalId);
      wellFormed(fetched as ContextCandidate, source);
      await remove();
      expect(await source.fetch({ account, externalId: item.externalId })).toBeNull();
    });
  });
}
