import type {
  ContextAccess,
  ContextCandidate,
  ContextFile,
  ContextSourcePort,
} from "@ofrecord/ports";
import { PortError, threadText } from "@ofrecord/ports";
import { memoryContextSearch } from "@ofrecord/ports/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, refusedWith } from "../testing/harness.ts";
import { CASE_MAILBOX_RULE } from "./mailbox.ts";
import { recordContext } from "./store.ts";

type Item = {
  id: string;
  source: string;
  title: string;
  excerpt: string | null;
  outside: boolean;
  visibility: string;
  author: { actor_id: string | null; address: string | null };
  linked: { by: string; rule: string | null };
};

const file = (text: string): ContextFile => ({
  name: "COI.pdf",
  contentType: "application/pdf",
  body: new Response(text).body as ReadableStream<Uint8Array>,
});

const thread = (id: string, over: Partial<ContextCandidate> = {}): ContextCandidate => ({
  kind: "mail_thread",
  externalId: `<${id}@mail.example>`,
  url: `https://outlook.example/mail/id/${id}`,
  title: `Thread ${id}`,
  text: `The words of thread ${id}.`,
  author: { name: "Dana Pike", address: "dana@cedarpike.example" },
  occurredAt: new Date("2026-10-10T10:00:00Z"),
  outside: true,
  ...over,
});

/**
 * A pretend Outlook that reads only with a person's grant: each refresh token works once and is
 * rotated, as Entra's are; `ended` holds tokens the provider no longer takes.
 */
function fakeOutlook() {
  const live = new Set<string>();
  const ended = new Set<string>();
  const items = new Map<string, ContextCandidate>();
  const inbox: ContextCandidate[] = [];
  const reads: ContextAccess[] = [];
  let issued = 0;
  const use = (access: ContextAccess | undefined) => {
    if (!access) throw new PortError("not_consented", "Connect it.");
    reads.push(access);
    if (!("grant" in access)) return;
    const { refreshToken } = access.grant;
    if (ended.has(refreshToken)) throw new PortError("access_revoked", "Ended.");
    if (!live.delete(refreshToken)) throw new PortError("access_revoked", "Not issued.");
    issued += 1;
    const next = `refresh-${issued}`;
    live.add(next);
    access.grant.rotated?.(next);
  };
  const port: ContextSourcePort = {
    source: "outlook",
    kinds: ["mail_thread"],
    signIn: {
      provider: "microsoft",
      scopes: ["openid", "email", "offline_access", "Mail.Read"],
      authorizeUrl: ({ state, redirectUri }) =>
        `https://login.example/authorize?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`,
      async exchange({ code }) {
        issued += 1;
        const refreshToken = `refresh-${issued}`;
        live.add(refreshToken);
        return { account: code, refreshToken, scopes: ["Mail.Read"] };
      },
    },
    async resolve({ url, access }) {
      const id = /^https:\/\/outlook\.example\/mail\/id\/(.+)$/.exec(url)?.[1];
      if (!id) return null;
      use(access);
      const found = items.get(id);
      if (!found) throw new PortError("not_found", "Not there.");
      return found;
    },
    async fetch() {
      return null;
    },
    async attachment({ access, attachmentId }) {
      use(access);
      return file(`bytes of ${attachmentId}`);
    },
    async inbox({ access, cursor }) {
      reads.push(access);
      const from = Number(cursor ?? 0);
      return { items: inbox.slice(from), cursor: String(inbox.length) };
    },
  };
  return { port, items, inbox, live, ended, reads };
}

/** A pretend Teams the app reads itself, in the tenant it is given. */
function fakeTeamsApp(): ContextSourcePort & { tenants: string[] } {
  const tenants: string[] = [];
  return {
    source: "teams",
    kinds: ["chat_thread"],
    tenants,
    async resolve({ url, access }) {
      if (!url.startsWith("https://teams.example/")) return null;
      if (!access || !("tenantId" in access)) throw new PortError("not_consented", "No tenant.");
      tenants.push(access.tenantId);
      return thread("teams", { kind: "chat_thread", url, outside: false });
    },
    async fetch() {
      return null;
    },
  };
}

