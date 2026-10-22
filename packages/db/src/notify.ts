import { Client, escapeIdentifier } from "pg";

/**
 * One dedicated connection that listens on a Postgres channel and hands every payload to
 * `onMessage`. A pooled connection cannot hold LISTEN, so this opens its own and reconnects with
 * a growing delay when it drops; `close` ends it for good.
 */
export interface Listener {
  close(): Promise<void>;
}

export interface ListenOptions {
  connectionString: string;
  channel: string;
  onMessage: (payload: string) => void;
  /**
   * Each connection or query failure, after which the listener reconnects, and each error
   * `onMessage` threw, after which it goes on listening.
   */
  onError?: ((error: unknown) => void) | undefined;
  /** Names the connection in `pg_stat_activity`, so a test can end it. */
  applicationName?: string | undefined;
}

export function listen({
  connectionString,
  channel,
  onMessage,
  onError = () => {},
  applicationName,
}: ListenOptions): Listener {
  let client: Client | undefined;
  let closed = false;
  let attempt = 0;
  let timer: NodeJS.Timeout | undefined;

  const connect = async () => {
    if (closed) return;
    const next = new Client({
      connectionString,
      keepAlive: true,
      ...(applicationName ? { application_name: applicationName } : {}),
    });
    client = next;
    // A late signal from a connection already replaced must not tear down its successor.
    next.on("notification", (n) => {
      if (client !== next || n.payload === undefined) return;
      // pg calls this from its socket handler, where a throw would end the process.
      try {
        onMessage(n.payload);
      } catch (error) {
        onError(error);
      }
    });
    next.on("error", (error) => {
      if (client !== next) return;
      onError(error);
      retry();
    });
    next.on("end", () => {
      if (client === next) retry();
    });
    try {
      await next.connect();
      await next.query(`LISTEN ${escapeIdentifier(channel)}`);
      attempt = 0;
    } catch (error) {
      onError(error);
      retry();
    }
  };

  const retry = () => {
    if (closed || timer) return;
    const current = client;
    client = undefined;
    current?.end().catch(() => {});
    attempt += 1;
    const delay = Math.min(30_000, 500 * 2 ** Math.min(attempt, 6));
    timer = setTimeout(() => {
      timer = undefined;
      void connect();
    }, delay);
  };

  void connect();
  return {
    async close() {
      closed = true;
      if (timer) clearTimeout(timer);
      const current = client;
      client = undefined;
      await current?.end().catch(() => {});
    },
  };
}
