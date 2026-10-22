import { readFile } from "node:fs/promises";
import { heldToken, isPortError, PortError, vendorClient } from "@ofrecord/ports";
import type { AwsCredentials } from "./sigv4.ts";

/**
 * Credentials that end, and where they come from when no key is stored: the role of the container
 * or instance the process runs in, read as the AWS SDK's default chain reads it
 * (https://docs.aws.amazon.com/sdkref/latest/guide/feature-container-credentials.html and
 * https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instancedata-data-retrieval.html): the ECS
 * task role or EKS Pod Identity through the container endpoint, else the instance profile through
 * IMDSv2. Each answer carries its `Expiration`, and `refreshing` reads again before it, as the
 * AWS SDK does: beside the call in the last five minutes, and with the call waiting in the last one.
 */
interface TimedCredentials extends AwsCredentials {
  expiration?: Date;
}

export type CredentialSource = () => Promise<TimedCredentials>;

/** Read again beside the call this long before they end, as the AWS SDK refreshes five minutes ahead. */
const ADVISORY_MS = 5 * 60 * 1000;
/** Held credentials no longer serve this long before they end. */
const MANDATORY_MS = 60 * 1000;
const TIMEOUT_MS = 2000;
/** ECS's own credentials endpoint, which a relative URI is read from. */
const ECS_HOST = "http://169.254.170.2";
const IMDS = "http://169.254.169.254";

const unavailable = (why: string, cause?: unknown) =>
  new PortError(
    isPortError(cause, "timeout") ? "timeout" : "provider_error",
    `The mail service's credentials could not be read: ${why}`,
    { cause },
  );

/** The AWS JSON shape both endpoints answer with. */
function parsed(body: unknown): TimedCredentials {
  const b = body as Record<string, unknown> | null;
  const accessKeyId = b?.AccessKeyId;
  const secretAccessKey = b?.SecretAccessKey;
  if (typeof accessKeyId !== "string" || typeof secretAccessKey !== "string")
    throw unavailable("the role answered no key.");
  const expiration = typeof b?.Expiration === "string" ? new Date(b.Expiration) : undefined;
  return {
    accessKeyId,
    secretAccessKey,
    ...(typeof b?.Token === "string" ? { sessionToken: b.Token } : {}),
    ...(expiration && !Number.isNaN(expiration.getTime()) ? { expiration } : {}),
  };
}

/** One read of a credential endpoint, its failure the mail service's credentials unavailable. */
async function asked(fetchFn: typeof fetch, url: string, init: RequestInit = {}) {
  const host = new URL(url).host;
  const endpoint = vendorClient({
    who: host,
    timeoutMs: TIMEOUT_MS,
    fetch: fetchFn,
    refusal: () => "provider_error",
  });
  return endpoint.ok(url, init).catch((cause: unknown) => {
    const what = isPortError(cause) ? cause.message.replace(/^The /, "") : "could not be read.";
    throw unavailable(what, cause);
  });
}

/** The container endpoint's address and its authorization, when the environment names one. */
async function containerEndpoint(env: Record<string, string | undefined>) {
  const relative = env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI;
  const full = env.AWS_CONTAINER_CREDENTIALS_FULL_URI;
  const url = relative ? `${ECS_HOST}${relative}` : full;
  if (!url) return undefined;
  const tokenFile = env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE;
  const token = tokenFile
    ? (await readFile(tokenFile, "utf8")).trim()
    : env.AWS_CONTAINER_AUTHORIZATION_TOKEN;
  return { url, headers: token ? { authorization: token } : undefined };
}

/** The instance profile's credentials through IMDSv2: a session token, the role's name, its keys. */
async function instanceCredentials(fetchFn: typeof fetch): Promise<TimedCredentials> {
  const token = (
    await asked(fetchFn, `${IMDS}/latest/api/token`, {
      method: "PUT",
      headers: { "x-aws-ec2-metadata-token-ttl-seconds": "21600" },
    })
  ).text();
  const headers = { "x-aws-ec2-metadata-token": token };
  const base = `${IMDS}/latest/meta-data/iam/security-credentials/`;
  const role = (await asked(fetchFn, base, { headers })).text().split("\n")[0]?.trim();
  if (!role) throw unavailable("the instance has no role.");
  return parsed((await asked(fetchFn, `${base}${role}`, { headers })).json());
}

/** The role the process runs as: the container's when the environment names its endpoint, else the instance's. */
export function roleCredentials(options: {
  env: Record<string, string | undefined>;
  fetch?: typeof fetch;
}): CredentialSource {
  const fetchFn = options.fetch ?? fetch;
  return async () => {
    const container = await containerEndpoint(options.env);
    if (!container) return instanceCredentials(fetchFn);
    const init = container.headers ? { headers: container.headers } : {};
    return parsed((await asked(fetchFn, container.url, init)).json());
  };
}

/** Credentials read once and held, read again before they end (`heldToken`). */
export function refreshing(
  source: CredentialSource,
  now: () => Date,
): () => Promise<AwsCredentials> {
  const held = heldToken(
    async () => {
      const read = await source();
      return { value: read, ...(read.expiration && { expiresAt: read.expiration.getTime() }) };
    },
    { advisoryMs: ADVISORY_MS, mandatoryMs: MANDATORY_MS, clock: { now } },
  );
  return held.get;
}