/**
 * Outlook mail and Teams messages as context (wave 6, slice K2; ADR 0014, section 7): a person's
 * own mailbox connected by their choice, links read with their grant and shown to others by subject
 * alone, attachments kept as Documents, the app's own reads in the Organization's tenant, and the
 * Case mailbox, all written through the one writer.
 */
describe.skipIf(!hasDatabase())("context connectors", () => {
  let h: Harness;
  let outlook: ReturnType<typeof fakeOutlook>;
  let teams: ReturnType<typeof fakeTeamsApp>;
  let search: ReturnType<typeof memoryContextSearch>;
  let projectId: string;
  let caseId: string;
  let caseNumber: number;
  let slug: string;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    outlook = fakeOutlook();
    teams = fakeTeamsApp();
    h.deps.ports.contextSources = { outlook: outlook.port, teams };
    search = memoryContextSearch(
      [
        { ...thread("found", { title: "Retention review certificate" }), source: "outlook" },
        {
          ...thread("chat", {
            kind: "chat_thread",
            title: "Retention review second quote",
            outside: false,
            author: { name: "Rowan", address: null },
          }),
          source: "teams",
        },
      ],
      { covers: ["outlook", "teams", "sharepoint"] },
    );
    projectId = h.organization.projectId;
    const started = await h.submittedPurchase();
    caseId = started.id;
    caseNumber = started.number;
    slug = (
      await h.sql("admin", (tx) =>
        rows<{ slug: string }>(tx, sql`SELECT slug FROM projects WHERE id = ${projectId}`),
      )
    )[0]?.slug as string;
    for (const id of ["a", "b", "c"]) outlook.items.set(id, thread(id));
    outlook.items.set(
      "files",
      thread("files", {
        attachments: [
          { id: "m1|att1", name: "COI.pdf", contentType: "application/pdf", sizeBytes: 10 },
        ],
      }),
    );
  });
  afterAll(() => h.close());

  const at = {
    get project_id() {
      return projectId;
    },
    get case_id() {
      return caseId;
    },
  };
  const link = (person: "requester" | "reviewer", url: string, extra = {}) =>
    h.run<Item>("link-context", person, { project_id: projectId, case_id: caseId, url, ...extra });
  const accounts = (person: "requester" | "reviewer") =>
    h.run<{ items: { provider: string; account: string | null }[] }>(
      "list-context-accounts",
      person,
      {},
    );
  async function connect(person: "requester" | "reviewer") {
    const { authorize_url } = await h.run<{ authorize_url: string }>(
      "connect-context-account",
      person,
      { provider: "microsoft" },
    );
    const asked = new URL(authorize_url);
    expect(asked.searchParams.get("redirect_uri")).toBe("http://localhost:3000/accounts/connected");
    const state = asked.searchParams.get("state") ?? "";
    expect(
      await h.service.contextAccounts.finish(h.caller(person), {
        code: `${person}@example.com`,
        state,
      }),
    ).toBe("microsoft");
    return state;
  }

  it("asks a person to connect Outlook before a link from their mailbox is read", async () => {
    await expect(link("requester", "https://outlook.example/mail/id/a")).rejects.toSatisfy(
      refusedWith("context-account-needed"),
    );
    expect((await accounts("requester")).items).toEqual([
      {
        provider: "microsoft",
        apps: ["outlook"],
        available: true,
        account: null,
        connected_at: null,
      },
    ]);
  });

  it("connects a person's own mailbox once per sign-in, for them alone", async () => {
    const state = await connect("requester");
    await expect(
      h.service.contextAccounts.finish(h.caller("requester"), { code: "x", state }),
    ).rejects.toThrow("This account sign-in has expired or is not yours.");
    expect((await accounts("requester")).items.map((a) => a.account)).toEqual([
      "requester@example.com",
    ]);
    expect((await accounts("reviewer")).items.map((a) => a.account)).toEqual([null]);
    const [connected] = await h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'context_account.connected' ORDER BY created_at DESC LIMIT 1`,
      ),
    );
    expect(connected?.detail).toMatchObject({ provider: "microsoft" });
  });

  it("links a thread with the person's grant, keeping the token it rotated to, shown to others by subject alone", async () => {
    const before = outlook.reads.length;
    const linked = await link("requester", "https://outlook.example/mail/id/a");
    expect(linked).toMatchObject({ source: "outlook", visibility: "title_only", outside: true });
    // The provider rotated the token; the kept one works for the next link.
    const second = await link("requester", "https://outlook.example/mail/id/b");
    expect(second.title).toBe("Thread b");
    expect(outlook.reads.length).toBe(before + 2);
    const text = (person: "requester" | "reviewer", id: string) =>
      h.run<{ text: string | null }>("get-context-item", person, {
        project_id: projectId,
        case_id: caseId,
        context_item_id: id,
      });
    expect((await text("requester", linked.id)).text).toBe("The words of thread a.");
    expect((await text("reviewer", linked.id)).text).toBeNull();
  });

  it("shares a thread whole when the person asks to", async () => {
    const linked = await link("requester", "https://outlook.example/mail/id/c", {
      visibility: "case",
    });
    expect(linked.visibility).toBe("case");
  });

  it("keeps a thread's attachments as documents a person may add as evidence, once", async () => {
    await link("requester", "https://outlook.example/mail/id/files");
    const kept = () =>
      h.sql("admin", (tx) =>
        rows<{ name: string; source: string; source_item_id: string }>(
          tx,
          sql`SELECT d.name, v.source, v.source_item_id FROM documents d
                JOIN document_versions v ON v.document_id = d.id
               WHERE d.document_type_slug = 'mail-attachment' AND d.project_id = ${projectId}`,
        ),
      );
    expect(await kept()).toEqual([
      { name: "COI.pdf", source: "outlook", source_item_id: "m1|att1" },
    ]);
    // The same thread on another case brings the same file, which stays one document.
    const other = (await h.submittedPurchase()).id;
    await h.run("link-context", "requester", {
      project_id: projectId,
      case_id: other,
      url: "https://outlook.example/mail/id/files",
    });
    expect(await kept()).toHaveLength(1);
  });

  it("ends a grant the provider ended, and asks the person to connect again", async () => {
    for (const t of outlook.live) outlook.ended.add(t);
    outlook.items.set("d", thread("d"));
    await expect(link("requester", "https://outlook.example/mail/id/d")).rejects.toSatisfy(
      refusedWith("context-account-needed"),
    );
    expect((await accounts("requester")).items.map((a) => a.account)).toEqual([null]);
  });

  it("ends a grant it can no longer unseal, and asks the person to connect again", async () => {
    await connect("reviewer");
    await h.sql("reviewer", (tx) =>
      tx.execute(
        sql`UPDATE account_connections SET token_sealed = 'bm90LXNlYWxlZA' WHERE actor_id = ${h.people.reviewer.id} AND revoked_at IS NULL`,
      ),
    );
    await expect(link("reviewer", "https://outlook.example/mail/id/a")).rejects.toSatisfy(
      refusedWith("context-account-needed"),
    );
    expect((await accounts("reviewer")).items.map((a) => a.account)).toEqual([null]);
  });

  it("disconnects, forgetting the grant and keeping what was linked", async () => {
    await connect("reviewer");
    const shown = await h.run<{ account: string | null }>(
      "disconnect-context-account",
      "reviewer",
      {
        provider: "microsoft",
      },
    );
    expect(shown.account).toBeNull();
    expect((await accounts("reviewer")).items.map((a) => a.account)).toEqual([null]);
    const listed = await h.run<{ items: Item[] }>("list-case-context", "requester", at);
    expect(listed.items.map((i) => i.title)).toContain("Thread a");
  });

  it("reads Teams in the organization's tenant, once an administrator recorded it", async () => {
    await expect(link("requester", "https://teams.example/1")).rejects.toSatisfy(
      refusedWith("context-account-needed"),
    );
    const tenant = "11111111-2222-4333-8444-555555555555";
    await h.run("update-organization-settings", "admin", { meetings: { teams_tenant_id: tenant } });
    const linked = await link("requester", "https://teams.example/1");
    expect(linked).toMatchObject({ source: "teams", visibility: "case" });
    expect(teams.tenants).toEqual([tenant]);
  });

  it("keeps a member's thread outside text when another wrote in it", async () => {
    outlook.items.set(
      "member",
      thread("member", { author: { name: "Riley", address: "requester@example.com" } }),
    );
    await connect("requester");
    const linked = await link("requester", "https://outlook.example/mail/id/member");
    expect(linked.author.actor_id).toBe(h.people.requester.id);
    expect(linked.outside).toBe(true);
  });

  it("never shortens a thread: a later read with fewer messages keeps every message it holds", async () => {
    const part = (id: string, at: string, words: string) => ({
      id,
      at,
      text: `From: Dana\n\n${words}`,
    });
    const whole = [
      part("<first@x>", "2026-10-02T14:05:00Z", "Attached is our certificate."),
      part("<reply@x>", "2026-10-02T16:30:00Z", "Thanks Dana, received."),
    ];
    const asRead = (parts: typeof whole) => thread("merge", { parts, text: threadText(parts) });
    outlook.items.set("merge", asRead(whole));
    await connect("requester");
    const linked = await link("requester", "https://outlook.example/mail/id/merge");
    // The Case mailbox received only the reply, copied to it.
    await h.inContext("admin", (ctx) =>
      recordContext(
        ctx,
        {
          projectId,
          caseIds: [caseId],
          source: "outlook",
          kinds: ["mail_thread"],
          connector: "outlook",
          account: "cases@example.com",
          link: { by: "rule", rule: CASE_MAILBOX_RULE },
          visibility: "case",
        },
        [
          asRead([
            part("<reply@x>", "2026-10-02T16:30:00Z", "Thanks Dana, received. Also a third line."),
          ]),
        ],
      ),
    );
    const { text } = await h.run<{ text: string | null }>("get-context-item", "requester", {
      project_id: projectId,
      case_id: caseId,
      context_item_id: linked.id,
    });
    expect(text).toContain("Attached is our certificate.");
    expect(text).toContain("Also a third line.");
    expect(text?.indexOf("Attached")).toBeLessThan(text?.indexOf("Also a third") ?? 0);
  });

  describe("federated search", () => {
    type Found = {
      leads: { provider: string; source: string; ref: string; title: string }[];
      records: {
        kind: string;
        title: string;
        excerpt: string | null;
        cite: { target_kind: string };
      }[];
      coverage: { sentence: string; not_connected: string[] };
    };
    const find = (person: "requester" | "reviewer", q: string, within?: string) =>
      h.run<Found>("search-context", person, {
        project_id: projectId,
        case_id: caseId,
        q,
        ...(within ? { within } : {}),
      });

    beforeAll(async () => {
      h.deps.ports.contextSearch = { microsoft: search };
      const policy = await h.run<{ id: string }>("create-policy", "admin", {
        project_id: projectId,
        name: "Records retention",
        slug: "records-retention",
      });
      await h.run("save-policy-version", "admin", {
        policy_id: policy.id,
        text: "Every retention review needs two written quotes over 100,000.",
        effective_from: "2026-01-01",
      });
    });

    it("searches OfRecord's own policies as the reader, and says which apps are not connected", async () => {
      const found = await find("reviewer", "retention quotes");
      expect(found.leads).toEqual([]);
      expect(found.records).toContainEqual(
        expect.objectContaining({
          kind: "policy",
          title: "Records retention",
          cite: expect.objectContaining({ target_kind: "policy_version" }),
        }),
      );
      expect(found.records.find((r) => r.kind === "policy")?.excerpt).toContain("retention review");
      expect(found.coverage.sentence).toBe(
        "Searched OfRecord as Rowan Reviewer; Outlook, Microsoft Teams, and SharePoint not connected.",
      );
    });

    it("finds the case's own transcript lines, connected items, and frozen pages, by rank, each citable", async () => {
      const meeting = await h.run<{ id: string }>("create-meeting", "requester", {
        project_id: projectId,
        case_id: caseId,
        title: "Certificate call",
        starts_at: h.clock.now().toISOString(),
        attendees: [],
        send_invitation: false,
      });
      await h.run("upload-transcript", "requester", {
        project_id: projectId,
        meeting_id: meeting.id,
        format: "webvtt",
        body: "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Dana Pike>The insurance certificate lapsed in March.</v>\n",
      });
      const page = await h.run<{ id: string; head: { id: string; text_hash: string } }>(
        "create-page",
        "requester",
        {
          project_id: projectId,
          case_id: caseId,
          kind: "memo",
          title: "Certificate memo",
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                attrs: { id: "p1" },
                content: [{ type: "text", text: "Scope." }],
              },
              {
                type: "paragraph",
                attrs: { id: "p2" },
                content: [{ type: "text", text: "We hold the certificate until it is renewed." }],
              },
            ],
          },
        },
      );
      await h.run("freeze-page", "requester", {
        project_id: projectId,
        case_id: caseId,
        page_id: page.id,
        revision_id: page.head.id,
        text_hash: page.head.text_hash,
      });
      const found = await h.run<{
        records: {
          kind: string;
          outside_author: string | null;
          meeting_id: string | null;
          cite: {
            target_kind: string;
            target_version: number | null;
            target_block_id: string | null;
          };
        }[];
      }>("search-context", "requester", {
        project_id: projectId,
        case_id: caseId,
        q: "certificate",
        within: "ofrecord",
      });
      const byKind = new Map(found.records.map((r) => [r.kind, r]));
      expect(byKind.get("transcript_segment")).toMatchObject({
        meeting_id: meeting.id,
        // A speaker no Member is known as is outside text, as the assistant reads a transcript.
        outside_author: "Dana Pike",
        cite: { target_kind: "transcript_segment" },
      });
      expect(byKind.get("context_item")?.cite.target_kind).toBe("context_item");
      expect(byKind.get("page")?.cite).toMatchObject({
        target_kind: "page_block",
        target_version: 1,
        target_block_id: "p2",
      });
    });

    it("searches the connected apps as the person, keeping no lead", async () => {
      // The memory provider takes one live grant, which its sign-in answers.
      const { authorize_url } = await h.run<{ authorize_url: string }>(
        "connect-context-account",
        "reviewer",
        { provider: "microsoft" },
      );
      const state = new URL(authorize_url).searchParams.get("state") ?? "";
      await h.service.contextAccounts.finish(h.caller("reviewer"), {
        code: "reviewer@example.com",
        state,
      });
      const before = await h.sql("admin", (tx) =>
        rows<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM context_items`),
      );
      const found = await find("reviewer", "retention review", "connected");
      expect(found.leads.map((l) => [l.provider, l.source, l.title])).toEqual([
        ["microsoft", "outlook", "Retention review certificate"],
        ["microsoft", "teams", "Retention review second quote"],
      ]);
      expect(found.records).toEqual([]);
      expect(found.coverage.sentence).toBe(
        "Searched Outlook, Microsoft Teams, and SharePoint as Rowan Reviewer.",
      );
      const after = await h.sql("admin", (tx) =>
        rows<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM context_items`),
      );
      expect(after).toEqual(before);
    });

    it("attaches a lead by reading it again as the person, marked outside at that read", async () => {
      const [lead] = (await find("reviewer", "certificate", "connected")).leads;
      search.items[0] = { ...(search.items[0] as (typeof search.items)[number]), outside: true };
      const attached = await h.run<Item>("attach-lead", "reviewer", {
        project_id: projectId,
        case_id: caseId,
        provider: "microsoft",
        ref: lead?.ref,
      });
      expect(attached).toMatchObject({
        source: "outlook",
        title: "Retention review certificate",
        outside: true,
        visibility: "title_only",
        linked: { by: "person" },
      });
      await expect(
        h.run("attach-lead", "reviewer", {
          project_id: projectId,
          case_id: caseId,
          provider: "microsoft",
          ref: lead?.ref,
        }),
      ).rejects.toSatisfy(refusedWith("context-already-linked"));
    });

    it("refuses a lead that is gone, and asks someone not connected to connect", async () => {
      await expect(
        h.run("attach-lead", "reviewer", {
          project_id: projectId,
          case_id: caseId,
          provider: "microsoft",
          ref: "outlook|<gone@mail.example>",
        }),
      ).rejects.toSatisfy(refusedWith("context-lead-gone"));
      await expect(
        h.run("attach-lead", "approver", {
          project_id: projectId,
          case_id: caseId,
          provider: "microsoft",
          ref: "outlook|<found@mail.example>",
        }),
      ).rejects.toThrow();
    });

    it("drafts an attach for the assistant, which only the person sends", async () => {
      const { assistantOf } = await import("@ofrecord/schemas");
      const { attachLead } = await import("@ofrecord/schemas/contracts/context");
      expect(assistantOf(attachLead)).toBe("draft");
    });
  });

  describe("the case mailbox", () => {
    it("shows each case its own address once an administrator sets the mailbox", async () => {
      expect(
        (await h.run<{ mailbox: string | null }>("list-case-context", "requester", at)).mailbox,
      ).toBeNull();
      const settings = await h.run<{
        case_mailbox: string | null;
        case_mailbox_available: boolean;
      }>("update-organization-settings", "admin", { case_mailbox: "Cases@Example.com" });
      expect(settings).toMatchObject({
        case_mailbox: "cases@example.com",
        case_mailbox_available: true,
      });
      expect(
        (await h.run<{ mailbox: string | null }>("list-case-context", "requester", at)).mailbox,
      ).toBe(`cases+${slug}-${caseNumber}@example.com`);
      // A plus part names a case, so the mailbox's own address has none.
      await expect(
        h.run("update-organization-settings", "admin", { case_mailbox: "cases+x@example.com" }),
      ).rejects.toThrow();
    });

    it("lands mail sent to a case's address on that case, linked by the rule, whole, attachments kept", async () => {
      const address = `cases+${slug}-${caseNumber}@example.com`;
      outlook.inbox.push(
        thread("fw", {
          title: "Quote from Cedar & Pike",
          author: { name: "Riley", address: "requester@example.com" },
          addressedTo: [address],
          attachments: [
            { id: "m9|q", name: "Quote.pdf", contentType: "application/pdf", sizeBytes: 9 },
          ],
        }),
        thread("stray", { addressedTo: ["cases@example.com"] }),
        thread("elsewhere", { addressedTo: [`cases+${slug}-99999@example.com`] }),
      );
      await h.clock.advance(6 * 60 * 1000);
      await h.drain();
      const listed = await h.run<{ items: Item[] }>("list-case-context", "reviewer", at);
      const landed = listed.items.find((i) => i.title === "Quote from Cedar & Pike");
      expect(landed).toMatchObject({
        visibility: "case",
        outside: true,
        linked: { by: "rule", rule: CASE_MAILBOX_RULE },
      });
      expect(listed.items.map((i) => i.title)).not.toContain("Thread stray");
      expect(outlook.reads.at(-1)).toEqual({
        tenantId: "11111111-2222-4333-8444-555555555555",
        mailbox: "cases@example.com",
      });
      const quote = await h.sql("admin", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT v.id FROM document_versions v WHERE v.source = 'outlook' AND v.source_item_id = 'm9|q'`,
        ),
      );
      expect(quote).toHaveLength(1);
    });

    it("reads again from where it reached, and stops once the mailbox is removed", async () => {
      const reads = outlook.reads.length;
      await h.clock.advance(6 * 60 * 1000);
      await h.drain();
      expect(outlook.reads.length).toBe(reads + 1);
      await h.run("update-organization-settings", "admin", { case_mailbox: null });
      await h.clock.advance(6 * 60 * 1000);
      await h.drain();
      await h.clock.advance(6 * 60 * 1000);
      await h.drain();
      expect(outlook.reads.length).toBe(reads + 1);
    });
  });
});
