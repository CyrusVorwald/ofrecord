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
import { openPalette } from "./support/page.ts";

/**
 * An outside MCP client through the real sign-in (docs/api-surface.md, MCP; ADR 0013): the official
 * SDK's client, set up as Claude Code sets one up, registers with OfRecord; an administrator allows
 * it; the approver signs in through Keycloak and connects it on OfRecord's consent page in the
 * browser; the client lists the registry's tools, reads a case, and asks to approve it, which
 * answers with a Draft and its link, recording nothing. The approver finds the Draft in My work and
 * the palette, decides from its page, and the client's retry learns it was sent; then the approver
 * disconnects the client from their connected clients.
 */
const REDIRECT = "http://127.0.0.1:43123/callback";

test("an approver connects an MCP client, reads a case, and gets a Draft for an approval", async ({
  atApproval,
  person,
  origin,
}) => {
  test.setTimeout(120_000);
  // Each project's run registers its own client, so one run's Disconnect never ends another's.
  const NAME = `Claude Code (e2e ${test.info().project.name})`;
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
        client_name: NAME,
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
  await expect(page.getByRole("heading", { name: `Connect ${NAME} to OfRecord` })).toBeVisible();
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

    // With My work open, a Draft the client makes arrives without a reload (parity P-A1), as
    // Claude's pending approval appears at once.
    await page.goto("/work");
    await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
    const drafted = await client.callTool({
      name: "decide",
      arguments: {
        project_id: atApproval.projectId,
        case_id: atApproval.caseId,
        requirement_id: "approval",
        outcome: "Approve",
      },
    });
    const { draft } = drafted.structuredContent as {
      draft: { id: string; url: string; why: string[] };
    };
    expect(draft.why).toEqual(["judgement"]);
    expect(draft.url).toBe(`${new URL(origin).origin}/drafts/${draft.id}`);
    const after = await api(atApproval.approver.ctx).get<CaseDetail>(atApproval.casePath);
    expect(after.evaluation.requirements.find((r) => r.id === "approval")?.status).toBe("open");

    // The Draft arrives in My work and the palette's Needs attention, labelled in words, naming
    // the case it acts on. Runs beside this one draft for the same approver, so this run's row is
    // found by its address.
    const row = page.getByRole("list", { name: "Drafts" }).locator(`a[href$="draft=${draft.id}"]`);
    await expect(row).toBeVisible({ timeout: 5_000 });
    await expect(row).toContainText(`Drafted in ${NAME}`);
    await expect(row).toContainText(`Case ${atApproval.caseNumber}`);
    await openPalette(page);
    await expect(page.getByRole("group", { name: "Needs attention" })).toContainText("Approve");
    await page.keyboard.press("Escape");
    await page.screenshot({ path: test.info().outputPath("work-drafts.png") });

    // A decision opens in the case's own decision panel, prefilled, the conditions above it, and
    // the drafted Outcome sends the Draft as the approver.
    await row.click();
    await expect(page).toHaveURL(
      new RegExp(`/cases/${atApproval.caseId}\\?requirement=approval&draft=${draft.id}$`),
    );
    await expect(page.getByText(`Drafted in ${NAME}`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Discard draft" })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("draft.png"), fullPage: true });
    // Discard is sent at once, and its Undo restores the Draft on the server, back in the panel
    // (final review C8).
    const discarded = page.waitForResponse((r) => r.url().endsWith(`/drafts/${draft.id}/discard`));
    await page.getByRole("button", { name: "Discard draft" }).click();
    expect((await discarded).status()).toBe(200);
    const restored = page.waitForResponse((r) => r.url().endsWith(`/drafts/${draft.id}/restore`));
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    expect((await restored).status()).toBe(200);
    await expect(page.getByRole("button", { name: "Discard draft" })).toBeVisible();
    // Its own page sends a decision to the panel too.
    await page.goto(`/drafts/${draft.id}`);
    await expect(page).toHaveURL(
      new RegExp(`/cases/${atApproval.caseId}\\?requirement=approval&draft=`),
    );
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    await expect(approve).toHaveAccessibleDescription(/\S/);
    // My work open in another tab hears the send from the Draft's own event, written with the send.
    const other = await page.context().newPage();
    await other.goto("/work");
    const otherRow = other
      .getByRole("list", { name: "Drafts" })
      .locator(`a[href$="draft=${draft.id}"]`);
    await expect(otherRow).toBeVisible();
    const sent = page.waitForResponse((r) => r.url().endsWith(`/drafts/${draft.id}/send`));
    await approve.click();
    expect((await sent).status()).toBe(200);
    await expect(otherRow).toHaveCount(0, { timeout: 10_000 });
    await other.close();
    await expect(page).not.toHaveURL(/draft=/);
    await expect
      .poll(async () => {
        const now = await api(atApproval.approver.ctx).get<CaseDetail>(atApproval.casePath);
        return now.evaluation.requirements.find((r) => r.id === "approval")?.status;
      })
      .not.toBe("open");

    // The client's retry is told the person sent it, and the act is not run again.
    const retried = await client.callTool({
      name: "decide",
      arguments: {
        project_id: atApproval.projectId,
        case_id: atApproval.caseId,
        requirement_id: "approval",
        outcome: "Approve",
      },
    });
    expect(retried.content).toEqual([
      { type: "text", text: expect.stringMatching(/^Sent by the person: /) },
    ]);

    // The approver's connected clients list the client, and Disconnect ends its tokens at once.
    await page.goto("/settings/connections");
    const apps = page.getByRole("list", { name: "Connected clients" });
    await expect(apps).toContainText(NAME);
    await page.screenshot({ path: test.info().outputPath("connected-clients.png") });
    await apps.getByRole("button", { name: `Actions for ${NAME}` }).click();
    await page.getByRole("menuitem", { name: "Disconnect" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Disconnect", exact: true })
      .click();
    await expect(page.getByText(NAME, { exact: true })).toHaveCount(0);
    await expect(client.callTool({ name: "whoami", arguments: {} })).rejects.toThrow();
  } finally {
    await client.close();
  }
});
