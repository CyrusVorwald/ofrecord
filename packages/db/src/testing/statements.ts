import { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Db, Tx } from "../index.ts";

/**
 * Statement recorders for tests that bound how many statements a read or a job runs: one over a
 * transaction a handler is given, one over the database, so the context's own statements count too.
 */

/** The transaction, recording the text of each statement it runs into `statements`. */
export function recordStatements(tx: Tx, statements: string[]): Tx {
  const dialect = new PgDialect();
  return new Proxy(tx, {
    get(target, property, receiver) {
      if (property !== "execute") return Reflect.get(target, property, receiver);
      return (query: Parameters<Tx["execute"]>[0]) => {
        if (query instanceof SQL) statements.push(dialect.sqlToQuery(query).sql);
        return target.execute(query);
      };
    },
  });
}

/** `target`'s member, a method bound to it, so a proxy passes on what it does not change. */
const member = (target: object, property: string | symbol) => {
  const value = Reflect.get(target, property);
  return typeof value === "function" ? value.bind(target) : value;
};

/**
 * The database with each transaction's statements recorded, the context's own as well as a
 * handler's: every statement a client checked out of its pool runs, as `withSession` holds one.
 */
export const recordingDb = (db: Db, statements: string[]): Db => {
  const pool = new Proxy(db.$client, {
    get(target, property) {
      if (property !== "connect") return member(target, property);
      return async () => {
        const client = await target.connect();
        return new Proxy(client, {
          get(held, name) {
            if (name !== "query") return member(held, name);
            return (query: string | { text: string }, ...rest: unknown[]) => {
              statements.push(typeof query === "string" ? query : query.text);
              return (held.query as (...args: unknown[]) => unknown)(query, ...rest);
            };
          },
        });
      };
    },
  });
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === "$client" ? pool : Reflect.get(target, property, receiver),
  });
};
