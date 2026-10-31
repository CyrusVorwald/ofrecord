import { resolve } from "node:path";
import type { EmailAddress } from "@ofrecord/ports";
import { WORKER_CONCURRENCY } from "@ofrecord/service";
import { z } from "zod";

/** The checkout's root, which the relative directory settings resolve against. */
export const repoRoot = resolve(import.meta.dirname, "../../..");

/**
 * The fewest sessions the pool may hold (runtime R3-3): the jobs worker shares it, each of its
 * slots holding one client, with one more for a lease renewal and one for maintenance, and 2 left
 * for requests. A sizing floor, not a guarantee: renewals that line up, or an attempt cut off whose
 * transaction still runs, briefly take more, and the pool queues them.
 */
const POOL_FLOOR = WORKER_CONCURRENCY + 4;

const dir = z
  .string()
  .min(1)
  .transform((p) => resolve(repoRoot, p));

const devDefaults = {
  DATABASE_URL: "postgres://ofrecord:ofrecord@localhost:5432/ofrecord",
  OFRECORD_PUBLIC_URL: "http://localhost:3000",
  OFRECORD_ORGANIZATION: "example",
  OFRECORD_DATA_DIR: ".data",
  OFRECORD_DOCUMENTS_DIR: "dev/documents",
  OFRECORD_AUDIT_FILINGS_FILE: "dev/audit-filings.json",
  OIDC_ISSUER: "http://localhost:8080/realms/ofrecord",
  OIDC_CLIENT_ID: "ofrecord-web",
  MAILPIT_URL: "http://localhost:8025",
  EMAIL_FROM: "OfRecord <no-reply@ofrecord.local>",
} as const;

const port = z.coerce.number().int().min(1).max(65535);

