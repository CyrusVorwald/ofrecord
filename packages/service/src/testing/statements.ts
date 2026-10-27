import type { Harness } from "./harness.ts";

/** Per pool, whether its statements are being counted and how many so far. */
const counters = new WeakMap<object, { counting: boolean; statements: number }>();

/**
 * The statements the harness's pool runs while `fn` runs, as Django's `assertNumQueries` counts
 * them: every `query` of a client the pool hands out, from the first call on.
 */
export async function statementsOf(
  h: Pick<Harness, "db">,
  fn: () => Promise<unknown>,
): Promise<number> {
  const pool = h.db.$client;
  let counter = counters.get(pool);
  if (!counter) {
    const watching = { counting: false, statements: 0 };
    counter = watching;
    counters.set(pool, watching);
    const watched = new WeakSet<object>();
    pool.on("acquire", (client) => {
      if (watched.has(client)) return;
      watched.add(client);
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      (client as { query: unknown }).query = (...args: unknown[]) => {
        if (watching.counting) watching.statements += 1;
        return query(...args);
      };
    });
  }
  counter.statements = 0;
  counter.counting = true;
  try {
    await fn();
  } finally {
    counter.counting = false;
  }
  return counter.statements;
}
