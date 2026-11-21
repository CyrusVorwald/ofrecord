import { purchaseRequest } from "@ofrecord/engine/fixtures/purchase-request";
import { visibleText } from "@ofrecord/ports";
import { contracts, Drafted, type OperationDefinition } from "@ofrecord/schemas";
import { DEFAULT_TOOLSETS, type ResolvedToken, type Service } from "@ofrecord/service";
import { limitEngineReads, unescapeHtml } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { apiErrorOf } from "./caller.ts";
import { ALL_TOOLSETS } from "./mcp/http.ts";
import { resourceKinds } from "./mcp/resources.ts";
import { createMcpEndpoint, usable } from "./mcp/server.ts";
import { titleOf, toolOf, toolsOf } from "./mcp/tools.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";
import {
  appFetch,
  connectMcp,
  consent,
  LOOPBACK_REDIRECT,
  type McpTestClient,
} from "./testing/mcp-client.ts";

/**
 * The hosted MCP endpoint (docs/api-surface.md, MCP; ADR 0013; ADR 0014, layer 3), driven by the
 * official SDK's client set up as Claude Code sets one up: it registers at sign-in, asks no scope,
 * and returns to a loopback address. The person's consent goes through the app's own page with
 * their web session.
 */
const ops = contracts as readonly OperationDefinition[];

describe("the tool list, generated from the registry", () => {
  it("has one tool per operation, under its name, with its strict input and its output", () => {
    const { tools } = toolsOf(ops);
    expect(tools.map((t) => t.name)).toEqual(ops.map((op) => op.name));
    for (const op of ops) {
      const tool = toolOf(op);
      expect(tool.inputSchema.type, op.name).toBe("object");
      expect(tool.inputSchema.additionalProperties, op.name).toBe(false);
      expect(tool.outputSchema.type, op.name).toBe("object");
      expect(tool.description).toBe(op.description);
      expect(tool.title).toBe(titleOf(op.name));
    }
  });

  it("requires base_version with rule_id in save-permission-rule's input, as its contract refuses one without it", () => {
    const save = ops.find((op) => op.name === "save-permission-rule") as OperationDefinition;
    expect(toolOf(save).inputSchema.dependentRequired).toEqual({ rule_id: ["base_version"] });
  });

  it("names every tool so a client's rules can name it exactly: lowercase words and hyphens, at most 64 characters", () => {
    for (const op of ops) expect(op.name).toMatch(/^[a-z][a-z0-9-]{0,63}$/);
  });

  it("keeps every description under the 2,048 characters a client sends the model up front", () => {
    for (const op of ops) expect(op.description.length, op.name).toBeLessThan(2048);
  });

  it("lists a tool only to a caller who could use it: its permissions held, and a judgement only where the profile lets a client draft one", () => {
    const waive = ops.find((op) => op.name === "waive-requirement") as OperationDefinition;
    const decide = ops.find((op) => op.name === "decide") as OperationDefinition;
    const all = new Set(ops.flatMap((op) => op.permissions));
    expect(usable(waive, all, true)).toBe(true);
    expect(usable(waive, all, false)).toBe(false);
    // decide is tier 3 on a submission, so it stays; drafting a judgement with it is refused.
    expect(usable(decide, all, false)).toBe(true);
    const invite = ops.find((op) => op.name === "invite-member") as OperationDefinition;
    expect(usable(invite, new Set(), true)).toBe(invite.permissions.length === 0);
  });

  it("states every hint, true or false, and honestly: reads read, only removals are destructive, and idempotent where the registry says", () => {
    for (const op of ops) {
      const { annotations } = toolOf(op);
      expect(annotations.readOnlyHint, op.name).toBe(op.kind === "read");
      expect(annotations.destructiveHint, op.name).toBe(
        op.kind !== "read" && op.destructive === true,
      );
      expect(annotations.idempotentHint, op.name).toBe(
        op.kind === "read" || op.idempotent === true,
      );
      // Open-world exactly where the act reaches outside the Organization (parity P-0b).
      expect(annotations.openWorldHint, op.name).toBe(op.sensitive?.includes("outside") === true);
    }
    const open = ops.filter((op) => toolOf(op).annotations.openWorldHint).map((op) => op.name);
    expect(open).toEqual(expect.arrayContaining(["send-notice-again", "create-webhook"]));
    expect(open).not.toContain("create-record");
    const destructive = ops.filter((op) => op.destructive).map((op) => op.name);
    // Not Attio's every write: a handful, each one ending or removing something.
    expect(destructive.length).toBeLessThan(ops.filter((op) => op.kind !== "read").length / 3);
    expect(destructive).toContain("close-case");
    expect(destructive).not.toContain("create-record");
  });

  it("lets a write answer its result or a Draft, as its output schema says", () => {
    const write = toolOf(ops.find((op) => op.name === "decide") as OperationDefinition);
    expect(write.outputSchema.anyOf).toHaveLength(2);
    const read = toolOf(ops.find((op) => op.name === "list-cases") as OperationDefinition);
    expect(read.outputSchema.anyOf).toBeUndefined();
  });

  it("answers a renamed tool's old name with the operation it became", () => {
    const renamed = { ...(ops[0] as OperationDefinition), aliases: ["who-am-i"] };
    const { resolve, tools } = toolsOf([renamed]);
    expect(resolve("who-am-i")).toEqual({ op: renamed, alias: "who-am-i" });
    expect(tools.map((t) => t.name)).not.toContain("who-am-i");
    // Found by Map: a name like an object's own property is no tool (Claude Code's `__proto__` fix).
    for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty"])
      expect(resolve(name)).toBeNull();
  });

  it("keeps /mcp's default list small: its tools counted, its definitions under a measured size", () => {
    // The largest default list a person is served: every permission held, judgements allowed.
    const held = new Set(ops.flatMap((op) => op.permissions));
    const byName = new Map(ops.map((op) => [op.name, op] as const));
    const shown = toolsOf(ops).tools.filter((tool) => {
      const op = byName.get(tool.name) as OperationDefinition;
      return (
        usable(op, held, true) && (DEFAULT_TOOLSETS.includes(op.group) || op.name === "whoami")
      );
    });
    const bytes = Buffer.byteLength(
      JSON.stringify(shown.map(({ outputSchema: _, ...definition }) => definition)),
    );
    // Measured 2026-10-28: 51 tools and 92,826 bytes without output schemas; the cap is that and
    // about a tenth. A group added to the default, or a tool grown past the cap, is a choice to
    // review here (quality api R-2).
    expect(shown.length).toBe(51);
    expect(bytes).toBeLessThan(102_000);
  });

  it("names no registry group as the address that serves every group", () => {
    expect(ops.map((op) => op.group)).not.toContain(ALL_TOOLSETS);
    for (const group of DEFAULT_TOOLSETS) expect(ops.map((op) => op.group)).toContain(group);
  });

  it("serves each resource kind through a registry read, and says how much of a history it holds", () => {
    for (const kind of resourceKinds)
      expect(
        ops.map((op) => op.name),
        kind.name,
      ).toContain(kind.operation);
    const history = resourceKinds.find((k) => k.name === "case-history");
    // A read of one page cannot hold every entry; the description names the bound and the tool.
    expect(history?.description).toContain(`first ${history?.fixed?.limit} entries`);
    expect(history?.description).toContain(history?.operation);
  });
});

