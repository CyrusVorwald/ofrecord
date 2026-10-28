import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NONCE_HEADER } from "@ofrecord/schemas/http";
import type { ResolvedSession } from "@ofrecord/service";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "./caller.ts";
import { mountWebApp, webAppPolicy } from "./web-app.ts";

const publicUrl = "http://localhost:3000";

/** A signed-in session for the cookie `good`, and none for any other. */
const service = {
  sessions: {
    resolve: async (token: string): Promise<ResolvedSession | null> =>
      token === "good"
        ? {
            id: "session",
            session: { organizationId: "org", actorId: "actor" },
            actor: { id: "actor", kind: "member", displayName: "Avery Admin" },
            member: { id: "member", email: "admin@example.com" },
            expiresAt: new Date(Date.now() + 60_000),
            signIn: { methods: null, contextClass: null, at: null },
          }
        : null,
  },
} satisfies Parameters<typeof mountWebApp>[1]["service"];

/** The web app with a fake Start entry that echoes the nonce it was handed, over a temporary build. */
function webApp() {
  const root = mkdtempSync(join(tmpdir(), "ofrecord-web-"));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "assets", "app-3f9a1c.js"), "console.log('app');");
  writeFileSync(join(root, "assets", "pdf-7b2e.wasm"), new Uint8Array([0, 97, 115, 109]));
  writeFileSync(join(root, "assets", "pdf-7b2e.wasm.br"), "brotli bytes");
  writeFileSync(join(root, "assets", "pdf-7b2e.wasm.gz"), "gzip bytes");
  writeFileSync(join(root, "robots.txt"), "User-agent: *\n");
  const received: (string | null)[] = [];
  const start = {
    fetch: async (request: Request) => {
      if (request.method === "POST") return new Response(`posted ${await request.text()}`);
      const nonce = request.headers.get(NONCE_HEADER);
      received.push(nonce);
      return new Response(`<!doctype html><script nonce="${nonce}">1</script>`, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  };
  const app = new Hono();
  mountWebApp(app, {
    root,
    start,
    service,
    publicUrl,
    // The paths the server owns, as createApp reads them from its routes (A-18).
    serverPaths: ["/api", "/auth", "/email"],
    teamsFrames: ["https://gov.teams.microsoft.us", "https://*.gov.teams.microsoft.us"],
  });
  return { app, root, received };
}

const nonceOf = (policy: string | null) => /'nonce-([^']+)'/.exec(policy ?? "")?.[1];
const signedIn = { accept: "text/html", cookie: `${SESSION_COOKIE}=good` };

