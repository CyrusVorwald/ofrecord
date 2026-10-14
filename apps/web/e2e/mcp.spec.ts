import {
  Client,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import type { CaseDetail } from "@ofrecord/schemas";
import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, test } from "./support/fixtures.ts";

/**
 * An outside MCP client through the real sign-in (docs/api-surface.md, MCP; ADR 0013): the official
 * SDK's client, set up as Claude Code sets one up, registers with OfRecord; an administrator allows
 * it; the approver signs in through Keycloak and connects it on OfRecord's consent page in the
 * browser; the client lists the registry's tools, reads a case, and asks to approve it, which
 * answers with a Draft and its link, recording nothing.
 */
const REDIRECT = "http://127.0.0.1:43123/callback";

test("an approver connects an MCP client, reads a case, and gets a Draft for an approval", async ({
  atApproval,
  person,
  origin,
}) => {
  test.setTimeout(120_000);
  const { page } = atApproval.approver as typeof atApproval.approver & { page: Page };
  const admin = (await person("admin")).ctx;

  let info: { client_id: string } | undefined;
  let tokens: unknown;
  let verifier = "";
  let authorization: URL | undefined;
  const provider: OAuthClientProvider = {
    get redirectUrl() {
      return REDIRECT;
    },
    get clientMetadata() {
      return {
        client_name: "Claude Code (e2e)",
        redirect_uris: [REDIRECT],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      };
    },
    clientInformation: () => info,
    saveClientInformation: (saved) => {
      info = saved as { client_id: string };
    },
    tokens: () => tokens as never,
    saveTokens: (saved) => {
      tokens = saved;
    },
    redirectToAuthorization: (url) => {
      authorization = url;
    },
    saveCodeVerifier: (v) => {
      verifier = v;
    },
    codeVerifier: () => verifier,
  };
  const url = new URL(`${origin}/mcp`);
  const first = new StreamableHTTPClientTransport(url, { authProvider: provider });
  await expect(new Client({ name: "claude-code", version: "e2e" }).connect(first)).rejects.toThrow(
    UnauthorizedError,
  );
  expect(authorization, "the client was sent to sign in").toBeTruthy();

  // The administrator allows the client the approver's attempt named; a run beside this one may have.
  const allowed = await admin.post("/api/v1/oauth-clients", {
    data: { client_id: info?.client_id },
  });
  expect([201, 409]).toContain(allowed.status());

  // The consent page, in the approver's own signed-in browser.
  // The browser is sent back to the client's own loopback address; nothing listens there in the
  // test, so the request is read as it leaves (a route does not see a redirect's next request).
  await page.goto(String(authorization));
  await expect(
    page.getByRole("heading", { name: "Connect Claude Code (e2e) to OfRecord" }),
  ).toBeVisible();
  await expect(
    page.getByText("This client named itself. OfRecord has not checked the name."),
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("consent.png"), fullPage: true });
  const [back] = await Promise.all([
    page.waitForRequest(/^http:\/\/127\.0\.0\.1:43123\/callback/),
    page.getByRole("button", { name: "Connect" }).click(),
  ]);
  const callback = new URL(back.url());
  expect(callback.searchParams.get("iss")).toBe(new URL(origin).origin);
  await first.finishAuth(callback.searchParams);

  const client = new Client(
    { name: "claude-code", version: "e2e" },
    { versionNegotiation: { mode: "auto" } },
  );
  await client.connect(new StreamableHTTPClientTransport(url, { authProvider: provider }));
  try {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["get-case", "decide"]));
    expect(tools.find((tool) => tool.name === "get-case")?.annotations?.readOnlyHint).toBe(true);
    // Every hint is stated, and only tools the approver could use are listed.
    for (const tool of tools)
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"])
        expect(typeof tool.annotations?.[hint as "readOnlyHint"], `${tool.name} ${hint}`).toBe(
          "boolean",
        );
    expect(tools.map((tool) => tool.name)).not.toContain("invite-member");
    expect(tools.find((tool) => tool.name === "decide")?.annotations?.destructiveHint).toBe(false);

    const read = await client.callTool({
      name: "get-case",
      arguments: { project_id: atApproval.projectId, case_id: atApproval.caseId },
    });
    expect(read.isError).toBeFalsy();

    const drafted = await client.callTool({
      name: "decide",
      arguments: {
        project_id: atApproval.projectId,
        case_id: atApproval.caseId,
        requirement_id: "approval",
        outcome: "Approve",
      },
    });
    const { draft } = drafted.structuredContent as { draft: { url: string; why: string[] } };
    expect(draft.why).toEqual(["judgement"]);
    expect(draft.url).toMatch(
      new RegExp(`^${new URL(origin).origin}/projects/[^/]+/cases/${atApproval.caseId}$`),
    );
    const after = await api(atApproval.approver.ctx).get<CaseDetail>(atApproval.casePath);
    expect(after.evaluation.requirements.find((r) => r.id === "approval")?.status).toBe("open");
  } finally {
    await client.close();
  }
});