describe("the MCP endpoint's failures", () => {
  const token = {
    scope: "read write",
    client: { client_id: "client", slug: "client", access: "write" },
    session: {},
    actor: { id: "actor" },
  } as unknown as ResolvedToken;
  const post = (body: unknown) =>
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify(body),
    });

  it("logs a list's or a call's failure and answers the API's sentence, never the raw message", async () => {
    const raw = new Error("connection terminated: secret detail");
    const failing = {
      registry: { definitions: () => ops },
      execute: async () => {
        throw raw;
      },
    } as unknown as Service;
    const endpoint = createMcpEndpoint({ service: failing, release: "test", judgements: false });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const [id, method, params] of [
        [1, "resources/list", undefined],
        [2, "tools/list", undefined],
        [3, "tools/call", { name: "whoami", arguments: {} }],
      ] as const) {
        const response = await endpoint.fetch(post({ jsonrpc: "2.0", id, method, params }), {
          token,
          view: { groups: "all", readOnly: false },
          requestId: `request-${id}`,
        });
        const text = await response.text();
        const data = text.startsWith("event:")
          ? (text.split("\n").find((line) => line.startsWith("data:")) ?? "").slice(5)
          : text;
        expect(JSON.parse(data).error, method).toEqual({
          code: -32603,
          message: apiErrorOf(raw).message,
        });
        expect(text).not.toContain("secret detail");
        expect(logged).toHaveBeenCalledWith(`request-${id}`, raw);
      }
    } finally {
      logged.mockRestore();
      await endpoint.close();
    }
  });
});

