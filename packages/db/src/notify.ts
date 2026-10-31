import { Client, escapeIdentifier } from "pg";

/**
 * One dedicated connection that listens on a Postgres channel and hands every payload to
 * `onMessage`. A pooled connection cannot hold LISTEN, so this opens its own and reconnects with
 * a growing delay when it drops; `close` ends it for good.
 *
 * A connection can die without a word: a NAT or firewall forgets an idle flow, or a failover
 * leaves the socket open, and a listener sends nothing while nothing is committed. TCP keep-alive
 * starts after 10 s instead of the OS's two hours, but over a Unix socket (Cloud Run's way to Cloud
 * SQL) it does nothing, so the listener also asks `SELECT 1` every `probeMs`: a failure, or no answer
 * in `answerMs`, counts as lost, its socket is destroyed (pg's own end would wait for an answer that
 * never comes), and it reconnects (runtime R3-5).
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
  /**
   * Called once LISTEN holds again on a connection that replaced a lost one: notifications sent
   * while none listened are gone, so the caller catches up.
   */
  onReconnect?: (() => void) | undefined;
  /** Names the connection in `pg_stat_activity`, so a test can end it. */
  applicationName?: string | undefined;
  /** How often the connection is asked to answer, 30 s; and how long it has to, 10 s. */
  probeMs?: number | undefined;
  answerMs?: number | undefined;
}

/** How long `close` waits for the server to answer its goodbye before destroying the socket. */
const CLOSE_MS = 1_000;

/** The connection said nothing in time, so it is treated as lost. */
export class ListenerSilent extends Error {
  constructor(ms: number) {
    super(`The listener's connection did not answer in ${ms / 1000} s; reconnecting.`);
  }
}

export function listen({
  connectionString,
  channel,
  onMessage,
  onError = () => {},
  onReconnect = () => {},
  applicationName,
  probeMs = 30_000,
  answerMs = 10_000,
}: ListenOptions): Listener {
  let client: Client | undefined;
  let closed = false;
  let attempt = 0;
  let timer: NodeJS.Timeout | undefined;
  let probe: NodeJS.Timeout | undefined;
  /** Whether a connection has listened before, so the next one to listen is a reconnect. */
  let listened = false;

  /** Asks `current` to answer; a failure or silence ends it and reconnects. */
  const ask = (current: Client) => {
    probe = setTimeout(async () => {
      let silence: NodeJS.Timeout | undefined;
      const silent = new Promise<"silent">((done) => {
        silence = setTimeout(() => done("silent"), answerMs);
      });
      const answered = current.query("SELECT 1").then(
        () => "answered" as const,
        (error: unknown) => error,
      );
      const outcome = await Promise.race([answered, silent]);
      clearTimeout(silence);
      if (client !== current) return;
      if (outcome === "answered") return ask(current);
      onError(outcome === "silent" ? new ListenerSilent(answerMs) : outcome);
      retry();
      current.connection.stream.destroy();
    }, probeMs);
  };

  const connect = async () => {
    if (closed) return;
    const next = new Client({
      connectionString,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      connectionTimeoutMillis: 10_000,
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
      if (client !== next) return;
      attempt = 0;
      ask(next);
      if (listened) {
        try {
          onReconnect();
        } catch (error) {
          onError(error);
        }
      }
      listened = true;
    } catch (error) {
      onError(error);
      retry();
    }
  };

  const retry = () => {
    clearTimeout(probe);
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
      clearTimeout(probe);
      const current = client;
      client = undefined;
      if (!current) return;
      // pg's end waits for the server to answer, which a silent connection never does: a shutdown
      // must not wait for its own backstop, so the socket is destroyed after a second.
      let late: NodeJS.Timeout | undefined;
      const ended = current.end().then(
        () => true,
        () => true,
      );
      const timedOut = new Promise<false>((done) => {
        late = setTimeout(() => done(false), CLOSE_MS);
      });
      const done = await Promise.race([ended, timedOut]);
      clearTimeout(late);
      if (!done) current.connection.stream.destroy();
    },
  };
}
