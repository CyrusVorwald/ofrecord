import type { ContextGrant, DelegatedSignIn } from "@ofrecord/ports";
import {
  boundedFetch,
  type Clock,
  isJsonObject,
  type JsonObject,
  PortError,
} from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";
import { microsoftSignIn } from "./signin.ts";
import { graphTokens } from "./token.ts";

/**
 * Reads of Microsoft Graph for the context connectors (ADR 0014, section 7), on the cloud's own
 * Graph host and nowhere else: with a person's delegated token, or the app's own token in a tenant,
 * held per tenant and dropped once after a 401. Graph's refusals are told apart by status alone,
 * never echoing its message to a person.
 */
export interface GraphReaderOptions {
  cloud: TeamsCloud;
  appId: string;
  appSecret: string;
  clock: Clock;
}

const WHO = "Microsoft Graph";
const TIMEOUT_MS = 10_000;

const contextRefusal = ({ status }: { status: number }) => {
  const said = `${WHO} answered ${status}.`;
  if (status === 401) return new PortError("access_revoked", said, { cause: { status } });
  if (status === 403) return new PortError("forbidden", said, { cause: { status } });
  if (status === 404) return new PortError("not_found", said, { cause: { status } });
  if (status === 429) return new PortError("rate_limited", said, { cause: { status } });
  return new PortError("provider_error", said, { cause: { status } });
};

export type GraphToken = { bearer: string } | { tenantId: string };

export function graphReader(options: GraphReaderOptions) {
  const { cloud } = options;
  const root = `${cloud.graph}/v1.0/`;
  const appTokenFor = graphTokens(options);

  /** A path under `v1.0/`, or a whole link Graph gave (a next or delta link) on the same host. */
  const urlOf = (path: string) => {
    if (!/^https?:/.test(path)) return `${root}${path}`;
    if (!path.startsWith(root))
      throw new PortError("provider_error", `${WHO} gave a link to another host.`);
    return path;
  };

  async function send(
    token: GraphToken,
    path: string,
    prefer: string[],
    post?: unknown,
  ): Promise<JsonObject> {
    const bearer = "bearer" in token ? token.bearer : await appTokenFor(token.tenantId).get();
    const body = await boundedFetch(
      urlOf(path),
      {
        ...(post === undefined ? {} : { method: "POST", body: JSON.stringify(post) }),
        headers: {
          authorization: `Bearer ${bearer}`,
          ...(post === undefined ? {} : { "content-type": "application/json" }),
          ...(prefer.length ? { prefer: prefer.join(", ") } : {}),
        },
      },
      { who: WHO, timeoutMs: TIMEOUT_MS, refusal: contextRefusal, maxBytes: 40 * 1024 * 1024 },
    );
    const parsed: unknown = JSON.parse(body);
    if (!isJsonObject(parsed)) throw new PortError("provider_error", `${WHO} answered no object.`);
    return parsed;
  }

  /** One read; the app's token is asked for again once after a 401, as it may have been revoked. */
  async function get(token: GraphToken, path: string, prefer: string[] = []) {
    try {
      return await send(token, path, prefer);
    } catch (error) {
      const status = (error as { cause?: { status?: number } }).cause?.status;
      if (status !== 401 || "bearer" in token) throw error;
      appTokenFor(token.tenantId).drop();
      return send(token, path, prefer);
    }
  }

  /** A read Graph takes as a POST, such as a search; never a write. */
  const query = (token: GraphToken, path: string, body: unknown) => send(token, path, [], body);

  return { get, query };
}

export const listOf = (v: unknown): JsonObject[] =>
  Array.isArray(v) ? v.filter(isJsonObject) : [];

/**
 * The delegated scopes OfRecord reads as a person from Microsoft 365, read only, each asked only when
 * they first connect the app that needs it (static review N-scopes; Entra's incremental consent):
 * their mail and its calendar's events for Outlook, their chats and the channels they are in for
 * Teams, and the files they can open for SharePoint and OneDrive, as Graph's search asks for each
 * (https://learn.microsoft.com/en-us/graph/api/resources/search-api-overview). Each reads only what
 * the person can already read.
 */
const BASE_SCOPES = ["openid", "email", "offline_access"] as const;
const APP_SCOPES: Record<string, readonly string[]> = {
  outlook: ["Mail.Read", "Calendars.Read"],
  teams: ["Chat.Read", "ChannelMessage.Read.All"],
  sharepoint: ["Files.Read.All", "Sites.Read.All"],
  onedrive: ["Files.Read.All"],
};
const MICROSOFT_CONTEXT_SCOPES = [
  ...new Set([...BASE_SCOPES, ...Object.values(APP_SCOPES).flat()]),
];

/** The scopes a set of apps needs, with the sign-in's own. */
export const microsoftScopesFor = (apps: readonly string[]) => [
  ...new Set([...BASE_SCOPES, ...apps.flatMap((a) => APP_SCOPES[a] ?? [])]),
];

/** The apps a grant's scopes serve: each whose every scope it holds. */
export const microsoftAppsGranted = (scopes: readonly string[]) => {
  const held = new Set(scopes.map((s) => s.replace(/^https:\/\/[^/]+\//, "").toLowerCase()));
  return Object.entries(APP_SCOPES)
    .filter(([, needs]) => needs.every((n) => held.has(n.toLowerCase())))
    .map(([app]) => app);
};

/** A person's access token, their account, and their tenant. */
interface DelegatedAccess {
  bearer: string;
  account: string | null;
  tenantId: string | null;
}

/** A person's access tokens, held by the refresh token that got them until a minute before they end. */
function delegatedTokens(
  refresh: ReturnType<typeof microsoftSignIn>["refresh"],
  clock: Clock,
): (grant: ContextGrant) => Promise<DelegatedAccess> {
  const held = new Map<string, DelegatedAccess & { until: number }>();
  return async (grant) => {
    const now = clock.now().getTime();
    const found = held.get(grant.refreshToken);
    if (found && now < found.until) return found;
    const got = await refresh(grant.refreshToken);
    if (got.refreshToken !== grant.refreshToken) grant.rotated?.(got.refreshToken);
    const access = {
      bearer: got.accessToken,
      account: got.account,
      tenantId: got.tenantId,
      until: now + got.expiresInMs - 60_000,
    };
    if (held.size > 500) held.clear();
    held.set(got.refreshToken, access);
    return access;
  };
}

/** Graph, the person's sign-in, and their tokens, shared by every Microsoft context adapter. */
export interface MicrosoftContext {
  cloud: TeamsCloud;
  graph: ReturnType<typeof graphReader>;
  signIn: DelegatedSignIn;
  delegated: (grant: ContextGrant) => Promise<DelegatedAccess>;
}

export function microsoftContext(options: GraphReaderOptions): MicrosoftContext {
  const { refresh, ...signIn } = microsoftSignIn(options, MICROSOFT_CONTEXT_SCOPES);
  return {
    cloud: options.cloud,
    graph: graphReader(options),
    signIn: { ...signIn, scopesFor: microsoftScopesFor, appsGranted: microsoftAppsGranted },
    delegated: delegatedTokens(refresh, options.clock),
  };
}
