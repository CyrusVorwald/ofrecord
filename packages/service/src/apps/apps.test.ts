import { createHmac, createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { isReservedAddress } from "@ofrecord/ports";
import type { AppManifest, ProcessDefinition } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CallerContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import {
  asOwner,
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type StartedCase,
  untilWaiting,
} from "../testing/harness.ts";
import { RETRY_MINUTES } from "../webhooks/deliveries.ts";
import { addressRefusal } from "../webhooks/destination.ts";
import { checkRequirements, resolveScopes } from "./manifest.ts";

/**
 * Apps, their Installations, and webhooks (ADR 0014, sections 1 to 3): who an App is and what it may
 * do, its own credential, signed thin webhooks with their log, and the systems that wait on a Case.
 */

const manifest = (patch: Partial<AppManifest> = {}): AppManifest => ({
  slug: "expense-sync",
  name: "Expense sync",
  api_version: "2026-10-21",
  scopes: [
    { operation: "list-cases", purpose: "Find the purchases it filed." },
    { operation: "get-case", purpose: "Read a purchase's standing." },
    { operation: "start-case", purpose: "File each expense as a purchase request." },
    { operation: "decide", purpose: "Submit the purchase it filed." },
    { operation: "create-webhook", purpose: "Hear when a purchase is decided." },
  ],
  // The tests' own receiver, the one host its webhooks and callbacks may reach (static review B2).
  hosts: [{ host: "127.0.0.1", purpose: "The receiver it hears on." }],
  ...patch,
});

const thrown = (fn: () => unknown): string | null => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};

describe("what an App may hold, read from its manifest", () => {
  it("refuses what no App holds, what only a person does, and what the deployment lacks", () => {
    const asking = (operation: string) =>
      thrown(() => resolveScopes(manifest({ scopes: [{ operation, purpose: "x" }] })));
    expect(asking("grant-role")).toBe(
      "Expense sync asks for grant-role, but no app changes access, settings, or installations.",
    );
    expect(asking("install-app")).toBe(
      "Expense sync asks for install-app, but no app changes access, settings, or installations.",
    );
    expect(asking("close-case")).toBe("Expense sync asks for close-case, but only a person can.");
    expect(asking("waive-requirement")).toBe(
      "Expense sync asks for waive-requirement, but only a person can.",
    );
    expect(asking("frobnicate")).toBe(
      "Expense sync asks for frobnicate, which this deployment does not have.",
    );
    // What later slices added: chat workspaces, connections, and permission rules are access and
    // settings, and a Draft is a person's to send, edit, discard, or audit.
    for (const operation of [
      "add-chat-workspace",
      "remove-chat-workspace",
      "disconnect-connection",
      "save-permission-rule",
      "remove-permission-rule",
      "set-permission-mode",
    ])
      expect(asking(operation)).toBe(
        `Expense sync asks for ${operation}, but no app changes access, settings, or installations.`,
      );
    for (const operation of ["send-draft", "update-draft", "audit-draft"])
      expect(asking(operation)).toBe(
        `Expense sync asks for ${operation}, but only a person can, in OfRecord.`,
      );
    expect(asking("discard-draft")).toBe(
      "Expense sync asks for discard-draft, but only a person can.",
    );
    // Read from the contracts' tags (quality H-5): an access operation a Project permission alone
    // would let through, and one only a person's own pages call.
    expect(asking("set-access-code")).toBe(
      "Expense sync asks for set-access-code, but no app changes access, settings, or installations.",
    );
    expect(asking("get-personal-notes")).toBe(
      "Expense sync asks for get-personal-notes, but only a person can, in OfRecord.",
    );
    expect(asking("decide")).toBeNull();
    // A group grants what an App may hold of it, and nothing else.
    const [cases] = resolveScopes(manifest({ scopes: [{ group: "cases", purpose: "x" }] }));
    expect(cases?.operations).toContain("start-case");
    expect(cases?.operations).not.toContain("close-case");
    expect(cases?.operations).not.toContain("waive-requirement");
  });

  it("refuses a manifest the deployment cannot serve, in one sentence naming what is missing", () => {
    expect(
      thrown(() =>
        checkRequirements(
          manifest({ api_version: "2027-03-31", requires: { operations: ["list-assignmentz"] } }),
          {},
        ),
      ),
    ).toBe(
      "Expense sync needs `list-assignmentz` and API version 2027-03-31 or later. This deployment serves API versions up to 2026-10-21.",
    );
    expect(
      thrown(() =>
        checkRequirements(manifest({ requires: { features: ["inbound_mail"] } }), {
          inbound_mail: false,
        }),
      ),
    ).toBe(
      "Expense sync needs the feature inbound_mail. This deployment serves API versions up to 2026-10-21.",
    );
    // A version older than any served is not met by a later one (quality H-11), and three needs
    // take the serial comma, as every other list the product writes does.
    expect(
      thrown(() =>
        checkRequirements(
          manifest({
            api_version: "2026-01-01",
            requires: { operations: ["list-assignmentz", "get-assignmentz"] },
          }),
          {},
        ),
      ),
    ).toBe(
      "Expense sync needs `list-assignmentz`, `get-assignmentz`, and API version 2026-01-01, which this deployment does not serve. This deployment serves API versions up to 2026-10-21.",
    );
  });

  it("sends only to a public https address in SaaS, only to listed hosts in a boundary", () => {
    for (const a of [
      "127.0.0.1",
      "10.0.0.8",
      "169.254.169.254",
      "::1",
      "fd00::1",
      "::ffff:10.0.0.1",
    ])
      expect(isReservedAddress(a), a).toBe(true);
    for (const a of ["93.184.216.34", "2606:4700::6810:85e5"])
      expect(isReservedAddress(a), a).toBe(false);
    const saas = { hosts: null, private_addresses: false, http: false };
    expect(addressRefusal("http://hooks.example.com/x", saas)).toBe(
      "The address must start with https://.",
    );
    expect(addressRefusal("https://169.254.169.254/latest", saas)).toBe(
      "The address is a private or reserved one, which OfRecord does not send to.",
    );
    expect(addressRefusal("https://user:pw@hooks.example.com/x", saas)).toBe(
      "The address cannot carry a user name or password.",
    );
    expect(addressRefusal("https://hooks.example.com/x", saas)).toBeNull();
    const boundary = { hosts: ["flows.agency.gov"], private_addresses: true, http: false };
    expect(addressRefusal("https://hooks.example.com/x", boundary)).toBe(
      "This deployment sends only to the hosts its profile lists, and hooks.example.com is not one.",
    );
    expect(addressRefusal("https://flows.agency.gov/x", boundary)).toBeNull();
  });
});

