import { createHash } from "node:crypto";
import { PackageVerification, PublishedKey } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { stableJson } from "./openapi-write.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/** What `/verify/keys` answers in JSON: every key the deployment sealed with. */
const PublishedKeys = z.strictObject({ keys: z.array(PublishedKey) });

/**
 * The two JSON answers of `/verify`, outside `/api` and so outside the OpenAPI document, held to a
 * committed JSON Schema, so a change to either is reviewed as a diff (quality api B-11). Run
 * vitest with `-u` on this file to rewrite it, and review the diff.
 */
describe("/verify's JSON answers", () => {
  it("match apps/api/verify.schema.json", async () => {
    const schema = (answer: z.ZodType) =>
      z.toJSONSchema(answer, { io: "output", target: "draft-2020-12" });
    await expect(
      stableJson({
        "GET /verify?package_hash={hash}": schema(PackageVerification),
        "GET /verify/keys": schema(PublishedKeys),
      }),
      "/verify's JSON Schema differs from apps/api/verify.schema.json. Review the change, then rewrite it with `vitest -u`.",
    ).toMatchFileSnapshot("../verify.schema.json");
  });
});

/**
 * The public check of an Audit package (docs/security.md, Verifying a package): with no sign-in,
 * a package hash OfRecord issued answers the case number and when, and any other answers no match;
 * nothing else about the package, its Case, or its Organization is said.
 */
describe.skipIf(!hasDatabase())("verifying an audit package by its hash", () => {
  let t: TestApp;
  let hash: string;
  let number: number;

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    const h = t.harness;
    const c = await h.submittedPurchase();
    number = c.number;
    const base = `/api/v1/projects/${h.organization.projectId}`;
    const asked = await t.app.request(`${base}/cases/${c.id}/audit-packages`, {
      method: "POST",
      headers: await t.headersFor("admin"),
      body: JSON.stringify({ formats: ["json"] }),
    });
    const { id } = (await asked.json()) as { id: string };
    await h.drain();
    const read = await t.app.request(`${base}/audit-packages/${id}`, {
      headers: { cookie: await t.cookieFor("admin") },
    });
    hash = ((await read.json()) as { package_hash: string }).package_hash;
  });
  afterAll(async () => {
    await t?.close();
  });

  const json = (query: string) =>
    t.app.request(`/verify${query}`, { headers: { accept: "application/json" } });

  it("answers a hash OfRecord issued with the case number and when, signed in or not", async () => {
    const found = await json(`?package_hash=${hash}`);
    expect(found.status).toBe(200);
    // Its contract is the schema (B-11): the answer parses, nothing beside it.
    const body = PackageVerification.parse(await found.json());
    expect(body).toEqual({
      matches: true,
      case_numbers: [number],
      generated_at: [expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/)],
      signing_key_ids: [expect.stringMatching(/^[0-9a-f]{64}$/)],
      // The harness's authority stamped it (wave 5, PAdES B-T).
      timestamps: [{ at: expect.stringMatching(/^\d{4}-/), authority: "timestamp.test" }],
    });
    // The same hash in capitals is the same hash.
    expect((await json(`?package_hash=${hash.toUpperCase()}`)).status).toBe(200);
    const page = await t.app.request(`/verify?package_hash=${hash}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const text = await page.text();
    expect(text).toContain("OfRecord generated this package");
    expect(text).toContain(
      `OfRecord generated an audit package of case ${number} with this hash on`,
    );
  });

  it("answers no match for any other hash, and reads nothing for a malformed one", async () => {
    const other = await json(`?package_hash=${"0".repeat(64)}`);
    expect(other.status).toBe(404);
    expect(PackageVerification.parse(await other.json())).toEqual({ matches: false });
    expect((await json("?package_hash=not-a-hash")).status).toBe(404);
    // Asked with no hash, the API's error shape, as every other API refusal (N7).
    const empty = await json("");
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({
      error: { code: "invalid", message: "Give the package hash: the 64 characters on its cover." },
    });
    const page = await t.app.request(`/verify?package_hash=${"0".repeat(64)}`);
    expect(page.status).toBe(404);
    expect(await page.text()).toContain("No package with this hash");
    expect((await t.app.request("/verify")).status).toBe(200);
  });

  it("checks a chosen package.json by its SHA-256, keeping nothing, from another site too (CMP-10)", async () => {
    const bytes = JSON.stringify({ cases: [{ number }] });
    const chosen = (body: FormData) =>
      t.app.request("/verify", {
        method: "POST",
        body,
        headers: { origin: "https://elsewhere.example" },
      });
    const form = new FormData();
    form.set("package", new File([bytes], "package.json", { type: "application/json" }));
    const answered = await chosen(form);
    expect(answered.status).toBe(303);
    const sha = createHash("sha256").update(bytes).digest("hex");
    expect(answered.headers.get("location")).toBe(`/verify?package_hash=${sha}`);
    // No file chosen: the form again, saying so at the field.
    const none = await chosen(new FormData());
    expect(none.status).toBe(400);
    expect(await none.text()).toContain("Choose the package&#39;s package.json.");
    // Past the limit, 413 before a byte is read, as its length says.
    const huge = await t.app.request("/verify", {
      method: "POST",
      body: "x",
      headers: {
        "content-type": "multipart/form-data; boundary=b",
        "content-length": String(64 * 1024 * 1024),
      },
    });
    expect(huge.status).toBe(413);
    expect(await huge.text()).toContain("That file is larger than");
  });

  it("publishes every key it sealed with, and the key that sealed a package is one of them", async () => {
    const found = PackageVerification.parse(await (await json(`?package_hash=${hash}`)).json());
    if (!found.matches) throw new Error("The package's hash did not match.");
    const keys = await t.app.request("/verify/keys", { headers: { accept: "application/json" } });
    expect(keys.status).toBe(200);
    const body = PublishedKeys.parse(await keys.json());
    expect(body.keys.map((k) => k.id)).toContain(found.signing_key_ids[0]);
    expect(body.keys[0]?.retired_at).toBeNull();
    expect(body.keys[0]?.public_key_pem).toMatch(/^-----BEGIN PUBLIC KEY-----\n/);
    const page = await t.app.request("/verify/keys");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(body.keys[0]?.id as string);
  });
});
