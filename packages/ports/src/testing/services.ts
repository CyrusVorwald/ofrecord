/**
 * A test that needs a running service reads its variable here: absent locally, the suite skips;
 * absent in CI, the suite fails. The database suites differ: `packages/db`'s global setup defaults
 * to the compose test cluster (`TEST_DATABASE_URL`) and fails when it cannot reach it.
 */
export function requireService(variable: string): string | undefined {
  const value = process.env[variable];
  if (value) return value;
  if (process.env.CI) throw new Error(`${variable} is required in CI`);
  return undefined;
}
