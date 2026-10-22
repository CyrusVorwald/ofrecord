import { describe, expect, it } from "vitest";
import { refreshing, roleCredentials } from "./credentials.ts";

/**
 * Credentials that end: read from the container's or instance's role as the AWS SDK's default
 * chain reads them, and read again before they end.
 */
const role = (key: string, expiration: string) => ({
  AccessKeyId: key,
  SecretAccessKey: `secret-${key}`,
  Token: `token-${key}`,
  Expiration: expiration,
});

describe("ses credentials", () => {
  it("reads the container's role from the endpoint the environment names, with its authorization", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), ...(init ? { init } : {}) });
      return Response.json(role("ECS", "2026-10-12T13:00:00Z"));
    }) as typeof fetch;
    const relative = roleCredentials({
      env: { AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/credentials/abc" },
      fetch: fake,
    });
    expect(await relative()).toEqual({
      accessKeyId: "ECS",
      secretAccessKey: "secret-ECS",
      sessionToken: "token-ECS",
      expiration: new Date("2026-10-12T13:00:00Z"),
    });
    expect(calls[0]?.url).toBe("http://169.254.170.2/v2/credentials/abc");
    await roleCredentials({
      env: {
        AWS_CONTAINER_CREDENTIALS_FULL_URI: "http://169.254.170.23/v1/credentials",
        AWS_CONTAINER_AUTHORIZATION_TOKEN: "pod-token",
      },
      fetch: fake,
    })();
    expect(calls[1]).toMatchObject({
      url: "http://169.254.170.23/v1/credentials",
      init: { headers: { authorization: "pod-token" } },
    });
  });

  it("reads the instance's role through IMDSv2 when no container endpoint is named", async () => {
    const fake = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/latest/api/token") && init?.method === "PUT") return new Response("imds");
      const token = ((init?.headers ?? {}) as Record<string, string>)["x-aws-ec2-metadata-token"];
      if (token !== "imds") return new Response("", { status: 401 });
      if (u.endsWith("/security-credentials/")) return new Response("ofrecord-role\n");
      if (u.endsWith("/security-credentials/ofrecord-role"))
        return Response.json(role("EC2", "2026-10-12T18:00:00Z"));
      return new Response("", { status: 404 });
    }) as typeof fetch;
    expect(await roleCredentials({ env: {}, fetch: fake })()).toMatchObject({
      accessKeyId: "EC2",
      sessionToken: "token-EC2",
    });
  });

  it("reads again beside the call five minutes before they end, and waits in the last minute", async () => {
    let now = new Date("2026-10-12T12:00:00Z");
    let n = 0;
    let failing = false;
    const source = async () => {
      if (failing) throw new Error("away");
      n += 1;
      return {
        accessKeyId: `K${n}`,
        secretAccessKey: "s",
        expiration: new Date(now.getTime() + 60 * 60_000),
      };
    };
    const credentials = refreshing(source, () => now);
    const tick = () => new Promise((done) => setTimeout(done, 0));
    expect((await credentials()).accessKeyId).toBe("K1");
    now = new Date("2026-10-12T12:50:00Z");
    expect((await credentials()).accessKeyId).toBe("K1");
    now = new Date("2026-10-12T12:56:00Z");
    expect((await credentials()).accessKeyId).toBe("K1");
    await tick();
    expect((await credentials()).accessKeyId).toBe("K2");
    // The role cannot be read, but K2 serves until a minute before 13:56.
    failing = true;
    now = new Date("2026-10-12T13:52:00Z");
    expect((await credentials()).accessKeyId).toBe("K2");
    await tick();
    expect((await credentials()).accessKeyId).toBe("K2");
    now = new Date("2026-10-12T13:55:30Z");
    await expect(credentials()).rejects.toThrow("away");
  });

  it("names the endpoint that could not be read, and a time limit as timeout", async () => {
    const down = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    const env = { AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/credentials/abc" };
    await expect(roleCredentials({ env, fetch: down })()).rejects.toMatchObject({
      code: "provider_error",
      message: "The mail service's credentials could not be read: 169.254.170.2 answered 500.",
    });
    const stalled = ((_: string, init: RequestInit) =>
      new Promise((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
      )) as unknown as typeof fetch;
    await expect(roleCredentials({ env, fetch: stalled })()).rejects.toMatchObject({
      code: "timeout",
    });
  });
});
