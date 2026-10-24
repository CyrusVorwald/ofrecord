import type { AppManifest } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallerContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";
import { modelTextPaths } from "./gateway.ts";
import { channelKindOf } from "./rules.ts";
import { isGatedChannel } from "./tiers.ts";

/**
 * The one gateway every caller that is not a person in OfRecord passes (ADR 0013, sections 2 and 9;
 * ADR 0014, section 1; wave 5 static review B1 and section 3, parity P-A5): the assistant, MCP and
 * REST OAuth clients, and Apps, read by the same rules and modes, each act recorded with the rule
 * that decided it. A person's own channels and OfRecord's own are never gated.
 */

describe("which channels the gateway decides", () => {
  it("gates every outside caller, Apps included, and no person's or OfRecord's own channel", () => {
    for (const channel of [
      "web",
      "email",
      "teams",
      "slack",
      "api",
      "system",
      "import",
      "check",
      "fac",
    ])
      expect([channel, isGatedChannel(channel)]).toEqual([channel, false]);
    for (const channel of ["assistant", "mcp:claude-code", "api:agency-agent", "app:expense-sync"])
      expect([channel, isGatedChannel(channel)]).toEqual([channel, true]);
  });

  it("reads each gated channel as its own kind, and refuses to guess one it does not know", () => {
    expect(channelKindOf("assistant")).toBe("assistant");
    expect(channelKindOf("mcp:claude-code")).toBe("mcp");
    expect(channelKindOf("api:agency-agent")).toBe("api");
    expect(channelKindOf("app:expense-sync")).toBe("app");
    expect(channelKindOf("app")).toBe("app");
    for (const channel of ["web", "slack", "assistant:x", "mcpx:y", ""])
      expect(() => channelKindOf(channel), channel).toThrow();
  });
});

describe("whose words a free-text value is (ADR 0013, section 3)", () => {
  const op = { input: z.strictObject({ case_id: z.uuid(), body: z.string() }) };
  const input = { case_id: "01a13f9e-15f0-7035-b6e1-f1311ee48ca0", body: "Ship it Friday." };
  it("reads the person's own typed words as theirs in the assistant, and anything else as the model's", () => {
    expect(
      modelTextPaths(op, input, { personText: "Comment: Ship it Friday.", readOutsideText: false }),
    ).toEqual([]);
    expect(
      modelTextPaths(op, input, { personText: "Post something.", readOutsideText: false }),
    ).toEqual(["body"]);
  });
  it("never counts a fragment of the person's words as theirs, only a whole sentence, line, or quote", () => {
    const turn = (personText: string) => ({ personText, readOutsideText: false });
    const body = (b: string) => ({ ...input, body: b });
    // A part that reverses what was meant is the model's.
    expect(modelTextPaths(op, body("approve it now"), turn("Don't approve it now."))).toEqual([
      "body",
    ]);
    expect(modelTextPaths(op, body("Ship"), turn("Ship it Friday."))).toEqual(["body"]);
    // A whole sentence, a line, or a quoted span is theirs.
    expect(modelTextPaths(op, body("Ship it Friday."), turn("Thanks. Ship it Friday."))).toEqual(
      [],
    );
    expect(
      modelTextPaths(op, body("Two quotes are in."), turn('Post "Two quotes are in." on it')),
    ).toEqual([]);
  });
  it("counts every free-text value as the model's over MCP or REST, which cannot see the person's words", () => {
    expect(modelTextPaths(op, input, undefined)).toEqual(["body"]);
  });
});

const manifest = (slug: string, operations: string[]): AppManifest => ({
  slug,
  name: `App ${slug}`,
  api_version: "2026-10-11",
  scopes: operations.map((operation) => ({ operation, purpose: "For the test." })),
});

