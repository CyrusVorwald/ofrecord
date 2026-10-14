import { createHash, createPublicKey, verify, X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isPortError } from "../errors.ts";
import type { KmsPort } from "../kms.ts";
import { utf8 } from "./bytes.ts";

/**
 * Behaviour every key adapter must show. `make` returns a KMS whose secret store holds `secretName`
 * with `secretValue`, and, when the adapter can, `rotate`, which puts a new signing key in use.
 */
export function kmsContract(
  name: string,
  make: () => Promise<{
    kms: KmsPort;
    secretName: string;
    secretValue: string;
    rotate?: () => Promise<void>;
  }>,
) {
  describe(`${name} kms contract`, () => {
    it("round-trips plaintext and never repeats a ciphertext", async () => {
      const { kms } = await make();
      const plaintext = utf8("a refresh credential");
      const a = await kms.encrypt({ plaintext });
      const b = await kms.encrypt({ plaintext });
      expect(a).not.toEqual(b);
      expect(Buffer.from(a).includes(Buffer.from(plaintext))).toBe(false);
      expect(await kms.decrypt({ ciphertext: a })).toEqual(plaintext);
      expect(await kms.decrypt({ ciphertext: b })).toEqual(plaintext);
    });

    it("binds the context", async () => {
      const { kms } = await make();
      const plaintext = utf8("bound");
      const context = { organization_id: "o1", purpose: "source-account" };
      const ciphertext = await kms.encrypt({ plaintext, context });
      expect(await kms.decrypt({ ciphertext, context })).toEqual(plaintext);
      expect(
        await kms.decrypt({
          ciphertext,
          context: { purpose: "source-account", organization_id: "o1" },
        }),
      ).toEqual(plaintext);
      await expect(
        kms.decrypt({
          ciphertext,
          context: { organization_id: "o2", purpose: "source-account" },
        }),
      ).rejects.toSatisfy((e) => isPortError(e, "invalid_ciphertext"));
      await expect(kms.decrypt({ ciphertext })).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_ciphertext"),
      );
    });

    it("refuses a tampered ciphertext", async () => {
      const { kms } = await make();
      const ciphertext = await kms.encrypt({ plaintext: utf8("intact") });
      const tampered = Uint8Array.from(ciphertext);
      const last = tampered.length - 1;
      tampered[last] = (tampered[last] ?? 0) ^ 0xff;
      await expect(kms.decrypt({ ciphertext: tampered })).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_ciphertext"),
      );
      await expect(kms.decrypt({ ciphertext: new Uint8Array(3) })).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_ciphertext"),
      );
    });

    it("returns a known secret and refuses an unknown one", async () => {
      const { kms, secretName, secretValue } = await make();
      expect(await kms.getSecret(secretName)).toBe(secretValue);
      await expect(kms.getSecret(`${secretName}-missing`)).rejects.toSatisfy((e) =>
        isPortError(e, "unknown_secret"),
      );
    });

    it("signs with the key in use, which its certificate and fingerprint name", async () => {
      const { kms } = await make();
      const keys = await kms.signingKeys();
      const [current] = keys;
      expect(current?.retiredAt).toBeNull();
      if (!current) return;
      expect(current.algorithm).toBe("ES256");
      expect(current.id).toBe(createHash("sha256").update(current.publicKey).digest("hex"));
      const certificate = new X509Certificate(current.certificates[0] as Uint8Array);
      expect(
        Buffer.from(certificate.publicKey.export({ type: "spki", format: "der" })).equals(
          Buffer.from(current.publicKey),
        ),
      ).toBe(true);
      const data = utf8("manifest bytes");
      const signature = await kms.sign({ keyId: current.id, data });
      const key = createPublicKey({
        key: Buffer.from(current.publicKey),
        format: "der",
        type: "spki",
      });
      expect(verify("sha256", data, { key, dsaEncoding: "der" }, signature)).toBe(true);
      expect(verify("sha256", utf8("other"), { key, dsaEncoding: "der" }, signature)).toBe(false);
      // The same key is listed again, not a fresh one each time.
      expect((await kms.signingKeys())[0]?.id).toBe(current.id);
      await expect(kms.sign({ keyId: "0".repeat(64), data })).rejects.toSatisfy((e) =>
        isPortError(e, "unknown_key"),
      );
    });

    it("keeps a retired key to check what it signed, and signs no more with it", async () => {
      const { kms, rotate } = await make();
      if (!rotate) return;
      const [before] = await kms.signingKeys();
      if (!before) throw new Error("No signing key.");
      await rotate();
      const keys = await kms.signingKeys();
      const [now] = keys;
      expect(now?.id).not.toBe(before.id);
      expect(now?.retiredAt).toBeNull();
      const old = keys.find((k) => k.id === before.id);
      expect(old?.retiredAt).toEqual(now?.activeFrom);
      expect(old?.publicKey).toEqual(before.publicKey);
      await expect(kms.sign({ keyId: before.id, data: utf8("late") })).rejects.toSatisfy((e) =>
        isPortError(e, "retired_key"),
      );
    });
  });
}
