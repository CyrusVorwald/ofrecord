/**
 * A test that needs a running service reads its variable here: absent locally, the suite skips;
 * absent in CI, the suite fails, the same rule `DATABASE_URL` follows in `packages/db`.
 */
export function requireService(variable: string): string | undefined {
  const value = process.env[variable];
  if (value) return value;
  if (process.env.CI) throw new Error(`${variable} is required in CI`);
  return undefined;
}
