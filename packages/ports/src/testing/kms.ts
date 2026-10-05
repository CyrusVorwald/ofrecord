import { describe, expect, it } from "vitest";
import { isPortError } from "../errors.ts";
import type { KmsPort } from "../kms.ts";
import { utf8 } from "./bytes.ts";

/**
 * Behaviour every key adapter must show. `make` returns a KMS whose secret store holds `secretName`
 * with `secretValue`.
 */
export function kmsContract(
  name: string,
  make: () => Promise<{ kms: KmsPort; secretName: string; secretValue: string }>,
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
  });
}
