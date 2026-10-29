import { DEFAULT_TOOLSETS, type ResolvedToken, type Service } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { z } from "zod";
import { challenge, endpoints } from "../oauth.ts";
import { createMcpEndpoint, type McpView, needsWriteScope } from "./server.ts";

/**
 * The MCP endpoint's addresses (docs/api-surface.md, MCP), as GitHub's remote server lays them out:
 * `/mcp` the default toolsets (`DEFAULT_TOOLSETS`); `/mcp/x/all` every toolset; `/mcp/x/<toolset>`
 * one registry group; and `/readonly` after any of them, its reads. The client chooses; the server
 * enforces, and a `read` token, or a client the Organization allowed only to read, is read-only
 * wherever it calls. So an Organization can write a client's policy by address, such as Claude
 * Code's `allowedMcpServers` naming `/mcp/readonly`, and OfRecord holds the same line.
 */
const MCP_ROUTES = ["/mcp", "/mcp/readonly", "/mcp/x/:toolset", "/mcp/x/:toolset/readonly"];

/** The toolset name that serves every group, as GitHub's `/x/all`; no registry group takes it. */
export const ALL_TOOLSETS = "all";

export interface McpDeps {
  service: Service;
  publicUrl: string;
  release: string;
  /** The profile serves MCP; off, every address is not found. */
  enabled: boolean;
  /** The profile lets an MCP client draft a judgement (`mcp_tier4_enabled`). */
  judgements: boolean;
}

const bearer = (c: Context): string | null => {
  const header = c.req.header("authorization") ?? "";
  const match = /^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/i.exec(header);
  return match?.[1] ?? null;
};

/** The view an address and a token give: a client allowed only to read, or a `read` token from one, sees reads. */
function viewOf(path: string, toolset: string | undefined, token: ResolvedToken): McpView {
  return {
    groups: toolset === undefined ? DEFAULT_TOOLSETS : toolset === ALL_TOOLSETS ? "all" : [toolset],
    readOnly: path.endsWith("/readonly") || token.client.access === "read",
  };
}

/** A JSON-RPC `tools/call`, as far as the step-up check reads it; the SDK checks the rest. */
const ToolCall = z.object({
  method: z.literal("tools/call"),
  params: z.object({ name: z.string() }),
});

/** The tool a JSON-RPC body calls, when it is one `tools/call`. */
async function calledTool(request: Request): Promise<string | null> {
  if (request.method !== "POST") return null;
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  return ToolCall.safeParse(body).data?.params.name ?? null;
}

export function bindMcp(app: Hono<Env>, deps: McpDeps) {
  const endpoint = createMcpEndpoint({
    service: deps.service,
    release: deps.release,
    judgements: deps.judgements,
  });
  const { resource, issuer } = endpoints(deps.publicUrl);

  // A read-only address asks only the read scope, so a client connected there holds no more.
  const unauthorized = (c: Context, error?: "invalid_token") => {
    c.set("accessNote", `mcp.refused: ${error ?? "no_token"}`);
    const scopes = c.req.path.endsWith("/readonly") ? ["read"] : undefined;
    c.header("WWW-Authenticate", challenge(deps.publicUrl, error, scopes, c.req.path));
    return c.json(
      { error: error ?? "unauthorized", error_description: "Connect this client to OfRecord." },
      401,
    );
  };

  /** The connection a request's token names, or the answer that refuses it. */
  async function authenticated(c: Context): Promise<ResolvedToken | Response> {
    // The specification asks a server to refuse a browser page of another site (DNS rebinding).
    const origin = c.req.header("origin");
    if (origin && origin !== issuer) {
      c.set("accessNote", "mcp.refused: forbidden_origin");
      return c.json({ error: "forbidden_origin" }, 403);
    }
    const token = bearer(c);
    if (!token) return unauthorized(c);
    const resolved = await deps.service.oauth.resolve(token);
    // A token is for this endpoint alone (RFC 8707), and works nowhere else.
    if (!resolved || resolved.resource !== resource) return unauthorized(c, "invalid_token");
    return resolved;
  }

  /**
   * Step-up (Claude Code re-consents on it): a write from a `read` token of a client allowed to
   * write answers 403 `insufficient_scope` before it runs, so the person can allow changes.
   */
  async function needsWrite(request: Request, token: ResolvedToken, view: McpView) {
    if (token.scope !== "read" || view.readOnly) return false;
    const called = await calledTool(request);
    const op = called ? endpoint.opOf.get(called) : undefined;
    return op !== undefined && needsWriteScope(op, token, view);
  }

  for (const route of MCP_ROUTES) {
    app.all(route, async (c) => {
      if (!deps.enabled) return c.json({ error: "not_found" }, 404);
      const resolved = await authenticated(c);
      if (resolved instanceof Response) return resolved;
      const view = viewOf(c.req.path, c.req.param("toolset"), resolved);
      if (await needsWrite(c.req.raw, resolved, view)) {
        c.set("accessNote", "mcp.refused: insufficient_scope");
        c.header(
          "WWW-Authenticate",
          challenge(deps.publicUrl, "insufficient_scope", undefined, c.req.path),
        );
        return c.json(
          { error: "insufficient_scope", error_description: "This needs the write scope." },
          403,
        );
      }
      // A `read` token still lists the writes its client may make, so a client can ask for more.
      return endpoint.fetch(c.req.raw, {
        token: resolved,
        view,
        requestId: c.get("requestId") ?? "",
      });
    });
  }
  return { close: () => endpoint.close() };
}
