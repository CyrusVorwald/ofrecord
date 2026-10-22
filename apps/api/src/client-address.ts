import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

/**
 * The address a request came from, for a limit per address (wave 7, OWN-2): with `hops` proxies in
 * front, the address that many from the right of `X-Forwarded-For`, which the nearest proxy wrote,
 * so what a client put on the left is never read; with none, or too few addresses, the socket's
 * own peer. "unknown" when neither says, which then shares one limit.
 */
export function clientAddress(c: Context, hops: number): string {
  if (hops > 0) {
    const forwarded = (c.req.header("x-forwarded-for") ?? "")
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean);
    const address = forwarded[forwarded.length - hops];
    if (address) return address;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    // A request not served by Node's server (a test's `app.request`) has no socket.
    return "unknown";
  }
}