describe.skipIf(!hasDatabase())("Apps pass the one gateway", () => {
  let h: Harness;
  let processId: string;
  beforeAll(async () => {
    h = await createHarness();
    processId = (await h.installPurchaseRequest()).processId;
  });
  afterAll(() => h?.close());

  let n = 0;
  async function appCaller(operations: string[], sensitive: string[] = []) {
    const slug = `gate-${++n}`;
    const installed = await h.run<{ id: string; client_id: string; client_secret: string }>(
      "install-app",
      "admin",
      { manifest: manifest(slug, operations), project_ids: [h.organization.projectId], sensitive },
    );
    const issued = await h.service.apps.issueToken({
      clientId: installed.client_id,
      clientSecret: installed.client_secret,
      audience: ["http://localhost:3000/oauth/token"],
    });
    if (!issued.ok) throw new Error(issued.description);
    const caller = await h.service.apps.resolve(issued.tokens.access_token);
    if (!caller) throw new Error("The token did not resolve.");
    return { caller: caller as CallerContext, slug, installationId: installed.id };
  }
  const start = (caller: CallerContext | "requester") =>
    h.run<{ case: { id: string } }>("start-case", caller, {
      project_id: h.organization.projectId,
      process_id: processId,
      intake_values: {
        amount: { amount: "900", currency: "USD" },
        item: "Northwind",
        vendor: "Northwind",
        reason: "Desks",
      },
    });
  const audited = (kind: string, channel: string) =>
    h.sql("admin", (tx) =>
      rows<{ detail: { operation: string; rule: { kind: string; layer: string; id: string } } }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = ${kind} AND channel = ${channel} ORDER BY id`,
      ),
    );
  /** Saves an Organization rule on one operation, its example the act it is about. */
  const saveRule = (rule: {
    effect: "act" | "deny";
    operations: [string];
    channels?: string[];
    expect: "act" | "deny";
    on: string;
  }) =>
    h.run<{ rule_id: string }>("save-permission-rule", "admin", {
      layer: "organization",
      name: "A rule",
      effect: rule.effect,
      operations: rule.operations,
      ...(rule.channels ? { channels: rule.channels } : {}),
      examples: [{ operation: rule.operations[0], channel: rule.on, expect: rule.expect }],
    });

  it("writes an Installation's grants as an Organization rule on its channel, which only the Installation changes", async () => {
    const { slug, installationId } = await appCaller(["start-case", "list-cases"]);
    const listed = await h.run<{
      rules: {
        rule_id: string;
        installation_id: string | null;
        channels: string[];
        operations: string[];
      }[];
    }>("list-permission-rules", "admin", {});
    const grant = listed.rules.find((r) => r.installation_id === installationId);
    expect(grant).toMatchObject({
      channels: [`app:${slug}`],
      operations: ["cancel-case-callback", "list-cases", "start-case"],
    });
    const changed = await failure(
      h.run("remove-permission-rule", "admin", { rule_id: grant?.rule_id }),
    );
    expect(changed.message).toBe(
      "This rule is what an app was granted. Change it on the app's page.",
    );
  });

  it("stores a group's operations as granted, so a later release widens nothing (B11), and tells a narrowed token what to ask for (B16)", async () => {
    const slug = `gate-${++n}`;
    const installed = await h.run<{ id: string; client_id: string; client_secret: string }>(
      "install-app",
      "admin",
      {
        manifest: {
          slug,
          name: `App ${slug}`,
          api_version: "2026-10-11",
          scopes: [{ group: "cases", purpose: "For the test." }],
        },
        project_ids: [h.organization.projectId],
      },
    );
    const listed = await h.run<{
      rules: { installation_id: string | null; operations: string[] }[];
    }>("list-permission-rules", "admin", {});
    const grant = listed.rules.find((r) => r.installation_id === installed.id);
    expect(grant?.operations).toContain("start-case");
    expect(grant?.operations.some((o) => o.startsWith("group:") || o === "*")).toBe(false);
    const issued = await h.service.apps.issueToken({
      clientId: installed.client_id,
      clientSecret: installed.client_secret,
      audience: ["http://localhost:3000/oauth/token"],
      scope: "list-cases",
    });
    if (!issued.ok) throw new Error(issued.description);
    const narrow = await h.service.apps.resolve(issued.tokens.access_token);
    if (!narrow) throw new Error("The token did not resolve.");
    expect((await failure(start(narrow as CallerContext))).message).toBe(
      "This token does not carry start-case. Ask for a token with it, or with no scope named.",
    );
  });

  it("refuses an App's write an Organization rule with no channel denies, and records the rule", async () => {
    const { caller, slug } = await appCaller(["start-case"]);
    await start(caller);
    const rule = await saveRule({
      effect: "deny",
      operations: ["start-case"],
      on: `app:${slug}`,
      expect: "deny",
    });
    const refused = await failure(start(caller));
    expect(refused.code).toBe("not_permitted");
    expect(refused.message).toBe(
      `App ${slug} cannot do that here, under a rule of the organization.`,
    );
    const refusals = await audited("client.refused", `app:${slug}`);
    expect(refusals.at(-1)?.detail).toMatchObject({
      operation: "start-case",
      rule: { kind: "rule", layer: "organization", id: rule.rule_id },
    });
    // The person's own call is not the rules' to decide.
    await start("requester");
    await h.run("remove-permission-rule", "admin", { rule_id: rule.rule_id });
    const acted = await audited("client.acted", `app:${slug}`);
    expect(acted[0]?.detail).toMatchObject({ operation: "start-case", rule: { kind: "rule" } });
  });

  it("suspends every App's writes in read only, and never offers an App a mode that drafts", async () => {
    const { caller, slug } = await appCaller(["start-case", "list-cases"]);
    await h.run("set-permission-mode", "admin", {
      layer: "organization",
      channel_kind: "app",
      modes: ["read_only"],
    });
    try {
      expect((await failure(start(caller))).message).toBe(`App ${slug} may only read here.`);
      // Reading goes on.
      await h.run("list-cases", caller, { project_id: h.organization.projectId });
    } finally {
      await h.run("set-permission-mode", "admin", {
        layer: "organization",
        channel_kind: "app",
        modes: [],
      });
    }
    expect(
      (
        await failure(
          h.run("set-permission-mode", "admin", {
            layer: "organization",
            channel_kind: "app",
            modes: ["draft_all", "default"],
          }),
        )
      ).message,
    ).toBe("An app cannot draft. Choose read only to stop its writes.");
  });

  it("refuses an App's write that cannot be undone, unless the Organization allows it for that App by name", async () => {
    const { caller, slug } = await appCaller(["add-evidence", "get-case"]);
    const started = await h.startPurchase({ amount: "30000", vendor: "Undo" });
    const { quote } = await h.bindQuoteAndJustification(started.case.id);
    await h.decide("requester", started.case.id, "documents", "Submit");
    const next = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId: h.organization.projectId,
      documentId: quote.documentId,
    });
    const evidence = {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      kind: "document",
      document_version_id: next.versionIds.at(-1),
      requirement_id: "documents",
    };
    const refused = await failure(h.run("add-evidence", caller, evidence));
    expect(refused.message).toBe(
      `App ${slug} cannot do that here. It cannot be taken back. A person can, or an administrator can allow it for App ${slug} with a rule.`,
    );
    // A rule for every App does not bypass for one; a rule naming this App does.
    const every = await saveRule({
      effect: "act",
      operations: ["add-evidence"],
      channels: ["app"],
      on: `app:${slug}`,
      expect: "act",
    });
    expect((await failure(h.run("add-evidence", caller, evidence))).code).toBe("not_permitted");
    await h.run("remove-permission-rule", "admin", { rule_id: every.rule_id });
    await saveRule({
      effect: "act",
      operations: ["add-evidence"],
      channels: [`app:${slug}`],
      on: `app:${slug}`,
      expect: "act",
    });
    await h.run("add-evidence", caller, evidence);
  });

  it("takes decide's tier for a start that also submits: an App's submit is refused as its decide is (review S6)", async () => {
    const { caller, slug } = await appCaller(["start-case"]);
    // A plain start acts at its own tier.
    await start(caller);
    const refused = await failure(
      h.run("start-case", caller, {
        project_id: h.organization.projectId,
        process_id: processId,
        intake_values: {
          amount: { amount: "900", currency: "USD" },
          item: "Northwind",
          vendor: "Northwind",
          reason: "Desks",
        },
        submit: true,
      }),
    );
    expect(refused.message).toBe(
      `App ${slug} cannot do that here. A command waits for a person. A person can, or an administrator can allow it for App ${slug} with a rule.`,
    );
  });
});

describe.skipIf(!hasDatabase())("an outside client and the person's Drafts", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  const mcp = { channel: "mcp:claude-code" as const };
  interface Drafted {
    draft: { id: string; status: string };
  }

  it("withdraws only a Draft it made, never a judgement, and records the rule (exploratory X-S6)", async () => {
    const c = await h.purchaseToApproval();
    const comment = await h.runFull<Drafted>(
      "create-comment",
      "approver",
      { case_id: c.case.id, body: "Looks right." },
      mcp,
    );
    // Another client cannot withdraw it.
    expect(
      (
        await failure(
          h.run(
            "discard-draft",
            "approver",
            { draft_id: comment.body.draft.id },
            {
              channel: "mcp:codex",
            },
          ),
        )
      ).message,
    ).toBe("Only you can discard a draft another client made, in OfRecord.");
    const judgement = await h.runFull<Drafted>(
      "decide",
      "approver",
      {
        project_id: h.organization.projectId,
        case_id: c.case.id,
        requirement_id: "approval",
        outcome: "Approve",
      },
      mcp,
    );
    expect(judgement.status).toBe(202);
    expect(
      (
        await failure(
          h.run("discard-draft", "approver", { draft_id: judgement.body.draft.id }, mcp),
        )
      ).message,
    ).toBe("Only you can discard a review or approval waiting for you, in OfRecord.");
    // Its own non-judgement Draft it may withdraw, and the record names the rule.
    await h.run("discard-draft", "approver", { draft_id: comment.body.draft.id }, mcp);
    const discarded = await h.sql("admin", (tx) =>
      rows<{ detail: { rule?: { kind: string } } }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'draft.discarded' AND subject_id = ${comment.body.draft.id}`,
      ),
    );
    expect(discarded[0]?.detail.rule).toMatchObject({ kind: "builtin" });
    // The person may always discard, the judgement included.
    await h.run(
      "discard-draft",
      "approver",
      { draft_id: judgement.body.draft.id },
      {
        channel: "web",
      },
    );
  });
});
