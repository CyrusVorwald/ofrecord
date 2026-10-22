import { type Session, sessionSettings } from "./session.ts";

/**
 * Binds `session` transaction-locally on `client`, which must be inside a transaction: the role
 * (none when `role` is null) and every setting of `session.ts` in one statement. `withSession` and
 * the schema suite both run this, so the suite proves the policies under the binding production
 * uses.
 */
export async function bindSession(
  client: { query(text: string, values: unknown[]): Promise<unknown> },
  session: Session,
  role: string | null = "ofrecord_app",
): Promise<void> {
  const settings = [...(role ? [["role", role] as const] : []), ...sessionSettings(session)];
  await client.query(
    "SELECT set_config(n, v, true) FROM unnest($1::text[], $2::text[]) AS s(n, v)",
    [settings.map(([n]) => n), settings.map(([, v]) => v)],
  );
}
