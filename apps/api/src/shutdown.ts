/** What `stopServer` needs of Node's HTTP server. */
interface Closable {
  close(callback: (error?: Error) => void): unknown;
  closeIdleConnections(): void;
  closeAllConnections(): void;
}

/** How often a stopping server closes the keep-alive connections that have gone idle. */
const IDLE_SWEEP_MS = 100;

/**
 * Stops the server taking connections and answers once every connection has closed (quality api
 * A-5). A request still running is let finish: its connection is closed once it goes idle, swept
 * every 100 ms, so a keep-alive socket that was busy when the stop began is not held for its 65 s,
 * and the pool is not ended under a live handler. Only at `forceAfterMs` is every connection cut,
 * a request still running then included, so the process ends inside its exit timer.
 */
export function stopServer(server: Closable, forceAfterMs: number): Promise<void> {
  return new Promise<void>((done, failed) => {
    const sweep = setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS);
    const force = setTimeout(() => server.closeAllConnections(), forceAfterMs);
    server.close((error) => {
      clearInterval(sweep);
      clearTimeout(force);
      if (error) failed(error);
      else done();
    });
  });
}
