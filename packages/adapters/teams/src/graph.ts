import type { Answered, DelegatedSignIn, PortErrorCode, RefreshGrant } from "@ofrecord/ports";
import {
  type Clock,
  type HeldToken,
  heldToken,
  isJsonObject,
  type JsonObject,
  jsonAt,
  PortError,
  textOf,
  vendorClient,
} from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";
import { microsoftSignIn } from "./signin.ts";
import { graphTokens, withToken } from "./token.ts";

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

const WHO = "Microsoft Graph API";
const TIMEOUT_MS = 10_000;
/** A file's bytes, read as they stream: 25 MB at 1 MB/s with room to spare. */
const DOWNLOAD_TIMEOUT_MS = 60_000;

const CONTEXT_CODES: Record<number, PortErrorCode> = {
  401: "access_revoked",
  403: "forbidden",
  404: "not_found",
  429: "rate_limited",
};
const contextRefusal = ({ status }: Answered) => CONTEXT_CODES[status] ?? "provider_error";

/** Graph for the context connectors: a mailbox's or a channel's page may run to forty megabytes. */
const graph = vendorClient({
  who: WHO,
  timeoutMs: TIMEOUT_MS,
  maxBytes: 40 * 1024 * 1024,
  refusal: contextRefusal,
});

export type GraphToken = { bearer: string } | { tenantId: string };

export function graphReader(options: GraphReaderOptions) {
  const { cloud } = options;
  const root = `${cloud.graph}/v1.0/`;
  const appTokenFor = graphTokens(options);

  /** A path under `v1.0/`, or a whole link Graph gave (a next or delta link) on the same host. */
  const urlOf = (path: string) => {
    if (!/^https?:/.test(path)) return `${root}${path}`;
    if (!path.startsWith(root))
      throw new PortError("provider_error", `The ${WHO} gave a link to another host.`);
    return path;
  };

  async function send(
    bearer: string,
    path: string,
    prefer: string[],
    post?: unknown,
  ): Promise<JsonObject> {
    const answered = await graph.ok(urlOf(path), {
      ...(post === undefined ? {} : { method: "POST", body: JSON.stringify(post) }),
      headers: {
        authorization: `Bearer ${bearer}`,
        ...(post === undefined ? {} : { "content-type": "application/json" }),
        ...(prefer.length ? { prefer: prefer.join(", ") } : {}),
      },
    });
    return answered.json();
  }

  /** One read; the app's token is asked for again once after a 401, as it may have been revoked. */
  const get = (token: GraphToken, path: string, prefer: string[] = []) =>
    "bearer" in token
      ? send(token.bearer, path, prefer)
      : withToken(appTokenFor(token.tenantId), (bearer) => send(bearer, path, prefer));

  /** A read Graph takes as a POST, such as a search; never a write. */
  const query = async (token: GraphToken, path: string, body: unknown) =>
    send(
      "bearer" in token ? token.bearer : await appTokenFor(token.tenantId).get(),
      path,
      [],
      body,
    );

  /**
   * A file's raw bytes as a stream, capped at `maxBytes` and never held whole: an attachment's
   * `$value` (runtime audit R2-9). The app's token is asked for again once after a 401, as `get`.
   */
  const download = (token: GraphToken, path: string, maxBytes: number) => {
    const read = (bearer: string) =>
      graph
        .stream(
          urlOf(path),
          { headers: { authorization: `Bearer ${bearer}` } },
          {
            maxBytes,
            timeoutMs: DOWNLOAD_TIMEOUT_MS,
          },
        )
        .then((answered) => answered.body);
    return "bearer" in token ? read(token.bearer) : withToken(appTokenFor(token.tenantId), read);
  };

  return { get, query, download, root };
}

export const listOf = (v: unknown): JsonObject[] =>
  Array.isArray(v) ? v.filter(isJsonObject) : [];

/**
 * Every item of a Graph list from `first`, following `@odata.nextLink` for at most `max` pages, as
 * Graph pages every list it may cut; past the last page read, the rest is not read. A next link to
 * a host outside `root` (the cloud's `v1.0/`) is `provider_error`, never followed.
 */
export async function pages(
  get: (link: string) => Promise<JsonObject>,
  root: string,
  first: string,
  max: number,
): Promise<JsonObject[]> {
  const items: JsonObject[] = [];
  let link: string | undefined = first;
  for (let page = 0; link && page < max; page += 1) {
    const read = await get(link);
    items.push(...listOf(read.value));
    link = textOf(read["@odata.nextLink"]);
    if (link && !link.startsWith(root))
      throw new PortError("provider_error", `The ${WHO} gave a link to another host.`);
  }
  return items;
}

/**
 * A Graph `dateTimeTimeZone` as its instant: `dateTime` in UTC, as `Prefer: outlook.timezone="UTC"`
 * asks and Graph answers by default, with a `Z` added only where it names no zone; null when there
 * is no `dateTime` or it does not parse.
 */
export function graphInstant(v: unknown): Date | null {
  const at = textOf(jsonAt(v, "dateTime"));
  if (!at) return null;
  const instant = new Date(/(Z|[+-]\d\d:\d\d)$/i.test(at) ? at : `${at}Z`);
  return Number.isNaN(instant.getTime()) ? null : instant;
}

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
const microsoftScopesFor = (apps: readonly string[]) => [
  ...new Set([...BASE_SCOPES, ...apps.flatMap((a) => APP_SCOPES[a] ?? [])]),
];

/** The apps a grant's scopes serve: each whose every scope it holds. */
const microsoftAppsGranted = (scopes: readonly string[]) => {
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

/**
 * A person's access tokens, each held by the refresh token that got it until a minute before it
 * ends. A renewal is always waited for, never made beside the call, and every caller waiting on it
 * is told the refresh token Entra rotated to (`grant.rotated`), so each caller's transaction keeps
 * it, and none is lost when the one that started the renewal rolls back.
 */
function delegatedTokens(
  refresh: ReturnType<typeof microsoftSignIn>["refresh"],
  clock: Clock,
): (grant: RefreshGrant) => Promise<DelegatedAccess> {
  type Held = { waiting: Set<RefreshGrant>; token: HeldToken<DelegatedAccess> };
  const held = new Map<string, Held>();
  const make = (refreshToken: string): Held => {
    let current = refreshToken;
    const entry: Held = {
      waiting: new Set(),
      token: heldToken(
        async () => {
          const got = await refresh(current);
          if (got.refreshToken !== current) {
            current = got.refreshToken;
            for (const grant of entry.waiting) grant.rotated?.(got.refreshToken);
            held.set(got.refreshToken, entry);
          }
          return {
            value: { bearer: got.accessToken, account: got.account, tenantId: got.tenantId },
            expiresAt: clock.now().getTime() + got.expiresInMs,
          };
        },
        { advisoryMs: 60_000, mandatoryMs: 60_000, clock },
      ),
    };
    return entry;
  };
  return async (grant) => {
    let entry = held.get(grant.refreshToken);
    if (!entry) {
      if (held.size > 500) held.clear();
      entry = make(grant.refreshToken);
      held.set(grant.refreshToken, entry);
    }
    entry.waiting.add(grant);
    try {
      return await entry.token.get();
    } finally {
      entry.waiting.delete(grant);
    }
  };
}

/** Graph, the person's sign-in, and their tokens, shared by every Microsoft context adapter. */
export interface MicrosoftContext {
  cloud: TeamsCloud;
  graph: ReturnType<typeof graphReader>;
  signIn: DelegatedSignIn;
  delegated: (grant: RefreshGrant) => Promise<DelegatedAccess>;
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
