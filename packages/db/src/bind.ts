import { type Session, sessionSettings } from "./session.ts";

/** The time limits a transaction runs under, in milliseconds; 0 turns one off. */
interface TimeLimits {
  lockTimeoutMs: number;
  statementTimeoutMs: number;
  idleInTransactionMs: number;
}

/** The three time limits, by the Postgres setting each is. */
const timeSettings = (limits: TimeLimits): [string, string][] => [
  ["lock_timeout", String(limits.lockTimeoutMs)],
  ["statement_timeout", String(limits.statementTimeoutMs)],
  ["idle_in_transaction_session_timeout", String(limits.idleInTransactionMs)],
];

/**
 * Binds `session` transaction-locally on `client`, which must be inside a transaction: the role
 * (none when `role` is null), every setting of `session.ts`, and the pool's time `limits` when given
 * (runtime R3-4), in one statement. `withSession` and
 * the schema suite both run this, so the suite proves the policies under the binding production
 * uses.
 */
export async function bindSession(
  client: { query(text: string, values: unknown[]): Promise<unknown> },
  session: Session,
  role: string | null = "ofrecord_app",
  limits?: TimeLimits,
): Promise<void> {
  const settings = [
    ...(role ? [["role", role] as const] : []),
    ...sessionSettings(session),
    ...(limits ? timeSettings(limits) : []),
  ];
  await client.query(
    "SELECT set_config(n, v, true) FROM unnest($1::text[], $2::text[]) AS s(n, v)",
    [settings.map(([n]) => n), settings.map(([, v]) => v)],
  );
}
