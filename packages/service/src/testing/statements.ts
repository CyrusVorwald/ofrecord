import type { Harness } from "./harness.ts";

/** One statement a pool's client ran: its text and its parameters. */
export interface Statement {
  text: string;
  values: unknown[];
}

/** Per pool, whether its statements are being recorded and those so far. */
const counters = new WeakMap<object, { counting: boolean; statements: Statement[] }>();

/** A `query` call's statement: `(text, values)` or a config with `text` and `values`. */
const statementOf = (args: unknown[]): Statement => {
  const [first, second] = args;
  if (typeof first === "string")
    return { text: first, values: Array.isArray(second) ? second : [] };
  const config = (first ?? {}) as { text?: unknown; values?: unknown };
  return {
    text: String(config.text ?? ""),
    values: Array.isArray(config.values) ? config.values : Array.isArray(second) ? second : [],
  };
};

/**
 * The statements the harness's pool runs while `fn` runs, as Django's `assertNumQueries` captures
 * them: every `query` of a client the pool hands out, from the first call on.
 */
export async function statementsRunBy(
  h: Pick<Harness, "db">,
  fn: () => Promise<unknown>,
): Promise<Statement[]> {
  const pool = h.db.$client;
  let counter = counters.get(pool);
  if (!counter) {
    const watching = { counting: false, statements: [] as Statement[] };
    counter = watching;
    counters.set(pool, watching);
    const watched = new WeakSet<object>();
    pool.on("acquire", (client) => {
      if (watched.has(client)) return;
      watched.add(client);
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      (client as { query: unknown }).query = (...args: unknown[]) => {
        if (watching.counting) watching.statements.push(statementOf(args));
        return query(...args);
      };
    });
  }
  counter.statements = [];
  counter.counting = true;
  try {
    await fn();
  } finally {
    counter.counting = false;
  }
  return counter.statements;
}

/** The texts of the statements the harness's pool runs while `fn` runs (see `statementsRunBy`). */
export async function statementTextsOf(
  h: Pick<Harness, "db">,
  fn: () => Promise<unknown>,
): Promise<string[]> {
  return (await statementsRunBy(h, fn)).map((s) => s.text);
}

/** How many statements the harness's pool runs while `fn` runs (see `statementsRunBy`). */
export async function statementsOf(
  h: Pick<Harness, "db">,
  fn: () => Promise<unknown>,
): Promise<number> {
  return (await statementsRunBy(h, fn)).length;
}
