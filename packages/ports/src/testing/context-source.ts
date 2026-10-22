import { describe, expect, it } from "vitest";
import {
  type ContextAccess,
  type ContextCandidate,
  type ContextCandidateKind,
  type ContextSourcePort,
  contextCandidateKinds,
} from "../context-source.ts";
import { isPortError } from "../errors.ts";

/** The members of the port only some apps have, which a fixture names when its adapter has them. */
export type ContextSourceMember = "signIn" | "checksMember" | "attachment" | "inbox";
const optionalMembers: readonly ContextSourceMember[] = [
  "signIn",
  "checksMember",
  "attachment",
  "inbox",
];

export interface ContextSourceFixture {
  source: ContextSourcePort;
  account: string | null;
  /**
   * The access its reads use: a person's grant for a port with `signIn`, or the app's in a tenant;
   * for a port that `checksMember`, the app's naming a member of the item's chat or team.
   */
  access?: ContextAccess;
  /** A link to an item the account reads, and that item's id; one with an attachment for `attachment`. */
  item: { url: string; externalId: string };
  /** A link of this app to an item that is not there. */
  missingUrl: string;
  /** A link of another app, or none at all. */
  foreignUrl: string;
  /** Deletes `item` in the app. */
  remove(): Promise<void>;
  /** For `checksMember`: the account id at the provider of someone who is not among its members. */
  nonMember?: string;
  /**
   * For `inbox`: a shared mailbox's access, a time before its mail, and a message delivered to it
   * now, answering the id of the item it joins.
   */
  inbox?: {
    access: { tenantId: string; mailbox: string };
    since: Date;
    deliver(): Promise<string>;
  };
}

/** The shape every candidate keeps, whatever the app (`candidateProblems` in the engine checks it whole). */
export function expectCandidate(
  c: ContextCandidate,
  kinds: readonly ContextCandidateKind[] = contextCandidateKinds,
) {
  expect(kinds).toContain(c.kind);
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

const fixtureOf = <K extends keyof ContextSourceFixture>(f: ContextSourceFixture, key: K) => {
  const value = f[key];
  if (value === undefined) throw new Error(`The fixture gives no ${key}.`);
  return value as NonNullable<ContextSourceFixture[K]>;
};

/**
 * Behaviour every context connector must show (ADR 0014, section 7). `optional` names the members
 * only some apps have that this adapter has (ADR 0006, section 7): their cases run, and no other's.
 */
export function contextSourceContract(
  name: string,
  make: () => Promise<ContextSourceFixture>,
  { optional = [] }: { optional?: readonly ContextSourceMember[] } = {},
) {
  const has = (m: ContextSourceMember) => optional.includes(m);
  describe(`${name} context source contract`, () => {
    it("names its app and the kinds it gives, and has the optional members it is run with", async () => {
      const { source } = await make();
      expect(source.source).toMatch(/^[a-z][a-z_]*$/);
      expect(source.kinds.length).toBeGreaterThan(0);
      for (const k of source.kinds) expect(contextCandidateKinds).toContain(k);
      for (const m of optionalMembers) expect(source[m] !== undefined, m).toBe(has(m));
    });

    it("resolves its own link to a well-formed item, the same id each time", async () => {
      const { source, account, access, item } = await make();
      const first = await source.resolve({ account, url: item.url, ...(access ? { access } : {}) });
      const again = await source.resolve({ account, url: item.url, ...(access ? { access } : {}) });
      expect(first?.externalId).toBe(item.externalId);
      expect(again?.externalId).toBe(item.externalId);
      expectCandidate(first as ContextCandidate, source.kinds);
    });

    it("answers null for a link that is not its app's", async () => {
      const { source, account, access, foreignUrl } = await make();
      const a = access ? { access } : {};
      expect(await source.resolve({ account, url: foreignUrl, ...a })).toBeNull();
      expect(await source.resolve({ account, url: "not a link", ...a })).toBeNull();
    });

    if (has("signIn"))
      it("refuses its own link without a person's grant, since it reads only with one", async () => {
        const { source, account, item } = await make();
        await expect(source.resolve({ account, url: item.url })).rejects.toSatisfy((e) =>
          isPortError(e, "not_consented"),
        );
      });

    if (has("checksMember"))
      it("reads a link with the app's own access only for a member of its chat: none named is not_consented, another is forbidden (SB-2)", async () => {
        const f = await make();
        const access = fixtureOf(f, "access");
        if (!("tenantId" in access)) throw new Error("A member check reads with the app's access.");
        const { member: _, ...unnamed } = access;
        const read = (a: ContextAccess) =>
          f.source.resolve({ account: f.account, url: f.item.url, access: a });
        expect((await read(access))?.externalId).toBe(f.item.externalId);
        await expect(read(unnamed)).rejects.toSatisfy((e) => isPortError(e, "not_consented"));
        await expect(read({ ...unnamed, member: fixtureOf(f, "nonMember") })).rejects.toSatisfy(
          (e) => isPortError(e, "forbidden"),
        );
      });

    if (has("attachment"))
      it("reads an attachment's bytes by the ids the item gave, and refuses not_found once it is gone", async () => {
        const f = await make();
        const access = fixtureOf(f, "access");
        const item = await f.source.resolve({ account: f.account, url: f.item.url, access });
        const [first] = item?.attachments ?? [];
        if (!first) throw new Error("The fixture's item carries no attachment.");
        const asked = { access, externalId: f.item.externalId, attachmentId: first.id };
        const file = await f.source.attachment?.(asked);
        expect(file?.name).toBe(first.name);
        expect((await new Response(file?.body).arrayBuffer()).byteLength).toBeGreaterThan(0);
        await f.remove();
        await expect(f.source.attachment?.(asked)).rejects.toSatisfy((e) =>
          isPortError(e, "not_found"),
        );
      });

    if (has("inbox"))
      it("reads a shared mailbox's mail since a time, each item with who it was sent to, then only what came after its cursor", async () => {
        const f = await make();
        const { access, since, deliver } = fixtureOf(f, "inbox");
        const first = await f.source.inbox?.({ access, cursor: null, since });
        expect(first?.items.length).toBeGreaterThan(0);
        for (const i of first?.items ?? []) {
          expectCandidate(i, f.source.kinds);
          expect(i.addressedTo?.length).toBeGreaterThan(0);
        }
        const again = await f.source.inbox?.({ access, cursor: first?.cursor ?? null, since });
        expect(again?.items).toEqual([]);
        const arrived = await deliver();
        const later = await f.source.inbox?.({ access, cursor: again?.cursor ?? null, since });
        expect(later?.items.map((i) => i.externalId)).toEqual([arrived]);
      });

    it("refuses a link of its app to an item that is not there", async () => {
      const { source, account, access, missingUrl } = await make();
      const a = access ? { access } : {};
      await expect(source.resolve({ account, url: missingUrl, ...a })).rejects.toSatisfy((e) =>
        isPortError(e, "not_found"),
      );
    });

    it("fetches the item by its id, and answers null once it is gone", async () => {
      const { source, account, access, item, remove } = await make();
      const a = access ? { access } : {};
      const fetched = await source.fetch({ account, externalId: item.externalId, ...a });
      expect(fetched?.externalId).toBe(item.externalId);
      expectCandidate(fetched as ContextCandidate, source.kinds);
      await remove();
      expect(await source.fetch({ account, externalId: item.externalId, ...a })).toBeNull();
    });
  });
}
