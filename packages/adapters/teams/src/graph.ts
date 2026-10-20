import {
  boundedFetch,
  type Clock,
  isJsonObject,
  type JsonObject,
  PortError,
} from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";
import { appToken } from "./token.ts";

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

export const contextRefusal = ({ status }: { status: number }) => {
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
  const tokens = new Map<string, ReturnType<typeof appToken>>();
  const appTokenFor = (tenantId: string) => {
    let held = tokens.get(tenantId);
    if (!held) {
      held = appToken({ ...options, tenantId, scope: `${cloud.graph}/.default` });
      tokens.set(tenantId, held);
    }
    return held;
  };

  /** A path under `v1.0/`, or a whole link Graph gave (a next or delta link) on the same host. */
  const urlOf = (path: string) => {
    if (!/^https?:/.test(path)) return `${root}${path}`;
    if (!path.startsWith(root))
      throw new PortError("provider_error", `${WHO} gave a link to another host.`);
    return path;
  };

  async function send(token: GraphToken, path: string, prefer: string[]): Promise<JsonObject> {
    const bearer = "bearer" in token ? token.bearer : await appTokenFor(token.tenantId).get();
    const body = await boundedFetch(
      urlOf(path),
      {
        headers: {
          authorization: `Bearer ${bearer}`,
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

  return { get };
}

export const listOf = (v: unknown): JsonObject[] =>
  Array.isArray(v) ? v.filter(isJsonObject) : [];
