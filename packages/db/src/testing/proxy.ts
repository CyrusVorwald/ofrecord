import { createConnection, createServer, type Server, type Socket } from "node:net";

/**
 * A TCP proxy in front of Postgres that a test can make go silent, as a NAT or firewall that
 * forgets a flow does: `pause` stops reading from both sides of every open pair, so the kernel still
 * acknowledges and nothing is reset, while new connections pass; `refuse` turns new ones away, and
 * `admit` lets them through again (runtime R3-5).
 */
export interface PausableProxy {
  /** `connectionString` with its host and port replaced by the proxy's. */
  url: string;
  pause(): void;
  refuse(): void;
  admit(): void;
  close(): Promise<void>;
}

export async function startProxy(connectionString: string): Promise<PausableProxy> {
  const target = new URL(connectionString);
  const pairs = new Set<[Socket, Socket]>();
  let refusing = false;
  const server: Server = createServer((inbound) => {
    if (refusing) {
      inbound.destroy();
      return;
    }
    const outbound = createConnection({
      host: target.hostname,
      port: Number(target.port || 5432),
    });
    const pair: [Socket, Socket] = [inbound, outbound];
    pairs.add(pair);
    inbound.pipe(outbound);
    outbound.pipe(inbound);
    const drop = () => {
      pairs.delete(pair);
      inbound.destroy();
      outbound.destroy();
    };
    inbound.on("error", drop).on("close", drop);
    outbound.on("error", drop).on("close", drop);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const url = new URL(connectionString);
  url.hostname = "127.0.0.1";
  url.port = String(typeof address === "object" && address ? address.port : 0);
  return {
    url: url.toString(),
    pause() {
      for (const [inbound, outbound] of pairs) {
        inbound.unpipe(outbound);
        outbound.unpipe(inbound);
        inbound.pause();
        outbound.pause();
      }
    },
    refuse() {
      refusing = true;
    },
    admit() {
      refusing = false;
    },
    async close() {
      for (const [inbound, outbound] of pairs) {
        inbound.destroy();
        outbound.destroy();
      }
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
