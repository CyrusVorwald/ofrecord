import type { Harness } from "./harness.ts";

/** Per pool, whether its statements are being recorded and their texts so far. */
const counters = new WeakMap<object, { counting: boolean; texts: string[] }>();

/** The text of a `query` call's first argument, a string or a config with `text`. */
const textOf = (arg: unknown) =>
  typeof arg === "string" ? arg : String((arg as { text?: unknown } | null)?.text ?? "");

/**
 * The texts of the statements the harness's pool runs while `fn` runs, as Django's
 * `assertNumQueries` captures them: every `query` of a client the pool hands out, from the first
 * call on.
 */
export async function statementTextsOf(
  h: Pick<Harness, "db">,
  fn: () => Promise<unknown>,
): Promise<string[]> {
  const pool = h.db.$client;
  let counter = counters.get(pool);
  if (!counter) {
    const watching = { counting: false, texts: [] as string[] };
    counter = watching;
    counters.set(pool, watching);
    const watched = new WeakSet<object>();
    pool.on("acquire", (client) => {
      if (watched.has(client)) return;
      watched.add(client);
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      (client as { query: unknown }).query = (...args: unknown[]) => {
        if (watching.counting) watching.texts.push(textOf(args[0]));
        return query(...args);
      };
    });
  }
  counter.texts = [];
  counter.counting = true;
  try {
    await fn();
  } finally {
    counter.counting = false;
  }
  return counter.texts;
}

/** How many statements the harness's pool runs while `fn` runs (see `statementTextsOf`). */
export async function statementsOf(
  h: Pick<Harness, "db">,
  fn: () => Promise<unknown>,
): Promise<number> {
  return (await statementTextsOf(h, fn)).length;
}