/** A receiver that records each request and answers what `answer` says. */
interface Receiver {
  url: string;
  received: { headers: IncomingMessage["headers"]; body: string }[];
  answer: (n: number) => number;
  close(): Promise<void>;
}

async function receiver(): Promise<Receiver> {
  const r: Pick<Receiver, "received" | "answer"> = { received: [], answer: () => 200 };
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      // A new webhook's ping (webhooks.test.ts) is not what these tests count.
      if (body.includes('"type":"ping"')) return void res.end("ok");
      r.received.push({ headers: req.headers, body });
      res.statusCode = r.answer(r.received.length);
      res.end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return Object.assign(r, {
    url: `http://127.0.0.1:${port}/hook`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });
}

/** Whether a Standard Webhooks signature header holds a signature of the request under `secret`. */
function signedBy(secret: string, request: Receiver["received"][number]): boolean {
  const id = String(request.headers["webhook-id"]);
  const timestamp = String(request.headers["webhook-timestamp"]);
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const expected = `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${request.body}`).digest("base64")}`;
  return String(request.headers["webhook-signature"]).split(" ").includes(expected);
}

type Scope = { operation: string | null; purpose: string; sensitive: boolean; granted: boolean };
type Installed = {
  id: string;
  actor_id: string;
  client_id: string;
  client_secret: string;
  signing_secret: string;
  channel: string;
  version: number;
  scopes: Scope[];
  pending: { version: number; added_scopes: Scope[] } | null;
  uninstalling: {
    open_cases: number;
    webhooks: number;
    callbacks: number;
    confirmation: string;
  } | null;
  status: string;
};

const AUDIENCE = "http://localhost:3000/oauth/token";

describe.skipIf(!hasDatabase())("apps and webhooks", () => {
  let h: Harness;
  let processId: string;
  beforeAll(async () => {
    h = await createHarness();
    processId = (await h.installPurchaseRequest()).processId;
  });
  afterAll(async () => {
    await h?.close();
  });

  let n = 0;
  /** Installs an App of its own slug, `create-webhook` ticked unless told otherwise. */
  const install = async (patch: Partial<AppManifest> = {}, sensitive = ["create-webhook"]) => {
    const slug = patch.slug ?? `app-${++n}`;
    return h.run<Installed>("install-app", "admin", {
      manifest: manifest({ name: `App ${slug}`, ...patch, slug }),
      project_ids: [h.organization.projectId],
      sensitive,
    });
  };

  /** The caller an Installation's fresh token names, as the API resolves it. */
  async function asApp(installed: Pick<Installed, "client_id" | "client_secret">, scope?: string) {
    const issued = await h.service.apps.issueToken({
      clientId: installed.client_id,
      clientSecret: installed.client_secret,
      audience: [AUDIENCE],
      ...(scope ? { scope } : {}),
    });
    if (!issued.ok) throw new Error(issued.description);
    const resolved = await h.service.apps.resolve(issued.tokens.access_token);
    if (!resolved) throw new Error("The token did not resolve.");
    return Object.assign(resolved, { token: issued.tokens.access_token });
  }

  const intake = {
    amount: { amount: "1200", currency: "USD" },
    item: "Northwind",
    vendor: "Northwind",
    reason: "Laptops",
  };
  const startAs = (caller: CallerContext, extra: Record<string, unknown> = {}) =>
    h.run<StartedCase>("start-case", caller, {
      project_id: h.organization.projectId,
      process_id: processId,
      intake_values: intake,
      ...extra,
    });

  /** Saves a version whose submission names the App, with nothing to add first. */
  async function namingTheApp(slug: string) {
    const projectId = h.organization.projectId;
    const current = await h.run<{
      current_version: { id: string; definition: ProcessDefinition };
    }>("get-process", "admin", { project_id: projectId, process_id: processId });
    const { definition } = current.current_version;
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: processId,
      base_version_id: current.current_version.id,
      definition: {
        ...definition,
        requirements: definition.requirements.map((r) =>
          r.id === "documents"
            ? {
                ...r,
                assignment: { app: slug },
                requires: undefined,
                distinctFromSubmitter: undefined,
              }
            : r,
        ),
      },
    });
  }

  it("installs an App as an Actor of its own, each Scope with its purpose, its secrets answered once", async () => {
    const installed = await install({ slug: "expense-sync", name: "Expense sync" }, []);
    expect(installed.channel).toBe("app:expense-sync");
    expect(installed.client_secret).toMatch(/^appsecret_/);
    expect(installed.signing_secret).toMatch(/^whsec_/);
    expect(installed.scopes.find((s) => s.operation === "create-webhook")).toEqual({
      operation: "create-webhook",
      group: null,
      purpose: "Hear when a purchase is decided.",
      sensitive: true,
      granted: false,
    });
    expect(installed.scopes.find((s) => s.operation === "list-cases")?.granted).toBe(true);
    const read = await h.run<Record<string, unknown>>("get-installation", "requester", {
      installation_id: installed.id,
    });
    const listed = await h.run<{ items: { id: string }[] }>("list-installations", "requester", {});
    expect(listed.items.map((i) => i.id)).toContain(installed.id);
    expect(read.client_secret).toBeUndefined();
    expect(read.uninstalling).toBeNull();
    const actors = await h.run<{ items: { id: string; kind: string; display_name: string }[] }>(
      "list-actors",
      "admin",
      { ids: [installed.actor_id] },
    );
    expect(actors.items).toEqual([
      expect.objectContaining({
        id: installed.actor_id,
        kind: "app",
        display_name: "Expense sync",
      }),
    ]);
    expect((await failure(install({ slug: "expense-sync" }))).message).toBe(
      "App expense-sync is already installed.",
    );
    const asMember = h.run("install-app", "requester", {
      manifest: manifest({ slug: "member-app" }),
      project_ids: [h.organization.projectId],
    });
    expect((await failure(asMember)).code).toBe("not_permitted");
    // An access operation is refused at install as a bad manifest (quality H-5).
    expect(
      (
        await failure(
          install({
            slug: "codes",
            scopes: [{ operation: "set-access-code", purpose: "Set codes." }],
          }),
        )
      ).code,
    ).toBe("invalid");
    expect((await failure(install({ slug: "ticks" }, ["list-cases"]))).message).toBe(
      "Tick only the sensitive scopes the app asks for. list-cases is not one.",
    );
  });

  it("gets a token by its secret or a signed assertion, once, and never by a wrong one", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" }) as Record<string, string>;
    const installed = await install({
      public_key: { kty: "EC", crv: "P-256", x: jwk.x as string, y: jwk.y as string },
    });
    const wrong = await h.service.apps.issueToken({
      clientId: installed.client_id,
      clientSecret: "appsecret_not-it",
      audience: [AUDIENCE],
    });
    expect(wrong).toEqual({
      ok: false,
      error: "invalid_client",
      description: "The client secret is not this app's.",
    });
    const now = Math.floor(h.clock.now().getTime() / 1000);
    const assertion = (claims: Record<string, unknown>) => {
      const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
      const signing = `${part({ alg: "ES256", typ: "JWT" })}.${part(claims)}`;
      const signature = createSign("sha256")
        .update(signing)
        .sign({ key: privateKey, dsaEncoding: "ieee-p1363" })
        .toString("base64url");
      return `${signing}.${signature}`;
    };
    const claims = (patch: Record<string, unknown> = {}) => ({
      iss: installed.client_id,
      sub: installed.client_id,
      aud: AUDIENCE,
      iat: now,
      exp: now + 300,
      jti: randomUUID(),
      ...patch,
    });
    const by = (jwt: string) =>
      h.service.apps.issueToken({
        clientId: installed.client_id,
        assertion: jwt,
        audience: [AUDIENCE],
      });
    const signed = assertion(claims());
    const first = await by(signed);
    expect(first.ok).toBe(true);
    expect(await by(signed)).toEqual({
      ok: false,
      error: "invalid_grant",
      description: "That assertion was already used.",
    });
    expect(await by(assertion(claims({ exp: now - 61 })))).toMatchObject({
      description: "The assertion has expired.",
    });
    expect(await by(assertion(claims({ exp: now + 3600 })))).toMatchObject({
      description: "An assertion lives at most 10 minutes.",
    });
    expect(await by(assertion(claims({ aud: "https://elsewhere.example/token" })))).toMatchObject({
      description: "The assertion is for another audience.",
    });
    const forged = `${signed.split(".").slice(0, 2).join(".")}.${Buffer.from("x".repeat(64)).toString("base64url")}`;
    expect(await by(forged)).toMatchObject({
      description: "The assertion's signature does not verify.",
    });
    // A token asks for fewer operations, never more.
    const narrowed = await h.service.apps.issueToken({
      clientId: installed.client_id,
      clientSecret: installed.client_secret,
      audience: [AUDIENCE],
      scope: "list-cases",
    });
    expect(narrowed.ok && narrowed.tokens.scope).toBe("list-cases");
    expect(
      await h.service.apps.issueToken({
        clientId: installed.client_id,
        clientSecret: installed.client_secret,
        audience: [AUDIENCE],
        scope: "grant-role",
      }),
    ).toMatchObject({ error: "invalid_scope" });
    const refusals = await h.sql("system", (tx) =>
      rows<{ reason: string }>(
        tx,
        sql`SELECT detail->>'reason' AS reason FROM audit_events WHERE kind = 'installation.token_refused' AND subject_id = ${installed.id} ORDER BY id`,
      ),
    );
    expect(refusals.map((r) => r.reason)).toEqual([
      "secret",
      "assertion_replayed",
      "The assertion has expired.",
      "An assertion lives at most 10 minutes.",
      "The assertion is for another audience.",
      "The assertion's signature does not verify.",
    ]);
    // A client's clock may be up to 60 seconds off either way (P-B4), as jose's clockTolerance
    // allows, and a not-before still ahead past that is refused.
    for (const patch of [{ exp: now - 30 }, { exp: now + 630 }, { nbf: now + 30 }])
      expect((await by(assertion(claims(patch)))).ok, JSON.stringify(patch)).toBe(true);
    expect(await by(assertion(claims({ nbf: now + 120 })))).toMatchObject({
      description: "The assertion is not valid yet.",
    });
    expect(await by(assertion(claims({ nbf: "soon" })))).toMatchObject({
      description: "The assertion is not valid yet.",
    });
  });

  it("acts on its own channel within its Scopes, a sensitive one only ticked, and never as a person", async () => {
    const installed = await install();
    const app = await asApp(installed);
    expect(app.channel).toBe(installed.channel);
    const started = await startAs(app);
    expect(started.case.created_by_actor_id).toBe(installed.actor_id);
    const history = await h.run<{ items: { channel: string; sentence: string }[] }>(
      "get-case-history",
      "admin",
      { project_id: h.organization.projectId, case_id: started.case.id },
    );
    expect(history.items[0]?.channel).toBe(installed.channel);
    // Outside its grants, refused in a sentence naming it.
    const refused = await failure(h.run("list-projects", app, {}));
    expect(refused.message).toBe(
      `App ${installed.channel.slice(4)} was not granted list-projects. An administrator can grant it.`,
    );
    expect((await failure(h.run("grant-role", app, {}))).message).toBe(
      `App ${installed.channel.slice(4)} is an app, and no app changes access, settings, or installations.`,
    );
    expect(
      (
        await failure(
          h.run("close-case", app, {
            project_id: h.organization.projectId,
            case_id: started.case.id,
          }),
        )
      ).message,
    ).toMatch(/^App app-\d+ cannot do that here\. A person can\.$/);
    // A narrowed token holds fewer.
    const narrow = await asApp(installed, "list-cases");
    expect((await failure(startAs(narrow))).code).toBe("not_permitted");
    // The ticked sensitive Scope acts, and records the rule that let it: the Installation's grant,
    // an Organization rule on the App's own channel (ADR 0014, section 1).
    const hook = await h.run<{ id: string }>("create-webhook", app, {
      url: "http://127.0.0.1:9/x",
    });
    const used = await h.sql("system", (tx) =>
      rows<{ operation: string; rule_id: string; layer: string; installation_id: string }>(
        tx,
        sql`SELECT e.detail->>'operation' AS operation, e.detail->'rule'->>'id' AS rule_id,
                   e.detail->'rule'->>'layer' AS layer, r.installation_id
              FROM audit_events e JOIN permission_rules r ON r.rule_id::text = e.detail->'rule'->>'id'
             WHERE e.kind = 'client.acted' AND e.channel = ${installed.channel}
               AND e.detail->>'operation' = 'create-webhook'`,
      ),
    );
    expect(used).toEqual([
      {
        operation: "create-webhook",
        rule_id: expect.any(String),
        layer: "organization",
        installation_id: installed.id,
      },
    ]);
    await h.run("delete-webhook", app, { webhook_id: hook.id });
    const unticked = await asApp(await install({}, []));
    expect(
      (await failure(h.run("create-webhook", unticked, { url: "http://127.0.0.1:9/x" }))).code,
    ).toBe("not_permitted");
  });

  it("submits only where the process names it, is refused a review, and adds evidence elsewhere", async () => {
    const installed = await install({ slug: "filer", name: "Filer" });
    const app = await asApp(installed);
    const started = await startAs(app);
    const at = { project_id: h.organization.projectId, case_id: started.case.id };
    const unnamed = await failure(
      h.run("decide", app, { ...at, requirement_id: "documents", outcome: "Submit" }),
    );
    expect(unnamed.details.refusal).toEqual({
      code: "not-eligible",
      message:
        "Filer cannot decide Quote because the process does not name it there. It can add evidence.",
    });
    await namingTheApp("filer");
    const named = await startAs(app);
    const there = { project_id: h.organization.projectId, case_id: named.case.id };
    const submitted = await h.run<StartedCase>("decide", app, {
      ...there,
      requirement_id: "documents",
      outcome: "Submit",
    });
    expect(submitted.decisions.at(-1)).toMatchObject({
      actor_id: installed.actor_id,
      channel: installed.channel,
    });
    const judgement = await failure(
      h.run("decide", app, { ...there, requirement_id: "budget", outcome: "Approve" }),
    );
    expect(judgement.details.refusal).toEqual({
      code: "not-a-person",
      message: "Filer is not a person, so it cannot decide Budget review.",
    });
    const identified = await h.sql("system", (tx) =>
      rows<{ identification_method: string }>(
        tx,
        sql`SELECT identification_method FROM decisions WHERE case_id = ${named.case.id}`,
      ),
    );
    expect(identified).toEqual([{ identification_method: "app" }]);
  });

  it("applies an unchanged manifest with a public key at once, whatever order jsonb keeps its fields in", async () => {
    // Quality H-2: the stored key came back from jsonb as x, y, crv, kty, the input as kty, crv, x, y.
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" }) as Record<string, string>;
    const public_key = {
      kty: "EC" as const,
      crv: "P-256" as const,
      x: jwk.x as string,
      y: jwk.y as string,
    };
    const installed = await install({ public_key }, []);
    const slug = installed.channel.slice(4);
    const again = await h.run<Installed>("submit-app-version", await asApp(installed), {
      installation_id: installed.id,
      manifest: manifest({ slug, name: `App ${slug}`, public_key }),
    });
    expect(again).toMatchObject({ version: 2, pending: null });
  });

  it("applies a version that asks no more at once, and holds one that asks more for approval", async () => {
    const installed = await install({ scopes: manifest().scopes.slice(0, 3) }, []);
    const app = await asApp(installed);
    const fewer = await h.run<Installed>("submit-app-version", app, {
      installation_id: installed.id,
      manifest: manifest({
        slug: installed.channel.slice(4),
        // The same name: a rename waits for approval as asking more does (credentials.test.ts).
        name: `App ${installed.channel.slice(4)}`,
        scopes: manifest().scopes.slice(0, 2),
      }),
    });
    expect(fewer).toMatchObject({ version: 2, pending: null });
    expect((await failure(startAs(await asApp(installed)))).code).toBe("not_permitted");
    const more = await h.run<Installed>("submit-app-version", app, {
      installation_id: installed.id,
      manifest: manifest({ slug: installed.channel.slice(4), name: "Bigger" }),
    });
    expect(more.version).toBe(2);
    expect(more.pending?.version).toBe(3);
    expect(more.pending?.added_scopes.map((s) => s.operation)).toEqual([
      "start-case",
      "decide",
      "create-webhook",
    ]);
    // It keeps its old grants until an administrator approves.
    expect((await failure(startAs(await asApp(installed)))).code).toBe("not_permitted");
    expect(
      (
        await failure(
          h.run("update-installation", app, {
            installation_id: installed.id,
            approve_pending: true,
          }),
        )
      ).code,
    ).toBe("not_permitted");
    const approved = await h.run<Installed>("update-installation", "admin", {
      installation_id: installed.id,
      approve_pending: true,
    });
    expect(approved).toMatchObject({ version: 3, pending: null });
    await startAs(await asApp(installed));
    // Another App's Installation is not found to it.
    const other = await install();
    expect(
      (
        await failure(
          h.run("submit-app-version", app, {
            installation_id: other.id,
            manifest: manifest({ slug: other.channel.slice(4) }),
          }),
        )
      ).code,
    ).toBe("not_found");
  });

  describe("one write at a time per Installation (quality H-3)", () => {
    /**
     * Holds `write` on the Installation's row in a System transaction until `release` is called.
     * Awaited, it answers once the write has its row lock, so the other side, started after it,
     * always waits for the row: the order is fixed, not raced.
     */
    const holding = async (write: (id: string) => SQL, id: string) => {
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let taken = () => {};
      const locked = new Promise<void>((resolve) => {
        taken = resolve;
      });
      const done = h.sql("system", async (tx) => {
        await tx.execute(write(id));
        taken();
        await released;
      });
      await Promise.race([locked, done]);
      return { release, done };
    };
    const lockWait = sql`wait_event_type = 'Lock' AND wait_event IN ('tuple', 'transactionid')`;

    it("refuses a version submitted while the App is uninstalled, writing no grants for it", async () => {
      const installed = await install({ scopes: manifest().scopes.slice(0, 3) }, []);
      const slug = installed.channel.slice(4);
      const held = await holding(
        (id) =>
          sql`UPDATE installations SET uninstalled_at = now(), uninstalled_by_actor_id = ${h.people.admin.id} WHERE id = ${id}`,
        installed.id,
      );
      const submitted = h
        .run("submit-app-version", "admin", {
          installation_id: installed.id,
          manifest: manifest({ slug, name: `App ${slug}`, scopes: manifest().scopes.slice(0, 2) }),
        })
        .then(
          () => null,
          (e: unknown) => e as { code?: string; message?: string },
        );
      await untilWaiting(h, lockWait);
      held.release();
      await held.done;
      expect(await submitted).toMatchObject({
        code: "conflict",
        message: `App ${slug} was uninstalled. Install it again.`,
      });
    });

    it("keeps a version an App submitted while an approval waited for the row", async () => {
      const installed = await install({ scopes: manifest().scopes.slice(0, 3) }, []);
      const slug = installed.channel.slice(4);
      const app = await asApp(installed);
      await h.run("submit-app-version", app, {
        installation_id: installed.id,
        manifest: manifest({ slug, name: "Version two" }),
      });
      // The App's next version lands while the approval of the one before waits for the row.
      const next = manifest({ slug, name: "Version three" });
      const held = await holding(
        (id) =>
          sql`UPDATE installations SET pending_manifest = ${JSON.stringify(next)}::jsonb WHERE id = ${id}`,
        installed.id,
      );
      const approved = h.run<Installed & { name: string }>("update-installation", "admin", {
        installation_id: installed.id,
        approve_pending: true,
      });
      await untilWaiting(h, lockWait);
      held.release();
      await held.done;
      expect((await approved).name).toBe("Version three");
    });
  });

  it("answers the Case an External reference started, per App", async () => {
    const one = await asApp(await install());
    const two = await asApp(await install());
    const ref = { source: "expenses", id: "EXP-1", url: "https://expenses.example/1" };
    const first = await startAs(one, { external_ref: ref });
    expect(first.case.external_ref).toEqual({ ...ref, app: one.app?.slug });
    const again = await startAs(one, { external_ref: ref });
    expect(again.case.id).toBe(first.case.id);
    expect(again.history_id).toBeNull();
    const byOther = await startAs(two, { external_ref: ref });
    expect(byOther.case.id).not.toBe(first.case.id);
    const byPerson = await startAs(h.caller("requester"), { external_ref: ref });
    expect(byPerson.case.external_ref?.app).toBeNull();
    expect((await startAs(h.caller("requester"), { external_ref: ref })).case.id).toBe(
      byPerson.case.id,
    );
  });

  describe("webhooks", () => {
    let hooks: Receiver;
    beforeAll(async () => {
      hooks = await receiver();
    });
    afterAll(async () => {
      await hooks?.close();
    });

    it("delivers what its owner reads, thin and signed, with a log, and sends again by hand", async () => {
      hooks.answer = () => 200;
      hooks.received.length = 0;
      const made = await h.run<{ id: string; secret: string; secret_hint: string }>(
        "create-webhook",
        "admin",
        { url: hooks.url, events: ["case.command_applied"] },
      );
      expect(made.secret).toMatch(/^whsec_/);
      expect(made.secret.endsWith(made.secret_hint)).toBe(true);
      const started = await h.startPurchase({ amount: "500" });
      await h.drain();
      const sent = hooks.received.map((r) => ({ ...r, json: JSON.parse(r.body) }));
      expect(sent.map((r) => r.json.type)).toEqual(["case.command_applied"]);
      const [first] = sent;
      expect(first && signedBy(made.secret, first)).toBe(true);
      expect(first?.json).toEqual({
        id: expect.any(String),
        type: "case.command_applied",
        api_version: "2026-10-21",
        created_at: expect.any(String),
        data: {
          subject_id: started.case.id,
          project_id: h.organization.projectId,
          case_id: started.case.id,
        },
      });
      // Thin: nothing of the Case's content is in it.
      expect(first?.body).not.toContain("Vendor");
      const log = await h.run<{
        items: {
          id: string;
          event_type: string;
          status: string;
          attempts: { status_code: number }[];
        }[];
      }>("list-webhook-deliveries", "admin", { webhook_id: made.id });
      // Its ping is the oldest (webhooks.test.ts).
      log.items = log.items.filter((d) => d.event_type !== "ping");
      expect(log.items.map((d) => [d.status, d.attempts.map((a) => a.status_code)])).toEqual([
        ["delivered", [200]],
      ]);
      const delivery = log.items[0]?.id as string;
      expect(first?.headers["webhook-id"]).toBe(delivery);
      await h.run("redeliver-webhook", "admin", { webhook_id: made.id, delivery_id: delivery });
      await h.drain();
      expect(hooks.received.at(-1)?.headers["webhook-id"]).toBe(delivery);
      const again = await h.run<{
        items: { attempts: { requested_by_actor_id: string | null }[] }[];
      }>("list-webhook-deliveries", "admin", { webhook_id: made.id });
      again.items = again.items.slice(0, 1);
      expect(again.items[0]?.attempts.map((a) => a.requested_by_actor_id)).toEqual([
        null,
        h.people.admin.id,
      ]);
      // Another Member does not see it; an administrator would.
      expect((await failure(h.run("get-webhook", "requester", { webhook_id: made.id }))).code).toBe(
        "not_found",
      );
      await h.run("delete-webhook", "admin", { webhook_id: made.id });
    });

    it("signs with both secrets while a rotated one overlaps, then with the new one alone", async () => {
      hooks.answer = () => 200;
      hooks.received.length = 0;
      const made = await h.run<{ id: string; secret: string }>("create-webhook", "admin", {
        url: hooks.url,
        events: ["case.command_applied"],
      });
      const rotated = await h.run<{ secret: string; previous_secret_expires_at: string }>(
        "rotate-webhook-secret",
        "admin",
        { webhook_id: made.id, previous_expires_in_hours: 1 },
      );
      expect(rotated.previous_secret_expires_at).not.toBeNull();
      await h.startPurchase({ amount: "501" });
      await h.drain();
      const during = hooks.received.at(-1) as Receiver["received"][number];
      expect(signedBy(made.secret, during) && signedBy(rotated.secret, during)).toBe(true);
      h.clock.advance(2 * 3_600_000);
      await h.startPurchase({ amount: "502" });
      await h.drain();
      const after = hooks.received.at(-1) as Receiver["received"][number];
      expect(signedBy(rotated.secret, after)).toBe(true);
      expect(signedBy(made.secret, after)).toBe(false);
      await h.run("delete-webhook", "admin", { webhook_id: made.id });
    });

    it("tries again for about three days, then turns the webhook off and tells its owner", async () => {
      hooks.received.length = 0;
      hooks.answer = () => 500;
      const made = await h.run<{ id: string }>("create-webhook", "requester", {
        url: hooks.url,
        events: ["case.command_applied"],
      });
      await h.startPurchase({ amount: "503" });
      await h.drain();
      for (const minutes of RETRY_MINUTES) {
        // Each wait is spread by up to a tenth (deliveries.ts, `nextTryAt`).
        h.clock.advance(minutes * 66_000);
        await h.drain();
      }
      expect(hooks.received).toHaveLength(RETRY_MINUTES.length + 1);
      expect(RETRY_MINUTES.reduce((a, b) => a + b, 0) / 60).toBeGreaterThan(70);
      const read = await h.run<{ status: string; disabled_reason: string }>(
        "get-webhook",
        "requester",
        {
          webhook_id: made.id,
        },
      );
      expect(read).toMatchObject({ status: "disabled", disabled_reason: "failing" });
      const told = await h.sql("system", (tx) =>
        rows<{ kind: string; what: string; attempts: number }>(
          tx,
          sql`SELECT kind, detail->>'what' AS what, (detail->>'attempts')::int AS attempts FROM notifications
               WHERE actor_id = ${h.people.requester.id} AND kind = 'job_failed' AND detail->>'job_kind' = 'webhook-deliver'`,
        ),
      );
      expect(told).toEqual([
        {
          kind: "job_failed",
          what: `send events to 127.0.0.1:${new URL(hooks.url).port}`,
          attempts: 12,
        },
      ]);
      // Turned on again, it hears what happens from then on.
      hooks.answer = () => 200;
      await h.run("update-webhook", "requester", { webhook_id: made.id, active: true });
      const before = hooks.received.length;
      await h.startPurchase({ amount: "504" });
      await h.drain();
      expect(hooks.received.length).toBe(before + 1);
      await h.run("delete-webhook", "requester", { webhook_id: made.id });
    });

    it("keeps the delivery log 30 days after a delivery's last try, then the worker purges it", async () => {
      hooks.received.length = 0;
      hooks.answer = () => 200;
      const made = await h.run<{ id: string }>("create-webhook", "admin", {
        url: hooks.url,
        events: ["case.command_applied"],
      });
      await h.startPurchase({ amount: "505" });
      await h.startPurchase({ amount: "506" });
      await h.drain();
      const log = async () => {
        const read = await h.run<{
          items: { id: string; event_type: string; attempts: unknown[] }[];
        }>("list-webhook-deliveries", "admin", { webhook_id: made.id });
        return { items: read.items.filter((d) => d.event_type !== "ping") };
      };
      const [newer, older] = (await log()).items;
      // The older delivery was last tried 31 days ago; the newer one too, but it is still being tried.
      await asOwner(
        h,
        ["webhook_deliveries", "webhook_delivery_attempts"],
        sql.raw(`ALTER TABLE webhook_deliveries DISABLE TRIGGER webhook_deliveries_set_updated_at;
          UPDATE webhook_deliveries SET updated_at = now() - interval '31 days' WHERE id IN ('${older?.id}', '${newer?.id}');
          UPDATE webhook_deliveries SET status = 'pending', delivered_at = NULL WHERE id = '${newer?.id}';
          UPDATE webhook_delivery_attempts SET created_at = now() - interval '31 days' WHERE delivery_id IN ('${older?.id}', '${newer?.id}');
          ALTER TABLE webhook_deliveries ENABLE TRIGGER webhook_deliveries_set_updated_at`),
      );
      // Nothing but the worker deletes from the log, whatever its age.
      const asApp = await h.sql("admin", (tx) =>
        tx.execute(
          sql`DELETE FROM webhook_delivery_attempts WHERE delivery_id = ${older?.id ?? ""}`,
        ),
      );
      expect(asApp.rowCount).toBe(0);
      const report = await h.worker.maintenance();
      expect(report?.deliveries).toBeGreaterThanOrEqual(1);
      const left = (await log()).items;
      expect(left.map((d) => [d.id, d.attempts.length])).toEqual([[newer?.id, 1]]);
      await h.run("delete-webhook", "admin", { webhook_id: made.id });
    });

    it("refuses an address the profile does not allow", async () => {
      const strict = await createHarness({
        defaults: {
          webhook_destinations: {
            hosts: ["flows.agency.gov"],
            private_addresses: true,
            http: false,
          },
        },
      });
      try {
        const refused = await failure(
          strict.run("create-webhook", "admin", { url: "https://hooks.example.com/x" }),
        );
        expect(refused.message).toBe(
          "This deployment sends only to the hosts its profile lists, and hooks.example.com is not one.",
        );
      } finally {
        await strict.close();
      }
    });

    it("tells a waiting system how its Case went once, signed, and ends the wait", async () => {
      hooks.received.length = 0;
      hooks.answer = () => 200;
      const installed = await install({
        scopes: [
          ...manifest().scopes,
          { operation: "cancel-case-callback", purpose: "Stop waiting." },
        ],
      });
      const app = await asApp(installed);
      const refused = await failure(
        startAs(h.caller("requester"), { callback: { url: hooks.url } }),
      );
      expect(refused.message).toBe("Only an app can wait on a case.");
      // 403, not 422: the request is well formed, its caller is not an App (static review B16).
      expect(refused.code).toBe("not_permitted");
      const started = await startAs(app, { callback: { url: hooks.url } });
      const callback = (started as StartedCase & { callback: { id: string } }).callback;
      expect(callback.id).toEqual(expect.any(String));
      await h.drain();
      expect(hooks.received).toHaveLength(0);
      const at = { project_id: h.organization.projectId, case_id: started.case.id };
      await h.run("close-case", "admin", { ...at, reason: "Not needed" });
      await h.drain();
      const messages = hooks.received.map((r) => JSON.parse(r.body));
      expect(messages.map((m) => [m.type, m.data.wait])).toContainEqual([
        "case_callback.ended",
        "ended",
      ]);
      const final = hooks.received.find((r) => JSON.parse(r.body).type === "case_callback.ended");
      expect(final && signedBy(installed.signing_secret, final)).toBe(true);
      // Ended: nothing more, and cancelling again changes nothing.
      const cancelled = await h.run<{ end_reason: string }>("cancel-case-callback", app, {
        case_callback_id: callback.id,
      });
      expect(cancelled.end_reason).toBe("case_ended");
    });
  });

  it("uninstalls visibly: tokens stop, webhooks go, waits are told, and the case says why its work was cancelled", async () => {
    const hooks = await receiver();
    try {
      const installed = await install({
        slug: "filer-two",
        name: "Filer two",
        scopes: [...manifest().scopes],
      });
      await namingTheApp("filer-two");
      const app = await asApp(installed);
      await h.run("create-webhook", app, { url: hooks.url });
      const started = await startAs(app, { callback: { url: hooks.url } });
      await h.drain();
      const read = await h.run<Installed>("get-installation", "admin", {
        installation_id: installed.id,
      });
      expect(read.uninstalling).toEqual({
        open_cases: 1,
        // The case it filed waits on it, so it is counted once, as waiting.
        filed_cases: 0,
        webhooks: 1,
        callbacks: 1,
        confirmation:
          "Uninstall Filer two. Its tokens stop at once, its 1 webhook is removed, 1 open case waiting on it stops waiting, the case saying why, and 1 waiting system hears that the wait was cancelled.",
      });
      hooks.received.length = 0;
      const gone = await h.run<Installed>("uninstall-app", "admin", {
        installation_id: installed.id,
      });
      expect(gone).toMatchObject({ status: "uninstalled", uninstalling: null });
      expect(await h.service.apps.resolve(app.token)).toBeNull();
      expect(
        await h.service.apps.issueToken({
          clientId: installed.client_id,
          clientSecret: installed.client_secret,
          audience: [AUDIENCE],
        }),
      ).toMatchObject({ error: "invalid_client" });
      await h.drain();
      const told = hooks.received.map((r) => JSON.parse(r.body));
      expect(told.map((m) => [m.type, m.data.reason])).toEqual([
        ["case_callback.cancelled", "uninstalled"],
      ]);
      expect(
        signedBy(installed.signing_secret, hooks.received[0] as Receiver["received"][number]),
      ).toBe(true);
      const assignments = await h.sql("system", (tx) =>
        rows<{ status: string }>(
          tx,
          sql`SELECT status FROM assignments WHERE case_id = ${started.case.id} AND assignee_actor_id = ${installed.actor_id}`,
        ),
      );
      expect(assignments).toEqual([{ status: "cancelled" }]);
      const history = await h.run<{ items: { sentence: string }[] }>("get-case-history", "admin", {
        project_id: h.organization.projectId,
        case_id: started.case.id,
      });
      expect(history.items.map((e) => e.sentence)).toContain(
        "Filer two was uninstalled, so what waited on it here was cancelled.",
      );
      const webhooks = await h.run<{ items: unknown[] }>("list-webhooks", "admin", {});
      expect(
        webhooks.items.filter(
          (w) => (w as { installation_id: string }).installation_id === installed.id,
        ),
      ).toEqual([]);
      // Uninstalling again changes nothing.
      expect(
        await h.run("uninstall-app", "admin", { installation_id: installed.id }),
      ).toMatchObject({
        status: "uninstalled",
      });
    } finally {
      await hooks.close();
    }
  });
});
