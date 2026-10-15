import { isPortError } from "@ofrecord/ports";
import { fakeTimestampAuthority, timestampsContract } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { rfc3161Timestamps } from "./rfc3161.ts";

/** The fake authority behind a fetch, as an authority answers over HTTP. */
async function served(
  answer?: (request: Uint8Array) => Response,
  anchors?: (tsa: Awaited<ReturnType<typeof fakeTimestampAuthority>>) => Uint8Array[],
) {
  const tsa = await fakeTimestampAuthority();
  const seen: Request[] = [];
  const fetcher = (async (url: URL, init: RequestInit) => {
    const request = new Request(url, init);
    seen.push(request.clone());
    const body = new Uint8Array(await request.arrayBuffer());
    return (
      answer?.(body) ??
      new Response(Buffer.from(tsa.respond(body)), {
        headers: { "content-type": "application/timestamp-reply" },
      })
    );
  }) as unknown as typeof fetch;
  return {
    seen,
    port: rfc3161Timestamps({
      url: "http://timestamp.example/tsa",
      anchors: anchors?.(tsa) ?? [tsa.root],
      fetch: fetcher,
    }),
  };
}

timestampsContract("rfc3161", async () => (await served()).port);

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
    const spoofed = (await served(undefined, () => [elsewhere])).port;
    await expect(spoofed.timestamp(new Uint8Array(32).fill(1))).rejects.toSatisfy(
      (e) => isPortError(e, "provider_error") && /does not chain/.test((e as Error).message),
    );
  });

  it("refuses a status other than 2xx and an answer that is not a timestamp", async () => {
    const failing = (await served(() => new Response("no", { status: 503 }))).port;
    await expect(failing.timestamp(new Uint8Array(32))).rejects.toSatisfy(
      (e) => isPortError(e, "provider_error") && /503/.test((e as Error).message),
    );
    const garbled = (await served(() => new Response("not der"))).port;
    await expect(garbled.timestamp(new Uint8Array(32))).rejects.toSatisfy((e) =>
      isPortError(e, "provider_error"),
    );
  });
});