describe("the web app's responses", () => {
  const { app, root, received } = webApp();
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("sends HTML with the policy and a fresh nonce, the one forwarded to the Start entry", async () => {
    const first = await app.request("/cases", { headers: signedIn });
    const second = await app.request("/cases", { headers: signedIn });
    expect(first.status).toBe(200);
    const one = nonceOf(first.headers.get("content-security-policy"));
    const two = nonceOf(second.headers.get("content-security-policy"));
    expect(one).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(two).toBeTruthy();
    expect(one).not.toBe(two);
    expect(received.slice(-2)).toEqual([one, two]);
    expect(await first.text()).toContain(`nonce="${one}"`);
    expect(first.headers.get("content-security-policy")).toBe(webAppPolicy(one));
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(first.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  });

  it("lets Teams frame the tab's page alone, which signs in through Teams and so never goes to sign-in (ADR 0014)", async () => {
    const tab = await app.request("/teams?view=work", { headers: { accept: "text/html" } });
    expect(tab.status).toBe(200);
    const policy = tab.headers.get("content-security-policy") ?? "";
    expect(policy).toContain(
      "frame-ancestors https://gov.teams.microsoft.us https://*.gov.teams.microsoft.us",
    );
    const page = await app.request("/work", { headers: signedIn });
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const signedOut = await app.request("/work", { headers: { accept: "text/html" } });
    expect(signedOut.status).toBe(302);
  });

  it("replaces a nonce header the client sent with its own", async () => {
    const response = await app.request("/", {
      headers: { ...signedIn, [NONCE_HEADER]: "chosen-by-the-client" },
    });
    const sent = nonceOf(response.headers.get("content-security-policy"));
    expect(received.at(-1)).toBe(sent);
    expect(sent).not.toBe("chosen-by-the-client");
  });

  // A sign-out form's post ends at the identity provider; every other form posts to the app.
  it("lets forms post to the app and to where sign-out ends, once that is known", () => {
    expect(webAppPolicy("abc", undefined, "https://idp.example")).toContain(
      "form-action 'self' https://idp.example",
    );
    expect(webAppPolicy("abc", undefined, null).split("; ")).toContain("form-action 'self'");
    expect(webAppPolicy("abc", undefined, undefined)).not.toContain("form-action");
  });

  it("names no origin but its own, blob:, and data:", () => {
    const policy = webAppPolicy("abc");
    const sources = policy
      .split(";")
      .flatMap((directive) => directive.trim().split(/\s+/).slice(1))
      .filter((source) => !source.startsWith("'"));
    expect(new Set(sources)).toEqual(new Set(["blob:", "data:"]));
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'none'");
    expect(policy).not.toContain("form-action");
    expect(webAppPolicy()).not.toContain("nonce-");
  });

  it("lets the Teams tab, framed by Teams alone, reach the Teams SDK's list of its origins", () => {
    // Exploratory X-S10: `@microsoft/teams-js` fetches validDomains.json from its CDN on every load.
    const tab = webAppPolicy("abc", ["https://teams.microsoft.com"]);
    const connect = tab.split("; ").find((d) => d.startsWith("connect-src")) ?? "";
    expect(connect).toBe("connect-src 'self' https://res.cdn.office.net");
    expect(webAppPolicy("abc")).toContain("connect-src 'self';");
  });

  it("caches hashed assets for a year, and other static files only after revalidating", async () => {
    const asset = await app.request("/assets/app-3f9a1c.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(asset.headers.get("content-security-policy")).toBe(webAppPolicy());
    expect(asset.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    const robots = await app.request("/robots.txt", { headers: { accept: "text/html" } });
    expect(robots.status).toBe(200);
    expect(robots.headers.get("cache-control")).toBe("no-cache");
  });

  it("serves WebAssembly as application/wasm, as the build compressed it", async () => {
    for (const [accepted, encoding, body] of [
      ["gzip, deflate, br, zstd", "br", "brotli bytes"],
      ["gzip, deflate", "gzip", "gzip bytes"],
    ]) {
      const wasm = await app.request("/assets/pdf-7b2e.wasm", {
        headers: { "accept-encoding": accepted as string },
      });
      expect(wasm.status).toBe(200);
      expect(wasm.headers.get("content-type")).toBe("application/wasm");
      expect(wasm.headers.get("content-encoding")).toBe(encoding);
      expect(wasm.headers.get("vary")).toBe("Accept-Encoding");
      expect(wasm.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(await wasm.text()).toBe(body);
    }
    const plain = await app.request("/assets/pdf-7b2e.wasm");
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(plain.headers.get("vary")).toBe("Accept-Encoding");
    expect(new Uint8Array(await plain.arrayBuffer())).toEqual(new Uint8Array([0, 97, 115, 109]));
  });

  it("sends a page request without a session to sign-in with its path, and keeps the Organization it named", async () => {
    const before = received.length;
    const response = await app.request("/projects/p/cases?view=mine", {
      headers: { accept: "text/html,application/xhtml+xml" },
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(response.headers.get("location")).toBe(
      `/auth/sign-in?return_to=${encodeURIComponent("/projects/p/cases?view=mine")}`,
    );
    const named = await app.request("/?organization=acme", {
      headers: { accept: "text/html", cookie: `${SESSION_COOKIE}=expired` },
    });
    const location = new URL(named.headers.get("location") ?? "", publicUrl);
    expect(location.pathname).toBe("/auth/sign-in");
    expect(location.searchParams.get("return_to")).toBe("/?organization=acme");
    expect(location.searchParams.get("organization")).toBe("acme");
    expect(received.length).toBe(before);
  });

  it("lets a page request with a session reach the Start entry, and leaves requests that are not page loads to it", async () => {
    const page = await app.request("/projects/p/cases", { headers: signedIn });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<script nonce=");
    // Not a navigation: a script's fetch, and a path the server owns.
    expect((await app.request("/_serverFn/x", { headers: { accept: "*/*" } })).status).toBe(200);
    expect((await app.request("/email/abc", { headers: { accept: "text/html" } })).status).toBe(
      200,
    );
    // A request body reaches the Start entry whole.
    const posted = await app.request("/_serverFn/x", { method: "POST", body: "a=1" });
    expect(await posted.text()).toBe("posted a=1");
  });
});

describe("the nonce header", () => {
  it("is spelled once, in @ofrecord/schemas", () => {
    const root = new URL("../../../", import.meta.url);
    const sources = ["apps/api/src", "apps/web/src"].flatMap((dir) =>
      readdirSync(new URL(dir, root), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts") && !f.endsWith(".gen.ts"))
        .map((f) => ({
          path: `${dir}/${f}`,
          text: readFileSync(new URL(`${dir}/${f}`, root), "utf8"),
        })),
    );
    expect(sources.filter((s) => s.text.includes(`"${NONCE_HEADER}"`)).map((s) => s.path)).toEqual(
      [],
    );
  });
});
