import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { stopServer } from "./shutdown.ts";

/** A server whose one route answers after `ms`, with keep-alive, as the API's is. */
async function slowServer(ms: number) {
  const server = createServer((_req, res) => {
    setTimeout(() => res.end("done"), ms);
  });
  server.keepAliveTimeout = 65_000;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

/** One GET on a keep-alive connection: its status and body, or the error that ended it. */
const get = (port: number) =>
  new Promise<{ status?: number; body?: string; error?: string }>((resolve) => {
    const asked = request(
      { port, host: "127.0.0.1", path: "/", agent: false, headers: { connection: "keep-alive" } },
      (res) => {
        let body = "";
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    asked.on("error", (error: NodeJS.ErrnoException) =>
      resolve({ error: error.code ?? "unknown" }),
    );
    asked.end();
  });

/** Quality api A-5 review: closing every connection at once reset requests still running. */
describe("stopping the server", () => {
  it("lets a request in flight finish, then closes its keep-alive connection", async () => {
    const { server, port } = await slowServer(300);
    const answered = get(port);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const started = Date.now();
    const stopped = stopServer(server, 15_000);
    expect(await answered).toEqual({ status: 200, body: "done" });
    await stopped;
    // Closed soon after the request ended, not after its 65 s keep-alive.
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("cuts a request still running at the deadline", async () => {
    const { server, port } = await slowServer(10_000);
    const answered = get(port);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await stopServer(server, 200);
    expect((await answered).error).toBe("ECONNRESET");
  });
});
