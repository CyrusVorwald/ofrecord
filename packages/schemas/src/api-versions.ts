import type { z } from "zod";

/**
 * API versions ([ADR 0015](../../../docs/adr/0015-api-versioning.md), docs/api-surface.md, API
 * versions). An API version is the date of the release that introduced its shape. Until the public
 * API ships there is one, and a contract change rewrites its snapshot (`pnpm api:compat --update`);
 * after, a release that changes the contract dates a new one, and `breaking` marks those that carry
 * a breaking change. Oldest first; the last is the newest, which a request without a header or a
 * credential's pin is served at.
 */
export const apiVersions = [{ version: "2026-10-11", breaking: false }] as const;

/** The first API version: what every contract, field, and enum value arrived in unless it says otherwise. */
export const FIRST_API_VERSION = apiVersions[0].version;

/**
 * API versions this deployment once served and no longer does: a request naming one answers 410
 * `api_version_retired`. Empty until SaaS retires one, 24 months after its successor.
 */
const retiredApiVersions: readonly string[] = [];

export type ApiVersion = (typeof apiVersions)[number]["version"];

/**
 * An API version a mark may name: any but the first, which an unmarked field arrived in. While one
 * API version is served there is none, so the compiler refuses every mark.
 */
export type LaterApiVersion = Exclude<ApiVersion, typeof FIRST_API_VERSION>;

const served: readonly string[] = apiVersions.map((v) => v.version);
export const newestApiVersion = served[served.length - 1] as ApiVersion;
export const oldestApiVersion = served[0] as ApiVersion;

/** The request header that names an API version, and the response headers that echo what was served. */
export const API_VERSION_HEADER = "OfRecord-Api-Version";
export const RELEASE_HEADER = "OfRecord-Release";

/** The API versions a deployment knows: those it serves, oldest first, and those it retired. */
interface Known {
  served: readonly string[];
  retired: readonly string[];
}
const thisDeployment: Known = { served, retired: retiredApiVersions };

/** "This deployment serves API versions 2026-10-11 to 2027-03-31.", or the one it serves. */
export function servedSentence(known: Known = thisDeployment): string {
  const [oldest, newest] = [known.served[0], known.served[known.served.length - 1]];
  return oldest === newest
    ? `This deployment serves API version ${newest}.`
    : `This deployment serves API versions ${oldest} to ${newest}.`;
}

export type ApiVersionResolution =
  | { ok: true; version: ApiVersion }
  | {
      ok: false;
      status: 400 | 410;
      code: "unsupported_api_version" | "api_version_retired";
      message: string;
    };

/**
 * The API version a request is served at (ADR 0015, section 4): the one its header names, else its
 * credential's pin, else the newest. Never another: an API version this deployment does not serve
 * fails loudly, naming the ones it does, so a client built against a newer deployment learns at once
 * that this one is older. A session cookie carries no pin; API tokens, OAuth clients, and
 * Installations will record one when they are made.
 */
export function resolveApiVersion(
  given: { requested?: string | undefined; pinned?: string | undefined },
  known: Known = thisDeployment,
): ApiVersionResolution {
  const newest = known.served[known.served.length - 1] ?? "";
  // A header sent empty is a client's mistake, not a request for the default.
  if (given.requested !== undefined && given.requested.trim() === "") {
    return {
      ok: false,
      status: 400,
      code: "unsupported_api_version",
      message: `The ${API_VERSION_HEADER} header is empty. ${servedSentence(known)}`,
    };
  }
  const asked = given.requested?.trim() || given.pinned || newest;
  if (known.served.includes(asked)) return { ok: true, version: asked as ApiVersion };
  if (known.retired.includes(asked)) {
    return {
      ok: false,
      status: 410,
      code: "api_version_retired",
      message: `API version ${asked} is no longer served. ${servedSentence(known)}`,
    };
  }
  const newer = /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked > newest;
  return {
    ok: false,
    status: 400,
    code: "unsupported_api_version",
    message: `${newer ? `API version ${asked} is newer than this deployment.` : `${asked} is not an API version.`} ${servedSentence(known)}`,
  };
}

/** The OpenAPI extension that names the API version a field or schema arrived in. */
export const SINCE_KEY = "x-ofrecord-since";
/** The OpenAPI extension that names, by value, the API version each later enum value arrived in. */
export const ENUM_SINCE_KEY = "x-ofrecord-enum-since";

/**
 * Marks a field added after the first API version with the API version it arrived in (ADR 0015,
 * section 6): `since(z.string().optional(), "2027-03-31")`. A field without a mark arrived in the
 * first; the breaking-change check (`pnpm api:compat`) refuses a field new since a snapshot
 * that carries no later mark.
 */
export const since = <T extends z.ZodType>(schema: T, version: LaterApiVersion): T =>
  schema.meta({ [SINCE_KEY]: version }) as T;

/**
 * Marks the enum values added after the first API version, each with the API version it arrived
 * in; a value the enum does not hold is refused by the compiler.
 */
export const enumSince = <T extends z.ZodType>(
  schema: T,
  values: Readonly<Partial<Record<z.output<T> & string, LaterApiVersion>>>,
): T => schema.meta({ [ENUM_SINCE_KEY]: values }) as T;
