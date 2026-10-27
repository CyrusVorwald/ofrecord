import { describe, expect, it } from "vitest";
import { z } from "zod";
import { seal, unseal, unsealFresh } from "./sealed.ts";
import { memoryKms } from "./testing/ports.ts";

const Expiring = z.object({ who: z.string(), expires_at: z.number() });

describe("a value sealed through the KMS port", () => {
  it("opens a sealed value only under the context it was sealed with", async () => {
    const kms = memoryKms();
    const bound = { purpose: "test", organization_id: "org-1", row_id: "row-1" };
    const sealed = await seal(kms, "refresh-1", bound);
    expect(await unseal(kms, z.string(), sealed, bound)).toBe("refresh-1");
    for (const other of [
      { ...bound, row_id: "row-2" },
      { ...bound, organization_id: "org-2" },
      { purpose: "test" },
    ])
      await expect(unseal(kms, z.string(), sealed, other)).rejects.toThrow();
    // What it holds is read as the schema says, or refused.
    await expect(unseal(kms, z.number(), sealed, bound)).rejects.toThrow();
  });

  it("answers expired with the value, and invalid for a foreign or tampered value", async () => {
    const kms = memoryKms();
    const context = { purpose: "state" };
    const now = new Date("2026-10-24T12:00:00Z");
    const value = { who: "actor-1", expires_at: now.getTime() + 60_000 };
    const sealed = await seal(kms, value, context);
    expect(await unsealFresh(kms, Expiring, sealed, context, now)).toEqual({ ok: true, value });
    const later = new Date(now.getTime() + 60_000);
    expect(await unsealFresh(kms, Expiring, sealed, context, later)).toEqual({
      ok: false,
      reason: "expired",
      value,
    });
    const invalid = { ok: false, reason: "invalid" };
    expect(await unsealFresh(kms, Expiring, sealed, { purpose: "other" }, now)).toEqual(invalid);
    expect(await unsealFresh(kms, Expiring, `${sealed}x`, context, now)).toEqual(invalid);
    expect(await unsealFresh(kms, Expiring, "not sealed", context, now)).toEqual(invalid);
    const foreign = await seal(memoryKms(), { who: 1 }, context);
    expect(await unsealFresh(kms, Expiring, foreign, context, now)).toEqual(invalid);
  });

  it("keeps the bytes the outbox and the unsubscribe link sealed by hand, both ways", async () => {
    const kms = memoryKms();
    const context = { purpose: "email-unsubscribe" };
    const value = { o: "org-1", a: "actor-1", k: "digest" };
    // The open-coded form the two used before: JSON, the KMS port, base64url.
    const byHand = Buffer.from(
      await kms.encrypt({ plaintext: new TextEncoder().encode(JSON.stringify(value)), context }),
    ).toString("base64url");
    expect(await unseal(kms, z.unknown(), byHand, context)).toEqual(value);
    const sealed = await seal(kms, value, context);
    const plain = await kms.decrypt({
      ciphertext: new Uint8Array(Buffer.from(sealed, "base64url")),
      context,
    });
    expect(new TextDecoder().decode(plain)).toBe(JSON.stringify(value));
  });
});