/** Settings the adapters need, from the environment: docs/deployment-profiles.md, Environment. */
export const envSchema = z.object({
  /**
   * The profile file the loader reads (`apps/api/profiles/<name>.json`), or a path to one. No
   * profile has a default: the loader refuses to start when it is unset (`loadProfile`), so a
   * forgotten variable never runs a process with dev's allowances (owner, 2026-10-28; C-1).
   */
  OFRECORD_PROFILE: z.string().min(1).optional(),
  /** The HTTP listener's port, as a host or CI sets it; it wins over `API_PORT`. */
  PORT: port.optional(),
  /** The checkout's slot port in `.env` (tools/dev-slot.ts); 3001 when neither is set. */
  API_PORT: port.optional(),
  /** `production` serves the built web app in the same process. */
  NODE_ENV: z.enum(["development", "production", "test"]).optional(),
  /** Where `NODE_ENV=production` serves the built web app from; unset, `apps/web/dist`. */
  WEB_DIST: dir.optional(),
  DATABASE_URL: z.string().min(1),
  /**
   * How many database sessions this process's pool holds at most; the event listener holds one more
   * (docs/deployment-profiles.md, Database pool).
   */
  DATABASE_POOL_MAX: z.coerce
    .number()
    .int()
    .min(POOL_FLOOR, {
      message: `DATABASE_POOL_MAX must be at least ${POOL_FLOOR}: the jobs worker's ${WORKER_CONCURRENCY} slots, a lease renewal, a maintenance run, and 2 for requests.`,
    })
    .max(200)
    .default(10),
  /**
   * The dev profile's clock shift, `6h`, `-2d`, `90m` (docs/deployment-profiles.md, Clock), to watch
   * deadlines and reminders fall due; refused in every other profile.
   */
  OFRECORD_DEV_CLOCK_SHIFT: z.string().min(1).optional(),
  OFRECORD_PUBLIC_URL: z.url(),
  /** The build, answered in `OfRecord-Release` and by `get-meta`; the image sets it, and unset is `development`. */
  OFRECORD_RELEASE: z.string().min(1).default("development"),
  /** The Organization sign-in uses when the request names none: the one tree of a single-tree install. */
  OFRECORD_ORGANIZATION: z.string().min(1).optional(),
  OFRECORD_DATA_DIR: dir,
  OFRECORD_DOCUMENTS_DIR: dir,
  /** The `file` adapter's audit filings; read only when it is selected. */
  OFRECORD_AUDIT_FILINGS_FILE: dir.optional(),
  OIDC_ISSUER: z.url(),
  OIDC_CLIENT_ID: z.string().min(1),
  /**
   * How many entries the trusted proxies in front of this process append to `X-Forwarded-For`,
   * counted from the right, so a request's client address is the one they wrote and never one a
   * client sent (wave 7, OWN-2): 2 behind Google's external Application Load Balancer, which
   * appends the client's address and its own. Unset, the socket's own peer; a SaaS profile that
   * offers sign-up refuses to start without it (docs/deployment-profiles.md, Self-serve sign-up).
   */
  OFRECORD_PROXY_HOPS: z.coerce.number().int().min(0).max(5).optional(),
  /** A deployment's own throwaway mail domains, comma separated, refused beside the vendored list. */
  OFRECORD_BLOCKED_SIGNUP_DOMAINS: z
    .string()
    .transform((v) =>
      v
        .split(",")
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),
    )
    .optional(),
  /** Where a government address's sign-up (.gov, .mil, fed.us, a state's .us) is told to write for an assisted install; unset, the page names none. */
  OFRECORD_ASSISTED_INSTALL_EMAIL: z.email().optional(),
  MAILPIT_URL: z.url(),
  /**
   * The Chromium headless shell the PDF renderer runs. Unset means the one `playwright-core install`
   * placed in its cache; playwright-core never downloads a browser itself.
   */
  CHROMIUM_PATH: z.string().min(1).optional(),
  /** The `ses` adapter's AWS region (`us-gov-west-1` in GovCloud) and the SNS topic SES reports to. */
  SES_REGION: z
    .string()
    .regex(/^[a-z]{2}(-gov)?-[a-z]+-\d$/, "must be an AWS region")
    .optional(),
  SES_TOPIC_ARN: z.string().startsWith("arn:aws").optional(),
  /** The SES configuration set that publishes bounce, complaint, and reject events, if one does. */
  SES_CONFIGURATION_SET: z.string().min(1).optional(),
  /** SES's API, when not its own address (a test's). */
  SES_URL: z.url().optional(),
  /** The `endpoint` adapter's address for typed decisions (A); read only when it is selected. */
  MODEL_DECISIONS_URL: z.url().optional(),
  /**
   * The `endpoint` transcription adapter's WebSocket (wave 6), `wss:` outside dev; its key is
   * `speech-endpoint-key`, through the KMS port. Read only when it is selected.
   */
  SPEECH_ENDPOINT_URL: z.url({ protocol: /^wss?$/ }).optional(),
  /**
   * The Google Cloud project `google-stt` runs Speech-to-Text in (wave 6); its token is the
   * metadata server's, or in dev the secret `google-stt-token` when one is set.
   */
  GOOGLE_STT_PROJECT: z
    .string()
    .regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/)
    .optional(),
  /** The `claude` adapter's workload identity federation; read only when its entry names it. */
  ANTHROPIC_FEDERATION_RULE_ID: z.string().min(1).optional(),
  ANTHROPIC_ORGANIZATION_ID: z.string().min(1).optional(),
  ANTHROPIC_SERVICE_ACCOUNT_ID: z.string().min(1).optional(),
  ANTHROPIC_WORKSPACE_ID: z.string().min(1).optional(),
  /** The audience the metadata server's identity token is minted for, as the federation rule pins it. */
  ANTHROPIC_IDENTITY_AUDIENCE: z.string().min(1).optional(),
  /**
   * The Teams bot's Entra application id, and the tenant it is registered in (ADR 0014); read only
   * when the profile selects `teams`. Its secret is `teams-app-secret`, through the KMS port.
   */
  TEAMS_APP_ID: z.string().min(1).optional(),
  TEAMS_TENANT_ID: z.string().min(1).optional(),
  /**
   * The Slack app's id and OAuth client id (ADR 0014); read only when the profile selects `slack`.
   * Its client and signing secrets are `slack-client-secret` and `slack-signing-secret`, through
   * the KMS port.
   */
  SLACK_APP_ID: z.string().min(1).optional(),
  SLACK_CLIENT_ID: z.string().min(1).optional(),
  /**
   * The Google OAuth client people connect their Google calendar through, read only (wave 6,
   * slice C); read only when the profile selects the `google` calendar. Its secret is
   * `google-calendar-client-secret`, through the KMS port.
   */
  GOOGLE_CALENDAR_CLIENT_ID: z.string().min(1).optional(),
  EMAIL_FROM: z
    .string()
    .transform(parseEmailAddress)
    .refine((a) => z.email().safeParse(a.address).success, {
      message: "must be an address, or a name followed by an address in angle brackets",
    }),
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(
  source: Record<string, string | undefined>,
  { dev }: { dev: boolean },
): Env {
  // Empty strings mean unset, so a blank line in .env falls back to the default.
  const given = Object.fromEntries(
    Object.entries(source).filter(([, v]) => v !== undefined && v !== ""),
  );
  const result = envSchema.safeParse(dev ? { ...devDefaults, ...given } : given);
  if (result.success) return result.data;
  throw new Error(`Environment settings are not valid.\n${z.prettifyError(result.error)}`);
}

/** `Name <address>` or a bare address. */
export function parseEmailAddress(value: string): EmailAddress {
  const match = /^\s*(?:"?([^"<]*?)"?\s*)?<([^<>]+)>\s*$/.exec(value);
  if (match) {
    const name = (match[1] ?? "").trim();
    const address = (match[2] ?? "").trim();
    return name ? { address, name } : { address };
  }
  return { address: value.trim() };
}

/**
 * What the browser tests' database step reads (e2e-database.ts): the database Playwright's server
 * runs against, the slot's own it sits beside, and whether to make it again,
 * `OFRECORD_E2E_RESET=0` running it as it is.
 */
export const e2eSettings = () => ({
  databaseUrl: process.env.DATABASE_URL,
  /** The slot's own database, from `.env`, which Playwright names; unset in CI. */
  slotUrl: process.env.OFRECORD_E2E_SLOT_DATABASE_URL,
  reset: process.env.OFRECORD_E2E_RESET,
  env: process.env,
});
