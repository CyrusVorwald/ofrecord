import { isPortError } from "@ofrecord/ports";
import {
  crl,
  fakeTimestampAuthority,
  type OcspOptions,
  ocspResponse,
  type TestCertificate,
  timestampsContract,
} from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { rfc3161Timestamps } from "./rfc3161.ts";

type Authority = Awaited<ReturnType<typeof fakeTimestampAuthority>>;

/**
 * The fake authority behind a fetch, as an authority answers over HTTP, with its OCSP responder and
 * CRL server at the addresses its certificates name.
 */
async function served(
  options: {
    answer?: (request: Uint8Array) => Response;
    anchors?: (tsa: Authority) => Uint8Array[];
    authority?: Parameters<typeof fakeTimestampAuthority>[1];
    ocsp?: OcspOptions;
    revoked?: (tsa: Authority) => TestCertificate[];
    revocationHosts?: string[];
  } = {},
) {
  const tsa = await fakeTimestampAuthority(undefined, options.authority);
  const { root, ca, signer } = tsa.pki;
  const seen: Request[] = [];
  const fetcher = (async (url: URL, init: RequestInit) => {
    const request = new Request(url, init);
    seen.push(request.clone());
    const body = new Uint8Array(await request.arrayBuffer());
    if (url.hostname === "ocsp.timestamp.test") {
      // The request names the certificate by its serial; the CA's is asked of the root.
      const asked = Buffer.from(body).includes(Buffer.from(signer.serial)) ? signer : ca;
      return new Response(
        Buffer.from(ocspResponse(asked, asked === signer ? ca : root, options.ocsp)),
      );
    }
    if (url.hostname === "crl.timestamp.test") {
      const issuer = url.pathname === "/ca.crl" ? ca : root;
      return new Response(Buffer.from(crl(issuer, options.revoked?.(tsa) ?? [])));
    }
    return (
      options.answer?.(body) ??
      new Response(Buffer.from(tsa.respond(body)), {
        headers: { "content-type": "application/timestamp-reply" },
      })
    );
  }) as unknown as typeof fetch;
  return {
    seen,
    tsa,
    port: rfc3161Timestamps({
      url: "http://timestamp.example/tsa",
      anchors: options.anchors?.(tsa) ?? [tsa.root],
      revocationHosts: options.revocationHosts ?? ["ocsp.timestamp.test", "crl.timestamp.test"],
      fetch: fetcher,
    }),
  };
}

timestampsContract("rfc3161", async () => (await served()).port);

const refusedWith = (pattern: RegExp) => (e: unknown) =>
  isPortError(e, "provider_error") && pattern.test((e as Error).message);

describe("rfc3161 timestamps", () => {
  it("posts a timestamp query to the address the profile lists, and names its host", async () => {
    const { port, seen } = await served();
    expect(port.authority).toBe("timestamp.example");
    await port.timestamp(new Uint8Array(32).fill(7));
    expect(seen[0]?.url).toBe("http://timestamp.example/tsa");
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.headers.get("content-type")).toBe("application/timestamp-query");
  });

  it("refuses a token from anyone but the authority the profile pins, as on a plain HTTP path", async () => {
    const elsewhere = (await fakeTimestampAuthority()).root;
    const spoofed = (await served({ anchors: () => [elsewhere] })).port;
    await expect(spoofed.timestamp(new Uint8Array(32).fill(1))).rejects.toSatisfy(
      refusedWith(/does not chain/),
    );
  });

  it("answers timeout when the authority does not answer within the limit", async () => {
    const tsa = await fakeTimestampAuthority();
    const stalled = ((_: URL, init: RequestInit) =>
      new Promise((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
      )) as unknown as typeof fetch;
    const port = rfc3161Timestamps({
      url: "http://timestamp.example/tsa",
      anchors: [tsa.root],
      timeoutMs: 100,
      fetch: stalled,
    });
    await expect(port.timestamp(new Uint8Array(32))).rejects.toSatisfy(
      (e) =>
        isPortError(e, "timeout") &&
        (e as Error).message === "The timestamp authority did not answer within 100 ms.",
    );
  });

  it("refuses a status other than 2xx and an answer that is not a timestamp", async () => {
    const failing = (await served({ answer: () => new Response("no", { status: 503 }) })).port;
    await expect(failing.timestamp(new Uint8Array(32))).rejects.toSatisfy(refusedWith(/503/));
    const big = (await served({ answer: () => new Response(new Uint8Array(300 * 1024)) })).port;
    await expect(big.timestamp(new Uint8Array(32))).rejects.toSatisfy(refusedWith(/over 262 KB/));
    const garbled = (await served({ answer: () => new Response("not der") })).port;
    await expect(garbled.timestamp(new Uint8Array(32))).rejects.toSatisfy((e) =>
      isPortError(e, "provider_error"),
    );
  });
});

describe("rfc3161 validation data (PAdES B-LT)", () => {
  it("posts an OCSP request for each certificate below the anchor to the responder it names", async () => {
    const { port, seen } = await served();
    const stamped = await port.timestamp(new Uint8Array(32).fill(2));
    const data = await port.validationData(stamped.chain);
    expect(data.ocsps).toHaveLength(2);
    const asked = seen.filter((r) => r.url === "http://ocsp.timestamp.test/");
    expect(asked.map((r) => r.headers.get("content-type"))).toEqual([
      "application/ocsp-request",
      "application/ocsp-request",
    ]);
  });

  it("refuses a revoked certificate, and an address at a host the profile does not list", async () => {
    const revoked = await served({ ocsp: { status: "revoked" } });
    const chain = (await revoked.port.timestamp(new Uint8Array(32).fill(3))).chain;
    await expect(revoked.port.validationData(chain)).rejects.toSatisfy(refusedWith(/revoked/));
    const unlisted = await served({ revocationHosts: [] });
    const again = (await unlisted.port.timestamp(new Uint8Array(32).fill(3))).chain;
    await expect(unlisted.port.validationData(again)).rejects.toSatisfy(
      refusedWith(/host the profile does not list: ocsp\.timestamp\.test/),
    );
  });

  it("reads the CRL where a certificate names no OCSP responder, and refuses one listing it", async () => {
    const authority = { signer: { ocsp: undefined } };
    const { port } = await served({ authority });
    const chain = (await port.timestamp(new Uint8Array(32).fill(4))).chain;
    const data = await port.validationData(chain);
    expect([data.crls.length, data.ocsps.length]).toEqual([1, 1]);
    const listed = await served({ authority, revoked: (tsa) => [tsa.pki.signer] });
    const listedChain = (await listed.port.timestamp(new Uint8Array(32).fill(4))).chain;
    await expect(listed.port.validationData(listedChain)).rejects.toSatisfy(refusedWith(/revoked/));
  });

  it("passes over a revocation address that is no URL, and refuses a certificate with none usable", async () => {
    const broken = await served({ authority: { signer: { ocsp: "http://a b/x" } } });
    const chain = (await broken.port.timestamp(new Uint8Array(32).fill(5))).chain;
    expect((await broken.port.validationData(chain)).crls).toHaveLength(1);
    const none = await served({
      authority: { signer: { ocsp: "http://a b/x", crl: "https://[bad/x" } },
    });
    const bare = (await none.port.timestamp(new Uint8Array(32).fill(5))).chain;
    await expect(none.port.validationData(bare)).rejects.toSatisfy(
      refusedWith(/names no OCSP responder or CRL/),
    );
  });
});