describe.skipIf(!hasDatabase())("the MCP endpoint", () => {
  let t: TestApp;
  const lines: string[] = [];
  let origin: string;
  const opened: McpTestClient[] = [];

  beforeAll(async () => {
    t = await testApp({ accessLog: (line) => lines.push(line) });
    origin = new URL(t.profile.publicUrl).origin;
  });
  afterAll(async () => {
    await Promise.all(opened.map((c) => c.close().catch(() => {})));
    await t?.close();
  });

  /** Allows the client as the Admin; one already allowed stays as it is. */
  const allow = (access?: "read" | "write") => async (clientId: string) => {
    await t.harness
      .run("allow-oauth-client", "admin", { client_id: clientId, ...(access ? { access } : {}) })
      .catch((error: { code?: string }) => {
        if (error.code !== "conflict") throw error;
      });
  };
  /** The tools a person could ever use, among those `keep` keeps: the permissions they hold anywhere. */
  const usableBy = async (
    person: "admin" | "reviewer" | "requester" | "approver",
    keep: (op: OperationDefinition) => boolean = () => true,
  ) => {
    const who = (await t.harness.run("whoami", person, {})) as {
      permissions: { organization: string[]; projects: Record<string, string[]> };
    };
    const held = new Set([
      ...who.permissions.organization,
      ...Object.values(who.permissions.projects).flat(),
    ]);
    // `usable` leaves out what only the person's own session calls (wave 5 OA-8, X-N6).
    return ops
      .filter((op) => keep(op) && usable(op, held, true))
      .map((op) => op.name)
      .sort();
  };
  const connect = async (options: Parameters<typeof connectMcp>[1]) => {
    const connected = await connectMcp(t, options);
    opened.push(connected);
    return connected;
  };

  it("publishes its protected resource and authorization server metadata", async () => {
    const resource = await (
      await t.app.request("/.well-known/oauth-protected-resource/mcp")
    ).json();
    expect(resource).toEqual({
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: ["read", "write"],
      bearer_methods_supported: ["header"],
      resource_name: "OfRecord",
    });
    const server = await (await t.app.request("/.well-known/oauth-authorization-server")).json();
    expect(server).toMatchObject({
      issuer: origin,
      code_challenge_methods_supported: ["S256"],
      // An MCP client is public; an installed App proves itself (ADR 0014, section 1).
      token_endpoint_auth_methods_supported: [
        "none",
        "client_secret_basic",
        "client_secret_post",
        "private_key_jwt",
      ],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("answers a request without a token 401, naming where to sign in", async () => {
    const answered = await t.app.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(answered.status).toBe(401);
    expect(answered.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="read write"`,
    );
    // Why it was refused is its access line's note (B-12).
    expect(JSON.parse(lines.at(-1) ?? "{}")).toMatchObject({
      status: 401,
      note: "mcp.refused: no_token",
    });
  });

  it("signs a person in, lists every operation as a tool, reads, and drafts a judgement", async () => {
    const c = await connect({ person: "reviewer", path: "/mcp/x/all", beforeConsent: allow() });
    const listed = await c.client.listTools();
    // Every operation the reviewer could use, and nothing they could not, which is never listed and then refused.
    expect(listed.tools.map((tool) => tool.name).sort()).toEqual(await usableBy("reviewer"));
    expect(listed.tools.map((tool) => tool.name)).not.toContain("invite-member");
    await expect(c.client.callTool({ name: "invite-member", arguments: {} })).rejects.toThrow(
      /Unknown tool: invite-member/,
    );
    const whoami = await c.client.callTool({ name: "whoami", arguments: {} });
    expect(whoami.isError).toBeFalsy();
    expect(whoami.structuredContent).toMatchObject({
      channel: "mcp:claude-code-test",
      actor: { id: t.harness.people.reviewer.id },
    });

    const submitted = await t.harness.submittedPurchase();
    const decided = await c.client.callTool({
      name: "decide",
      arguments: {
        project_id: t.harness.organization.projectId,
        case_id: submitted.id,
        requirement_id: "budget",
        outcome: "Approve",
      },
    });
    expect(decided.isError).toBeFalsy();
    const { draft } = Drafted.parse(decided.structuredContent);
    expect(draft).toMatchObject({ operation: "decide", why: ["judgement"] });
    expect(draft.url).toBe(`${origin}/drafts/${draft.id}`);
    expect(draft.confirmation).toContain("Approve");
    expect(decided.content).toEqual([
      {
        type: "text",
        text: `Drafted: ${draft.confirmation} Review and send it in OfRecord: ${draft.url}`,
      },
    ]);
    // Nothing was recorded: the Requirement still waits on its review.
    const after = (await t.harness.run("get-case", "reviewer", {
      project_id: t.harness.organization.projectId,
      case_id: submitted.id,
    })) as { evaluation: { requirements: { id: string; status: string }[] } };
    expect(after.evaluation.requirements.find((r) => r.id === "budget")?.status).toBe("open");
    // A retry answers the same Draft.
    const again = await c.client.callTool({
      name: "decide",
      arguments: {
        project_id: t.harness.organization.projectId,
        case_id: submitted.id,
        requirement_id: "budget",
        outcome: "Approve",
      },
    });
    expect(Drafted.parse(again.structuredContent).draft.id).toBe(draft.id);
  });

  it("serves a case's material as resources, its pages, meetings and transcripts among them, read as the person and each read recorded", async () => {
    const c = await connect({ person: "reviewer", beforeConsent: allow() });
    const submitted = await t.harness.submittedPurchase();
    const projectId = t.harness.organization.projectId;
    const templates = await c.client.listResourceTemplates();
    const names = templates.resourceTemplates.map((r) => r.name);
    // Every template's read is in the registry now that pages and meetings have landed.
    expect(names).toEqual([
      "case",
      "case-history",
      "document-text",
      "page",
      "meeting",
      "transcript",
    ]);
    const listed = await c.client.listResources();
    const uri = `ofrecord://projects/${projectId}/cases/${submitted.id}`;
    expect(listed.resources.map((r) => r.uri)).toContain(uri);
    const read = await c.client.readResource({ uri });
    const body = JSON.parse((read.contents[0] as { text: string }).text);
    expect(body.case.id).toBe(submitted.id);
    const history = await c.client.readResource({ uri: `${uri}/history` });
    expect(JSON.parse((history.contents[0] as { text: string }).text).items.length).toBeGreaterThan(
      0,
    );
    const recorded = await t.harness.auditDetails<{
      uri: string;
      operation: string;
      ids: string[];
    }>("client.read", submitted.id);
    expect(recorded.map((r) => [r.operation, r.uri])).toEqual([
      ["get-case", uri],
      ["get-case-history", `${uri}/history`],
    ]);
    // A page, a meeting and its transcript on the case, each read through its own template.
    const at = { project_id: projectId, case_id: submitted.id };
    const page = (await t.harness.run("create-page", "requester", {
      ...at,
      kind: "memo",
      title: "Vendor memo",
    })) as { id: string };
    const meeting = (await t.harness.run("create-meeting", "requester", {
      ...at,
      title: "Risk review",
      starts_at: "2026-10-15T14:00:00Z",
      attendees: [{ actor_id: t.harness.people.reviewer.id }],
    })) as { id: string };
    const meetingUri = `ofrecord://projects/${projectId}/meetings/${meeting.id}`;
    const text = async (address: string) =>
      JSON.parse(
        ((await c.client.readResource({ uri: address })).contents[0] as { text: string }).text,
      );
    expect((await text(`${uri}/pages/${page.id}`)).title).toBe("Vendor memo");
    expect((await text(meetingUri)).title).toBe("Risk review");
    expect((await text(`${meetingUri}/transcript`)).items).toEqual([]);
    const reads = await t.harness.auditDetails<{ operation: string; ids: string[] }>(
      "client.read",
      meeting.id,
    );
    expect(reads.map((r) => r.operation)).toEqual(["get-meeting", "list-transcript-segments"]);
    // A transcript past 200 lines answers the first 200 and the cursor the tool reads on with, so
    // it never reads as whole when it is not (schemas A-2).
    const long = (await t.harness.run("create-meeting", "requester", {
      ...at,
      title: "Long review",
      starts_at: "2026-10-16T14:00:00Z",
      attendees: [{ actor_id: t.harness.people.reviewer.id }],
    })) as { id: string };
    const second = (n: number) =>
      `00:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
    const cues = Array.from(
      { length: 201 },
      (_, i) => `${second(i)}.000 --> ${second(i)}.900\n<v Rowan Reviewer>Line ${i + 1}.</v>`,
    );
    await t.harness.run("upload-transcript", "requester", {
      project_id: projectId,
      meeting_id: long.id,
      format: "webvtt",
      body: `WEBVTT\n\n${cues.join("\n\n")}\n`,
    });
    const transcript = await text(
      `ofrecord://projects/${projectId}/meetings/${long.id}/transcript`,
    );
    expect(transcript.items).toHaveLength(200);
    expect(transcript.next_cursor).toEqual(expect.any(String));
    // A case the person cannot read is not found, never its contents.
    await expect(
      c.client.readResource({
        uri: `ofrecord://projects/${projectId}/cases/01a13f9e-0000-7000-8000-000000000000`,
      }),
    ).rejects.toThrow(/Resource not found/);
    await expect(c.client.readResource({ uri: "ofrecord://nothing/here" })).rejects.toThrow(
      /Resource not found/,
    );
  });

  it("opens a new Draft for the person where the client opens addresses, and answers what they did", async () => {
    const opened: string[] = [];
    const c = await connect({
      person: "reviewer",
      modern: true,
      beforeConsent: allow(),
      opensUrl: async (url) => {
        opened.push(url);
        // The person reviews and sends it in OfRecord before the client asks again.
        const id = url.split("/").pop() as string;
        const draft = (await t.harness.run("get-draft", "reviewer", { draft_id: id })) as {
          input: Record<string, unknown>;
          base_version: number | null;
        };
        await t.harness.run(
          "send-draft",
          "reviewer",
          { draft_id: id, input: draft.input, base_version: draft.base_version },
          { channel: "web" },
        );
      },
    });
    const submitted = await t.harness.submittedPurchase();
    const decided = await c.client.callTool({
      name: "decide",
      arguments: {
        project_id: t.harness.organization.projectId,
        case_id: submitted.id,
        requirement_id: "budget",
        outcome: "Approve",
      },
    });
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(new RegExp(`^${origin}/drafts/[0-9a-f-]{36}$`));
    expect(decided.content).toEqual([
      { type: "text", text: expect.stringMatching(/^Sent by the person: /) },
    ]);
    const after = (await t.harness.run("get-case", "reviewer", {
      project_id: t.harness.organization.projectId,
      case_id: submitted.id,
    })) as { evaluation: { requirements: { id: string; status: string }[] } };
    expect(after.evaluation.requirements.find((r) => r.id === "budget")?.status).not.toBe("open");
  });

  it("answers a client's retry after the person sent the Draft with what sending answered", async () => {
    const c = await connect({ person: "reviewer", path: "/mcp/x/all", beforeConsent: allow() });
    const submitted = await t.harness.submittedPurchase();
    const call = {
      name: "create-comment",
      arguments: { case_id: submitted.id, body: "The quote matches." },
    };
    const first = Drafted.parse((await c.client.callTool(call)).structuredContent);
    const shown = (await t.harness.run("get-draft", "reviewer", { draft_id: first.draft.id })) as {
      input: Record<string, unknown>;
      base_version: number | null;
    };
    await t.harness.run(
      "send-draft",
      "reviewer",
      { draft_id: first.draft.id, input: shown.input, base_version: shown.base_version },
      { channel: "web" },
    );
    const retried = await c.client.callTool(call);
    expect(retried.isError).toBeFalsy();
    expect(Drafted.parse(retried.structuredContent).draft).toMatchObject({
      id: first.draft.id,
      status: "sent",
    });
    expect(retried.content).toEqual([
      { type: "text", text: expect.stringMatching(/^Sent by the person: /) },
    ]);
  });

  it("hands the client no character hidden from the person, whichever answer carries it (P-0c)", async () => {
    const c = await connect({ person: "reviewer", beforeConsent: allow() });
    const projectId = t.harness.organization.projectId;
    const submitted = await t.harness.submittedPurchase({ vendor: "Hidden\u202eVendor" });
    const shown = (await t.harness.run("get-case", "reviewer", {
      project_id: projectId,
      case_id: submitted.id,
    })) as { case: { number: number }; title: string };
    expect(shown.title).toContain("\u202e");
    // The case's title, listed as a resource.
    const listed = (await c.client.listResources()).resources.find((r) =>
      r.uri.endsWith(submitted.id),
    );
    expect(listed?.title).toBe(`Case ${shown.case.number}, ${visibleText(shown.title)}`);
    // A document version's text, read as a resource.
    const { versionIds } = await t.harness.seedDocument({
      name: "Planted",
      typeSlug: "quote",
      projectId,
      text: "Pay\u200b the vendor\u{e0041}\u{e0042}.",
    });
    const read = await c.client.readResource({
      uri: `ofrecord://document-versions/${versionIds[0]}/text`,
    });
    expect((read.contents[0] as { text: string }).text).toBe("Pay the vendor.");
    // A held write's confirmation, shown beside the Draft's link, and the retry's answer after it.
    const messages: string[] = [];
    const drafts: string[] = [];
    const admin = await connect({
      person: "admin",
      path: "/mcp/x/all",
      modern: true,
      beforeConsent: allow(),
      opensUrl: async (url, message) => {
        drafts.push(url.split("/").pop() as string);
        messages.push(message);
      },
    });
    const decided = await admin.client.callTool({
      name: "create-project",
      arguments: { name: "Hidden\u202eProject", slug: "hidden-project" },
    });
    expect(messages).toHaveLength(1);
    const { confirmation } = (await t.harness.run("get-draft", "admin", {
      draft_id: drafts[0],
    })) as { confirmation: string };
    expect(confirmation).toContain("\u202e");
    expect(messages[0]).toBe(`Review and send this in OfRecord: ${visibleText(confirmation)}`);
    expect(JSON.stringify(decided)).not.toContain("\u202e");
  });

  it("answers a tool past a limit as its error, with the code and the wait in _meta", async () => {
    const admin = await connect({ person: "admin", path: "/mcp/x/all", beforeConsent: allow() });
    for (let i = 0; i < 120; i++)
      limitEngineReads({ actor: t.harness.people.admin, now: new Date() }, "check");
    const checked = await admin.client.callTool({
      name: "check-process",
      arguments: {
        project_id: t.harness.organization.projectId,
        object_id: "0190a000-0000-7000-8000-000000000001",
        definition: purchaseRequest,
      },
    });
    expect(checked.isError).toBe(true);
    expect(checked.content).toEqual([
      {
        type: "text",
        text: "Drafts are being checked faster than OfRecord runs them. Try again in a minute.",
      },
    ]);
    const error = checked._meta?.["ofrecord/error"] as Record<string, unknown>;
    expect(error).toMatchObject({ code: "too_many_requests", status: 429 });
    expect([59, 60]).toContain(error.retry_after);
  });

  it("answers a retry's Draft only for the tool that drafted it, and any other tool as a new call", async () => {
    const c = await connect({ person: "reviewer", modern: true, beforeConsent: allow() });
    const submitted = await t.harness.submittedPurchase();
    const { draft } = Drafted.parse(
      (
        await connect({ person: "reviewer", beforeConsent: allow() }).then((legacy) =>
          legacy.client.callTool({
            name: "decide",
            arguments: {
              project_id: t.harness.organization.projectId,
              case_id: submitted.id,
              requirement_id: "budget",
              outcome: "Approve",
            },
          }),
        )
      ).structuredContent,
    );
    const asked = await c.client.request({
      method: "tools/call",
      params: { name: "whoami", arguments: {}, requestState: draft.id },
    });
    expect(asked.structuredContent).toMatchObject({ actor: { id: t.harness.people.reviewer.id } });
  });

  it("runs a retry whose state is not a Draft id as a new call, and logs nothing as a failure", async () => {
    const c = await connect({ person: "reviewer", modern: true, beforeConsent: allow() });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const asked = await c.client.request({
        method: "tools/call",
        params: { name: "whoami", arguments: {}, requestState: "not-a-uuid" },
      });
      expect(asked.structuredContent).toMatchObject({
        actor: { id: t.harness.people.reviewer.id },
      });
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  it("lists every case waiting on the person, a page at a time, and refuses a cursor it did not give", async () => {
    const mine = async () => {
      const cases = new Set<string>();
      let cursor: string | null = null;
      let count = 0;
      do {
        const page = (await t.harness.run("list-assignments", "reviewer", {
          mine: true,
          limit: 25,
          ...(cursor ? { cursor } : {}),
        })) as { items: { case_id: string }[]; next_cursor: string | null };
        for (const a of page.items) cases.add(a.case_id);
        count += page.items.length;
        cursor = page.next_cursor;
      } while (cursor);
      return { cases, count };
    };
    while ((await mine()).count < 30) await t.harness.submittedPurchase();
    const { cases } = await mine();
    const c = await connect({ person: "reviewer", beforeConsent: allow() });
    // The client follows each page's cursor to the end.
    const listed = (await c.client.listResources()).resources.map((r) => r.uri.split("/").pop());
    expect(new Set(listed)).toEqual(cases);
    await expect(c.client.listResources({ cursor: "not-a-cursor" })).rejects.toMatchObject({
      code: -32602,
    });
  }, 120_000);

  it("answers an address with a malformed escape as not found", async () => {
    const c = await connect({ person: "reviewer", beforeConsent: allow() });
    await expect(
      c.client.readResource({ uri: "ofrecord://document-versions/%E0/text" }),
    ).rejects.toThrow(/Resource not found/);
  });

  it("leaves out of the list what a rule refuses the person's client whatever the input", async () => {
    const rule = (await t.harness.run("save-permission-rule", "approver", {
      layer: "person",
      effect: "deny",
      name: "No comments from clients",
      operations: ["create-comment"],
      channels: ["mcp"],
      examples: [{ operation: "create-comment", channel: "mcp", expect: "deny" }],
    })) as { rule_id: string };
    const c = await connect({ person: "approver", path: "/mcp/x/all", beforeConsent: allow() });
    const names = (await c.client.listTools()).tools.map((tool) => tool.name);
    expect(names).not.toContain("create-comment");
    expect(names).toContain("list-comments");
    await t.harness.run("remove-permission-rule", "approver", { rule_id: rule.rule_id });
  });

  it("refuses a client the organization has not allowed, before any code", async () => {
    await expect(connect({ person: "requester", clientName: "Unlisted client" })).rejects.toThrow(
      /consent page answered 403/,
    );
  });

  /** Whether `/mcp` serves an operation: a default toolset's, or `whoami`. */
  const byDefault = (op: OperationDefinition) =>
    DEFAULT_TOOLSETS.includes(op.group) || op.name === "whoami";

  it("serves the default toolsets and whoami at /mcp, every toolset at /mcp/x/all, and each one's reads after /readonly", async () => {
    const c = await connect({ person: "admin", beforeConsent: allow() });
    const names = async () => (await c.client.listTools()).tools.map((tool) => tool.name).sort();
    expect(await names()).toEqual(await usableBy("admin", byDefault));
    await c.at("/mcp/x/all");
    expect(await names()).toEqual(await usableBy("admin"));
    await c.at("/mcp/x/all/readonly");
    expect(await names()).toEqual(await usableBy("admin", (op) => op.kind === "read"));
  });

  it("serves reads only at /mcp/readonly, and refuses a write there as an unknown tool", async () => {
    const c = await connect({ person: "admin", path: "/mcp/readonly", beforeConsent: allow() });
    const names = (await c.client.listTools()).tools.map((tool) => tool.name);
    expect(names.sort()).toEqual(
      await usableBy("admin", (op) => byDefault(op) && op.kind === "read"),
    );
    await expect(c.client.callTool({ name: "decide", arguments: {} })).rejects.toThrow(
      /Unknown tool: decide/,
    );
  });

  it("serves one registry group, and whoami, at /mcp/x/<toolset>", async () => {
    const c = await connect({
      person: "admin",
      path: "/mcp/x/collaboration",
      beforeConsent: allow(),
    });
    const names = (await c.client.listTools()).tools.map((tool) => tool.name);
    expect(names.sort()).toEqual(
      await usableBy("admin", (op) => op.group === "collaboration" || op.name === "whoami"),
    );
  });

  it("asks for more scope when a read token writes, and runs the write once the person allows it", async () => {
    // Connected at the read-only address first, the client holds the read scope alone.
    const c = await connect({ person: "admin", path: "/mcp/readonly", beforeConsent: allow() });
    await c.at("/mcp/x/all");
    const write = { name: "create-project", arguments: { name: "Step up", slug: "step-up" } };
    // The write is listed, since the client may write; calling it asks for the write scope.
    expect((await c.client.listTools()).tools.map((tool) => tool.name)).toContain("create-project");
    await expect(c.client.callTool(write)).rejects.toThrow();
    const asked = c.lastAuthorization();
    expect(asked?.searchParams.get("scope")).toBe("read write");
    await c.reauthorize();
    const answered = await c.client.callTool(write);
    // A project's name is text the client's model may have written, so it is drafted.
    expect(Drafted.parse(answered.structuredContent).draft).toMatchObject({
      operation: "create-project",
      why: ["text"],
    });
  });

  it("lets a client the organization allowed only to read see reads, wherever it calls", async () => {
    const c = await connect({
      person: "approver",
      clientName: "Reader",
      beforeConsent: allow("read"),
    });
    const names = (await c.client.listTools()).tools.map((tool) => tool.name);
    expect(names.every((name) => ops.find((op) => op.name === name)?.kind === "read")).toBe(true);
    await expect(
      c.client.callTool({ name: "create-project", arguments: { name: "X", slug: "x" } }),
    ).rejects.toThrow(/Unknown tool/);
  });

  it("acts on a tier 1 write, which changes nothing on the record, on the client's channel", async () => {
    const c = await connect({ person: "admin", beforeConsent: allow() });
    const answered = await c.client.callTool({ name: "mark-all-inbox-read", arguments: {} });
    expect(answered.isError).toBeFalsy();
    expect(answered._meta?.["ofrecord/channel"]).toBe("mcp:claude-code-test");
    expect(answered.structuredContent).not.toHaveProperty("draft");
  });

  it("honours an idempotency key a client carries in the call's _meta (DT-16)", async () => {
    const c = await connect({ person: "reviewer", beforeConsent: allow() });
    const first = await t.harness.submittedPurchase();
    const second = await t.harness.submittedPurchase();
    const follow = (caseId: string) =>
      c.client.callTool({
        name: "follow-case",
        arguments: { project_id: t.harness.organization.projectId, case_id: caseId },
        _meta: { "ofrecord/idempotency_key": `follow-${first.id}` },
      });
    expect((await follow(first.id)).isError).toBeFalsy();
    const reused = await follow(second.id);
    expect(reused.isError).toBe(true);
    expect(reused.content).toEqual([
      { type: "text", text: "This idempotency key was already used with a different request." },
    ]);
  });

  it("never lists what only OfRecord's own pages call, and answers it as an unknown tool", async () => {
    const c = await connect({ person: "reviewer", path: "/mcp/x/all", beforeConsent: allow() });
    const names = (await c.client.listTools()).tools.map((tool) => tool.name);
    const ownPages = ops.filter((op) => op.ownPagesOnly).map((op) => op.name);
    // The operations whose reach to a client would be a defect; the registry may add more.
    expect(ownPages).toEqual(
      expect.arrayContaining([
        "audit-draft",
        "send-draft",
        "update-draft",
        "record-consent",
        "start-capture",
        "pause-capture",
        "resume-capture",
        "stop-capture",
        "redact-transcript-segment",
      ]),
    );
    for (const name of ownPages) expect(names).not.toContain(name);
    const submitted = await t.harness.submittedPurchase();
    await expect(
      c.client.callTool({
        name: "record-case-open",
        arguments: { project_id: t.harness.organization.projectId, case_id: submitted.id },
      }),
    ).rejects.toThrow(/Unknown tool: record-case-open/);
  });

  it("ends every token of a client at once when an administrator revokes it", async () => {
    const c = await connect({
      person: "admin",
      clientName: "Revoked soon",
      beforeConsent: allow(),
    });
    expect((await c.client.callTool({ name: "whoami", arguments: {} })).isError).toBeFalsy();
    const listed = (await t.harness.run("list-oauth-clients", "admin", {})) as {
      items: { id: string; name: string; revoked_at: string | null }[];
    };
    const entry = listed.items.find((i) => i.name === "Revoked soon");
    await t.harness.run("revoke-oauth-client", "admin", { oauth_client_id: entry?.id });
    await expect(c.client.callTool({ name: "whoami", arguments: {} })).rejects.toThrow();
  });

  it("binds a token to its organization: another organization's member reads only their own", async () => {
    const { createHarness } = await import("@ofrecord/service/testing");
    const other = await createHarness({ publicUrl: t.profile.publicUrl });
    try {
      const signedIn = await t.service.signIn({
        organizationSlug: other.slug,
        claims: { issuer: "https://idp.test", subject: "admin" },
      });
      const session = await t.service.sessions.create({ signedIn, channel: "web" });
      const c = await connect({
        person: "admin",
        clientName: "Other organization",
        cookie: `ofrecord_session=${session.token}`,
        beforeConsent: async (clientId) => {
          await other.run("allow-oauth-client", "admin", { client_id: clientId });
        },
      });
      const whoami = await c.client.callTool({ name: "whoami", arguments: {} });
      expect(whoami.structuredContent).toMatchObject({ organization: { slug: other.slug } });
      const ours = await t.harness.submittedPurchase();
      const read = await c.client.callTool({
        name: "get-case",
        arguments: { project_id: t.harness.organization.projectId, case_id: ours.id },
      });
      expect(read.isError).toBe(true);
    } finally {
      await other.close();
    }
  });

  it("offers a person in two organizations a link to each other one on the consent page, the last one used marked", async () => {
    const { createHarness } = await import("@ofrecord/service/testing");
    const other = await createHarness({ publicUrl: t.profile.publicUrl });
    try {
      const registered = await t.app.request("/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Chooser test", redirect_uris: [LOOPBACK_REDIRECT] }),
      });
      const { client_id } = (await registered.json()) as { client_id: string };
      await allow()(client_id);
      const fields: [string, string][] = [
        ["response_type", "code"],
        ["client_id", client_id],
        ["redirect_uri", LOOPBACK_REDIRECT],
        ["code_challenge", "c".repeat(43)],
        ["code_challenge_method", "S256"],
        ["state", "s"],
      ];
      const cookie = await t.cookieFor("admin");
      const ours = (await t.harness.run("whoami", "admin", {})) as {
        organization: { slug: string; name: string };
      };
      const page = (headers: Record<string, string>) =>
        t.app.request(`/oauth/authorize?${new URLSearchParams(fields)}`, { headers });
      const first = await (await page({ cookie })).text();
      expect(first).toContain(`will act as you in ${ours.organization.name}.`);
      // Each other organization is a link to this request there, outside the form.
      const theirs = (await other.run("whoami", "admin", {})) as { organization: { name: string } };
      const link = new RegExp(`<a href="([^"]+)"[^>]*>${theirs.organization.name}</a>`);
      const href = unescapeHtml(link.exec(first)?.[1] ?? "");
      expect(new URL(href, "http://x").searchParams.get("organization")).toBe(other.slug);
      // Following it signs the person in to the other organization first, then comes back here.
      const switched = await t.app.request(href, { headers: { cookie } });
      expect(switched.status).toBe(302);
      const to = new URL(switched.headers.get("location") as string, "http://x");
      expect(to.pathname).toBe("/auth/sign-in");
      expect(to.searchParams.get("organization")).toBe(other.slug);
      expect(to.searchParams.get("return_to")).toContain(`organization=${other.slug}`);
      // Connecting here remembers the organization, which the chooser marks next time.
      const connected = await t.postForm(
        "/oauth/authorize",
        [...fields, ["organization", ours.organization.slug], ["decision", "allow"]],
        { cookie },
      );
      expect(connected.status).toBe(302);
      expect(connected.headers.get("set-cookie")).toContain(
        `ofrecord_oauth_organization=${ours.organization.slug}`,
      );
      expect(first).not.toContain("Last used");
      const again = await (
        await page({ cookie: `${cookie}; ofrecord_oauth_organization=${other.slug}` })
      ).text();
      expect(again).toContain("Last used");
    } finally {
      await other.close();
    }
  });

  it("negotiates the 2026-07-28 protocol with a client that asks, and the 2025 handshake with one that does not", async () => {
    const modern = await connect({
      person: "admin",
      path: "/mcp/x/all",
      modern: true,
      beforeConsent: allow(),
    });
    expect(modern.client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    expect((await modern.client.listTools()).tools.length).toBe(
      ops.filter((op) => !op.ownPagesOnly).length,
    );
    const legacy = await connect({ person: "admin", beforeConsent: allow() });
    expect(legacy.client.getNegotiatedProtocolVersion()).toBe("2025-11-25");
  });

  it("refuses a page of another site, a token for another resource, and a token that is not one", async () => {
    const post = (headers: Record<string, string>) =>
      t.app.request("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    expect((await post({ origin: "https://evil.example", authorization: "Bearer x" })).status).toBe(
      403,
    );
    const bad = await post({ authorization: "Bearer not-a-token" });
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  /**
   * A token got as Gemini CLI gets one: it registers with a `localhost` redirect on its own port,
   * names the resource it calls on both requests, asks the scopes the server lists, and checks `iss`.
   */
  async function geminiToken(path: string, scope = "read write") {
    const redirect = "http://localhost:51234/oauth/callback";
    const registered = (await (
      await appFetch(t)(`${origin}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Gemini CLI MCP Client",
          redirect_uris: [redirect],
          token_endpoint_auth_method: "none",
        }),
      })
    ).json()) as { client_id: string };
    await allow()(registered.client_id);
    const verifier = "g".repeat(64);
    const { createHash } = await import("node:crypto");
    const authorize = new URL(`${origin}/oauth/authorize`);
    for (const [k, v] of Object.entries({
      response_type: "code",
      client_id: registered.client_id,
      redirect_uri: redirect,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state: "s",
      scope,
      resource: `${origin}${path}`,
    }))
      authorize.searchParams.set(k, v);
    const back = await consent(t, authorize, await t.cookieFor("admin"));
    expect(back.get("iss")).toBe(origin);
    expect(back.get("state")).toBe("s");
    const tokens = (await (
      await t.app.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: back.get("code") as string,
          code_verifier: verifier,
          redirect_uri: redirect,
          client_id: registered.client_id,
          resource: `${origin}${path}`,
        }).toString(),
      })
    ).json()) as { access_token: string; scope: string; expires_in: number };
    expect(tokens).toMatchObject({ scope, expires_in: 3600 });
    return tokens.access_token;
  }

  /** A JSON-RPC answer, sent as JSON or as one server-sent event, as the transport chose. */
  const answerOf = async <T>(response: Response): Promise<T> => {
    const text = await response.text();
    const data =
      text.startsWith("event:") || text.startsWith("data:")
        ? (text.split("\n").find((line) => line.startsWith("data:")) ?? "").slice(5)
        : text;
    return JSON.parse(data) as T;
  };

  const rpc = (path: string, token: string, body: unknown, headers: Record<string, string> = {}) =>
    t.app.request(path, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(body),
    });

  it("answers Gemini CLI's HEAD probe 401 with the document for the exact address it called", async () => {
    const probed = await t.app.request("/mcp/readonly", { method: "HEAD" });
    expect(probed.status).toBe(401);
    expect(probed.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/readonly", scope="read"`,
    );
    const document = (await (
      await t.app.request("/.well-known/oauth-protected-resource/mcp/readonly")
    ).json()) as { resource: string };
    expect(document.resource).toBe(`${origin}/mcp/readonly`);
  });

  it("asks a read token for the write scope at the address it called, a toolset's included", async () => {
    const token = await geminiToken("/mcp/x/cases", "read");
    const refused = await rpc(
      "/mcp/x/cases",
      token,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "close-case", arguments: {} },
      },
      { "mcp-protocol-version": "2025-11-25" },
    );
    expect(refused.status).toBe(403);
    expect(refused.headers.get("www-authenticate")).toContain(
      `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/x/cases"`,
    );
  });

  it("serves Gemini CLI's handshake: a token for the address it names, one page of tools", async () => {
    const token = await geminiToken("/mcp/readonly");
    const init = await rpc("/mcp/readonly", token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: { roots: { listChanged: true } },
        clientInfo: { name: "gemini-cli-mcp-client", version: "0.1" },
      },
    });
    expect(init.status).toBe(200);
    const listed = await answerOf<{ result: { tools: { name: string }[]; nextCursor?: string } }>(
      await rpc(
        "/mcp/readonly",
        token,
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        {
          "mcp-protocol-version": "2025-11-25",
        },
      ),
    );
    // Gemini CLI reads one page of tools and never follows a cursor.
    expect(listed.result.nextCursor).toBeUndefined();
    expect(listed.result.tools.map((tool) => tool.name).sort()).toEqual(
      await usableBy("admin", (op) => byDefault(op) && op.kind === "read"),
    );
  });

  it("serves Codex's handshake: the 2025-06-18 protocol, no session id, and 405 to a stream", async () => {
    const token = await geminiToken("/mcp");
    const init = await rpc("/mcp", token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: { elicitation: {} },
        clientInfo: { name: "codex-mcp-client", version: "0.1" },
      },
    });
    const body = await answerOf<{
      result: { protocolVersion: string; serverInfo: { name: string }; instructions: string };
    }>(init);
    expect(body.result.protocolVersion).toBe("2025-06-18");
    expect(body.result.serverInfo.name).toBe("ofrecord");
    expect(body.result.instructions).toContain("Draft");
    expect(init.headers.get("mcp-session-id")).toBeNull();
    const stream = await t.app.request("/mcp", {
      headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
    });
    expect(stream.status).toBe(405);
    // An unknown protocol version is answered with one the server speaks, as the specification asks.
    const old = await rpc("/mcp", token, {
      jsonrpc: "2.0",
      id: 3,
      method: "initialize",
      params: {
        protocolVersion: "1999-01-01",
        capabilities: {},
        clientInfo: { name: "x", version: "1" },
      },
    });
    const answered = (await answerOf<{ result?: { protocolVersion: string } }>(old)).result;
    expect(answered?.protocolVersion).toMatch(/^20\d\d-\d\d-\d\d$/);
  });

  it("registers a client as RFC 7591 asks, to the same id for the same app, and refuses a redirect that is not https or loopback", async () => {
    const register = (body: unknown) =>
      appFetch(t)(`${origin}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    type Registered = { client_id: string; token_endpoint_auth_method: string };
    const first = (await (
      await register({ client_name: "App", redirect_uris: [LOOPBACK_REDIRECT] })
    ).json()) as Registered;
    const second = (await (
      await register({ client_name: "App", redirect_uris: ["http://127.0.0.1:9999/callback"] })
    ).json()) as Registered;
    expect(first.client_id).toBe(second.client_id);
    expect(first.token_endpoint_auth_method).toBe("none");
    const refused = await register({
      client_name: "App",
      redirect_uris: ["http://example.com/cb"],
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe("invalid_redirect_uri");
  });
});
