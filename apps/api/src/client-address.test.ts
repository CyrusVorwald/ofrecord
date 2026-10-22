import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { clientAddress } from "./client-address.ts";

/** The client address a limit per address reads (wave 7, OWN-2; docs/security.md). */
describe("a request's client address", () => {
  const app = (hops: number) => {
    const a = new Hono();
    a.get("/", (c) => c.text(clientAddress(c, hops)));
    return a;
  };
  const read = async (hops: number, forwarded?: string) =>
    (
      await app(hops).request("/", {
        headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded },
      })
    ).text();

  it("reads the address the nearest proxy wrote, never what a client put on the left", async () => {
    expect(await read(1, "6.6.6.6, 203.0.113.9")).toBe("203.0.113.9");
    expect(await read(2, "6.6.6.6, 203.0.113.9, 10.0.0.2")).toBe("203.0.113.9");
  });

  it("ignores the header with no proxy in front, or too few addresses, and falls back to the socket", async () => {
    // A request with no socket, as a test's, is "unknown", one limit for all such.
    expect(await read(0, "6.6.6.6")).toBe("unknown");
    expect(await read(3, "203.0.113.9")).toBe("unknown");
    expect(await read(1)).toBe("unknown");
  });
});
