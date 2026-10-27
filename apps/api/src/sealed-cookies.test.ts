import type { KmsPort } from "@ofrecord/ports";
import { memoryKms } from "@ofrecord/service/testing";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { sealFor, unsealFor } from "./auth.ts";
import { codeProof, keepCodeProof, keepFlash, takeFlash } from "./email-flash.ts";

/**
 * The cookies the API seals go through `sealed.ts` (quality E-9) and keep the bytes they had when
 * each sealed by hand: the value as JSON, encrypted under its context, as base64url. So a cookie
 * set before the change still opens after it, and one set after opens as the old code read it.
 */
const kms = memoryKms();

const byHand = async (k: KmsPort, value: unknown, context: Record<string, string>) =>
  Buffer.from(
    await k.encrypt({ plaintext: new TextEncoder().encode(JSON.stringify(value)), context }),
  ).toString("base64url");

const openByHand = async (k: KmsPort, sealed: string, context: Record<string, string>) =>
  JSON.parse(
    new TextDecoder().decode(
      await k.decrypt({ ciphertext: new Uint8Array(Buffer.from(sealed, "base64url")), context }),
    ),
  );

const at = { secret: "s3cret", linkId: "link-1", secure: false };
const app = new Hono()
  .get("/email/s3cret/keep", async (c) => {
    await keepFlash(c, kms, at, { typed: { rationale: "Fine." } });
    await keepCodeProof(c, kms, at, "proof-1");
    return c.text("kept");
  })
  .get("/email/s3cret/take", async (c) =>
    c.json({
      flash: (await takeFlash(c, kms, at)) ?? null,
      proof: (await codeProof(c, kms, at.linkId)) ?? null,
    }),
  );

const cookieValue = (headers: Headers, name: string) =>
  headers
    .getSetCookie()
    .map((c) => c.split(";")[0] ?? "")
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1) ?? "";

describe("the API's sealed cookies", () => {
  it("opens a sign-in's value sealed by hand, and seals one the hand-written code opens", async () => {
    const Pending = z.object({ state: z.string() });
    const old = await byHand(kms, { state: "st-1" }, { purpose: "sign-in" });
    expect(await unsealFor({ kms }, "sign-in", old, Pending)).toEqual({ state: "st-1" });
    expect(await unsealFor({ kms }, "sign-up", old, Pending)).toBeNull();
    const sealed = await sealFor({ kms }, "sign-in", { state: "st-2" });
    expect(await openByHand(kms, sealed, { purpose: "sign-in" })).toEqual({ state: "st-2" });
  });

  it("opens an emailed page's flash and code proof sealed by hand, and seals them as before", async () => {
    const flashContext = { purpose: "email-flash", link: at.linkId };
    const codeContext = { purpose: "email-access-code", link: at.linkId };
    const kept = await app.request("/email/s3cret/keep");
    const flash = cookieValue(kept.headers, "ofrecord_email_flash");
    const code = cookieValue(kept.headers, "ofrecord_email_code");
    expect(await openByHand(kms, flash, flashContext)).toEqual({ typed: { rationale: "Fine." } });
    expect(await openByHand(kms, code, codeContext)).toMatchObject({ proof: "proof-1" });
    const oldFlash = await byHand(kms, { typed: { rationale: "Old." } }, flashContext);
    const oldCode = await byHand(
      kms,
      { proof: "proof-0", expires: Date.now() + 60_000 },
      codeContext,
    );
    const taken = await app.request("/email/s3cret/take", {
      headers: { cookie: `ofrecord_email_flash=${oldFlash}; ofrecord_email_code=${oldCode}` },
    });
    expect(await taken.json()).toEqual({
      flash: { typed: { rationale: "Old." } },
      proof: "proof-0",
    });
    // Another link's cookies open nothing here.
    const other = { purpose: "email-flash", link: "link-2" };
    const foreign = await app.request("/email/s3cret/take", {
      headers: { cookie: `ofrecord_email_flash=${await byHand(kms, { x: 1 }, other)}` },
    });
    expect(await foreign.json()).toEqual({ flash: null, proof: null });
  });
});
