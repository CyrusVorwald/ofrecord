/**
 * The same rule as `requireService` in @ofrecord/ports/testing, which the web app may not import:
 * a test that needs a service reads its variable here, skips locally when it is unset, and fails in CI.
 */
export function requireService(name: string): string | undefined {
  const value = process.env[name];
  if (value) return value;
  if (process.env.CI) {
    throw new Error(`${name} must be set in CI; the end-to-end suite needs it.`);
  }
  return undefined;
}

/** The Organization the dev seed creates and the tests sign in to. */
export const organizationSlug = () => process.env.OFRECORD_ORGANIZATION ?? "example";
