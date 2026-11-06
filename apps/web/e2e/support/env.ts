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

/**
 * The Organization the dev seed creates, which CI and the browser tests' database make before a
 * run: the Slack and Teams specs sign in to it, since the fakes serve one workspace and one tenant
 * in the deployment. Every other test signs in to its worker's own (`organization`, fixtures.ts).
 */
export const sharedOrganizationSlug = () => process.env.OFRECORD_ORGANIZATION ?? "example";
