import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPortError } from "@ofrecord/ports";
import { kmsContract, utf8 } from "@ofrecord/ports/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { localKms } from "./kms.ts";

const fresh = async () => {
  const dir = await mkdtemp(join(tmpdir(), "ofrecord-kms-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "local.key");
};

kmsContract("local", async () => {
  const keyFile = await fresh();
  const kms = localKms({
    keyFile,
    signingKeyDir: join(keyFile, "..", "signing-keys"),
    secrets: { defaults: { "oidc-client-secret": "dev-secret" } },
  });
  return {
    kms,
    secretName: "oidc-client-secret",
    secretValue: "dev-secret",
    rotate: () => kms.rotateSigningKey(),
  };
});

describe("local kms", () => {
  it("creates the key file once, owner-only, and reuses it", async () => {
    const keyFile = await fresh();
    const first = localKms({ keyFile });
    const ciphertext = await first.encrypt({ plaintext: utf8("persisted") });
    const mode = (await stat(keyFile)).mode & 0o777;
    expect(mode).toBe(0o600);
    expect((await readFile(keyFile)).byteLength).toBe(32);
    const second = localKms({ keyFile });
    expect(await second.decrypt({ ciphertext })).toEqual(utf8("persisted"));
  });

  it("accepts key material directly and refuses the wrong length", async () => {
    const key = new Uint8Array(32).fill(7);
    const kms = localKms({ key });
    const c = await kms.encrypt({ plaintext: utf8("x") });
    expect(await localKms({ key }).decrypt({ ciphertext: c })).toEqual(utf8("x"));
    await expect(
      localKms({ key: new Uint8Array(16) }).encrypt({ plaintext: utf8("x") }),
    ).rejects.toThrow(/32 bytes/);
  });

  it("refuses a ciphertext of another format version", async () => {
    const kms = localKms({ key: new Uint8Array(32) });
    const ciphertext = Uint8Array.from(await kms.encrypt({ plaintext: utf8("versioned") }));
    ciphertext[0] = 2;
    await expect(kms.decrypt({ ciphertext })).rejects.toSatisfy((e) =>
      isPortError(e, "invalid_ciphertext"),
    );
  });

  it("refuses a secret name of any other shape", async () => {
    for (const name of ["a_b", "a.b", "A-B", "-a", "a-", "a--b", ""]) {
      await expect(localKms({ key: new Uint8Array(32) }).getSecret(name)).rejects.toSatisfy((e) =>
        isPortError(e, "unknown_secret"),
      );
    }
  });

  it("reads secrets from the environment before the defaults", async () => {
    const kms = localKms({
      key: new Uint8Array(32),
      secrets: {
        env: { OFRECORD_SECRET_OIDC_CLIENT_SECRET: "from-env", OFRECORD_SECRET_EMPTY: "" },
        defaults: { "oidc-client-secret": "from-defaults", other: "d", empty: "d2" },
      },
    });
    expect(await kms.getSecret("oidc-client-secret")).toBe("from-env");
    expect(await kms.getSecret("other")).toBe("d");
    expect(await kms.getSecret("empty")).toBe("d2");
    await expect(kms.getSecret("missing")).rejects.toSatisfy((e) =>
      isPortError(e, "unknown_secret"),
    );
  });

  it("keeps its signing keys on disk, the private key owner-only, and reads them again", async () => {
    const keyFile = await fresh();
    const signingKeyDir = join(keyFile, "..", "signing-keys");
    const [made] = await localKms({ signingKeyDir }).signingKeys();
    const mode = (await stat(join(signingKeyDir, "first.key.pem"))).mode & 0o777;
    expect(mode).toBe(0o600);
    const again = localKms({ signingKeyDir });
    expect((await again.signingKeys()).map((k) => k.id)).toEqual([made?.id]);
    await again.rotateSigningKey();
    const keys = await localKms({ signingKeyDir }).signingKeys();
    expect(keys).toHaveLength(2);
    expect(keys[1]?.id).toBe(made?.id);
  });

  it("refuses to sign without a signing key folder", async () => {
    await expect(localKms({ key: new Uint8Array(32) }).signingKeys()).rejects.toThrow(
      /signing key folder/,
    );
  });
});
