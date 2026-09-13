import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPortError } from "@ofrecord/ports";
import { kmsContract, utf8 } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { localKms, secretEnvName } from "./kms.ts";

const fresh = async () => join(await mkdtemp(join(tmpdir(), "ofrecord-kms-")), "local.key");

kmsContract("local", async () => ({
  kms: localKms({
    keyFile: await fresh(),
    secrets: { defaults: { "oidc-client-secret": "dev-secret" } },
  }),
  keyId: "local",
  secretName: "oidc-client-secret",
  secretValue: "dev-secret",
}));

describe("local kms", () => {
  it("creates the key file once, owner-only, and reuses it", async () => {
    const keyFile = await fresh();
    const first = localKms({ keyFile });
    const ciphertext = await first.encrypt({ keyId: "local", plaintext: utf8("persisted") });
    const mode = (await stat(keyFile)).mode & 0o777;
    expect(mode).toBe(0o600);
    expect((await readFile(keyFile)).byteLength).toBe(32);
    const second = localKms({ keyFile });
    expect(await second.decrypt({ keyId: "local", ciphertext })).toEqual(utf8("persisted"));
  });

  it("accepts key material directly and refuses the wrong length", async () => {
    const key = new Uint8Array(32).fill(7);
    const kms = localKms({ key, keyId: "k1" });
    const c = await kms.encrypt({ keyId: "k1", plaintext: utf8("x") });
    expect(await localKms({ key, keyId: "k1" }).decrypt({ keyId: "k1", ciphertext: c })).toEqual(
      utf8("x"),
    );
    await expect(
      localKms({ key: new Uint8Array(16) }).encrypt({ keyId: "local", plaintext: utf8("x") }),
    ).rejects.toThrow(/32 bytes/);
  });

  it("maps secret names one to one and refuses any other shape", async () => {
    expect(secretEnvName("oidc-client-secret")).toBe("OFRECORD_SECRET_OIDC_CLIENT_SECRET");
    for (const name of ["a_b", "a.b", "A-B", "-a", "a-", "a--b", ""]) {
      expect(() => secretEnvName(name), name).toThrow(/not valid/);
      await expect(localKms({ key: new Uint8Array(32) }).getSecret(name)).rejects.toSatisfy((e) =>
        isPortError(e, "unknown_secret"),
      );
    }
  });

  it("survives two processes creating the key file at once", async () => {
    const keyFile = await fresh();
    const a = localKms({ keyFile });
    const b = localKms({ keyFile });
    const [ca, cb] = await Promise.all([
      a.encrypt({ keyId: "local", plaintext: utf8("a") }),
      b.encrypt({ keyId: "local", plaintext: utf8("b") }),
    ]);
    const c = localKms({ keyFile });
    expect(await c.decrypt({ keyId: "local", ciphertext: ca })).toEqual(utf8("a"));
    expect(await c.decrypt({ keyId: "local", ciphertext: cb })).toEqual(utf8("b"));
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
});
