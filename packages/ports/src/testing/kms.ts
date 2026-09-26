import { describe, expect, it } from "vitest";
import { isPortError } from "../errors.ts";
import type { KmsPort } from "../kms.ts";
import { utf8 } from "./bytes.ts";

/**
 * Behaviour every key adapter must show. `make` returns a KMS whose `keyId` exists and whose secret
 * store holds `secretName` with `secretValue`.
 */
export function kmsContract(
  name: string,
  make: () => Promise<{ kms: KmsPort; keyId: string; secretName: string; secretValue: string }>,
) {
  describe(`${name} kms contract`, () => {
    it("names the key it encrypts under", async () => {
      const { kms, keyId } = await make();
      expect(kms.keyId).toBe(keyId);
    });

    it("round-trips plaintext and never repeats a ciphertext", async () => {
      const { kms, keyId } = await make();
      const plaintext = utf8("a refresh credential");
      const a = await kms.encrypt({ keyId, plaintext });
      const b = await kms.encrypt({ keyId, plaintext });
      expect(a).not.toEqual(b);
      expect(await kms.decrypt({ keyId, ciphertext: a })).toEqual(plaintext);
      expect(await kms.decrypt({ keyId, ciphertext: b })).toEqual(plaintext);
    });

    it("binds the context", async () => {
      const { kms, keyId } = await make();
      const plaintext = utf8("bound");
      const context = { organization_id: "o1", purpose: "source-account" };
      const ciphertext = await kms.encrypt({ keyId, plaintext, context });
      expect(await kms.decrypt({ keyId, ciphertext, context })).toEqual(plaintext);
      await expect(
        kms.decrypt({
          keyId,
          ciphertext,
          context: { organization_id: "o2", purpose: "source-account" },
        }),
      ).rejects.toSatisfy((e) => isPortError(e, "invalid_ciphertext"));
      await expect(kms.decrypt({ keyId, ciphertext })).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_ciphertext"),
      );
    });

    it("refuses a tampered ciphertext and an unknown key", async () => {
      const { kms, keyId } = await make();
      const ciphertext = await kms.encrypt({ keyId, plaintext: utf8("intact") });
      const tampered = Uint8Array.from(ciphertext);
      const last = tampered.length - 1;
      tampered[last] = (tampered[last] ?? 0) ^ 0xff;
      await expect(kms.decrypt({ keyId, ciphertext: tampered })).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_ciphertext"),
      );
      await expect(kms.decrypt({ keyId, ciphertext: new Uint8Array(3) })).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_ciphertext"),
      );
      await expect(
        kms.encrypt({ keyId: `${keyId}-missing`, plaintext: utf8("x") }),
      ).rejects.toSatisfy((e) => isPortError(e, "unknown_key"));
      await expect(kms.decrypt({ keyId: `${keyId}-missing`, ciphertext })).rejects.toSatisfy((e) =>
        isPortError(e, "unknown_key"),
      );
    });

    it("returns a known secret and refuses an unknown one", async () => {
      const { kms, secretName, secretValue } = await make();
      expect(await kms.getSecret(secretName)).toBe(secretValue);
      await expect(kms.getSecret(`${secretName}-missing`)).rejects.toSatisfy((e) =>
        isPortError(e, "unknown_secret"),
      );
    });
  });
}
