import { existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * Vendor exchanges kept as fixtures (ADR 0006, section 7): what an adapter asked a vendor and what
 * the vendor answered, so a test can replay them. Each file says where its exchanges came from:
 * `recorded`, from a live run of the adapter (its `test:live` script), with the date and the
 * adapter; or `documentation`, written from the vendor's published examples, with the pages. A
 * documentation file is a stand-in until the first live run replaces it with a recorded one, and
 * says so, so no reader trusts it more than it deserves.
 */
export type ExchangeSource =
  | { kind: "recorded"; at: string; adapter: string }
  | { kind: "documentation"; at: string; urls: string[]; note?: string };

export interface Exchange {
  /** The vendor's own URL; a query is kept but not matched. */
  request: { method: string; url: string };
  response: { status: number; headers?: Record<string, string>; body: unknown };
}

export interface ExchangeFile {
  vendor: string;
  source: ExchangeSource;
  /** The vendor's hosts by a short name, which a replay serves under `/<name>/`. */
  hosts: Record<string, string>;
  exchanges: Exchange[];
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Why `source` does not say where a file's exchanges came from; empty when it does. */
function sourceProblems(source: unknown): string[] {
  if (!(isObject(source) && typeof source.at === "string")) return ["It says not when."];
  if (source.kind === "recorded")
    return typeof source.adapter === "string" ? [] : ["A recording names no adapter."];
  if (source.kind === "documentation")
    return Array.isArray(source.urls) ? [] : ["A documentation file names no pages."];
  return ["Its source is neither recorded nor documentation."];
}

/** Why `e` is not an exchange; empty when it is. */
function exchangeProblems(e: unknown): string[] {
  const request = isObject(e) ? e.request : undefined;
  const response = isObject(e) ? e.response : undefined;
  const asked =
    isObject(request) &&
    typeof request.method === "string" &&
    typeof request.url === "string" &&
    URL.canParse(request.url);
  return [
    ...(asked ? [] : ["An exchange's request has no method or URL."]),
    ...(isObject(response) && Number.isInteger(response.status)
      ? []
      : ["An exchange's response has no status."]),
  ];
}

/** Why `v` is not an exchange file; empty when it is. */
export function exchangeFileProblems(v: unknown): string[] {
  if (!isObject(v)) return ["The file is not an object."];
  const exchanges = Array.isArray(v.exchanges) ? v.exchanges : [];
  return [
    ...(typeof v.vendor === "string" && v.vendor ? [] : ["It names no vendor."]),
    ...sourceProblems(v.source),
    ...(isObject(v.hosts) ? [] : ["It names no hosts."]),
    ...(exchanges.length ? [] : ["It holds no exchange."]),
    ...exchanges.flatMap(exchangeProblems),
  ];
}

export function readExchanges(url: URL): ExchangeFile {
  const v: unknown = JSON.parse(readFileSync(url, "utf8"));
  const problems = exchangeFileProblems(v);
  if (problems.length) throw new Error(`${url.pathname}: ${problems.join(" ")}`);
  return v as ExchangeFile;
}

/**
 * The exchanges named `name` in `dir`: the recorded file (`<name>.recorded.json`) once a live run
 * wrote one, else the documentation file (`<name>.documentation.json`).
 */
export function vendorExchanges(dir: URL, name: string): ExchangeFile {
  const recorded = new URL(`${name}.recorded.json`, dir);
  return readExchanges(
    existsSync(recorded) ? recorded : new URL(`${name}.documentation.json`, dir),
  );
}

/** `value` as a URL or a body may carry it: as it is, escaped once, and escaped twice. */
const formsOf = (value: string) => {
  const once = encodeURIComponent(value);
  return [...new Set([value, once, encodeURIComponent(once)])];
};

/** `value` in base64 as an id may carry it: padded, unpadded, and URL-safe. */
export function base64Forms(value: string): string[] {
  const padded = Buffer.from(value, "utf8").toString("base64");
  return [
    ...new Set([padded, padded.replace(/=+$/, ""), Buffer.from(value).toString("base64url")]),
  ];
}

/**
 * The swaps for a value a vendor carries inside an id in base64, such as a Graph meeting id, which
 * is base64 of `1*<organizer>*0**<thread>`: each form of `real` to the same form of `placeholder`,
 * so a replay that echoes the id finds it.
 */
export function base64Swaps(real: string, placeholder: string): Record<string, string> {
  const to = base64Forms(placeholder);
  return Object.fromEntries(base64Forms(real).map((form, i) => [form, to[i] ?? to[0] ?? ""]));
}

/** What a run of base64 in `text` decodes to, each run on its own, so an id hiding a value is read. */
const decodedRuns = (text: string) =>
  (text.match(/[A-Za-z0-9+/_-]{12,}={0,2}/g) ?? []).map((run) =>
    Buffer.from(run, "base64").toString("latin1"),
  );

/**
 * Writes the file, refusing when it still holds a credential's form (`SECRET_VALUE`) or a value of
 * `forbid` in any form, such as a live check's tenant, account, or token, plainly, escaped, or
 * inside a run of base64: a field the recorder missed fails here, loudly, before it is committed.
 */
export function writeExchanges(
  url: URL,
  file: ExchangeFile,
  forbid: Record<string, string> = {},
): void {
  const text = `${JSON.stringify(file, null, 2)}\n`;
  const decoded = decodedRuns(text);
  const held = Object.entries(forbid)
    .filter(
      ([, value]) =>
        value &&
        (formsOf(value).some((form) => text.includes(form)) ||
          decoded.some((d) => d.includes(value))),
    )
    .map(([name]) => name);
  if (held.length) throw new Error(`The recording still holds the value of ${held.join(", ")}.`);
  if (new RegExp(SECRET_VALUE.source).test(text))
    throw new Error("The recording still holds a token or a bearer string.");
  writeFileSync(url, text);
}

const pathOf = (url: string) => new URL(url).pathname;

/**
 * A stand-in that answers each request with the next unused exchange of the same method and path.
 * It serves the file's hosts under `/<name>/`, so an adapter pointed at `<origin>/graph` asks for
 * what the file recorded of `https://graph.microsoft.com`. A request no exchange matches is answered
 * 501 and listed in `unmatched`; an exchange no request used is listed in `unused`.
 */
export function replayExchanges(file: ExchangeFile) {
  const left = [...file.exchanges];
  const unmatched: string[] = [];
  return {
    async fetch(request: Request): Promise<Response> {
      const { pathname } = new URL(request.url);
      const [, name = "", ...rest] = pathname.split("/");
      const host = file.hosts[name];
      const asked = host ? pathOf(`${host}/${rest.join("/")}`) : pathname;
      const at = left.findIndex(
        (e) => e.request.method === request.method && pathOf(e.request.url) === asked,
      );
      const found = at < 0 ? undefined : left.splice(at, 1)[0];
      if (!found) {
        unmatched.push(`${request.method} ${asked}`);
        return new Response(`No exchange for ${request.method} ${asked}.`, { status: 501 });
      }
      const { status, headers = {}, body } = found.response;
      const text = typeof body === "string" ? body : JSON.stringify(body);
      return new Response(status === 204 ? null : text, { status, headers });
    },
    unused: () => left,
    unmatched: () => unmatched,
  };
}

/** Names whose values are credentials or signatures, never kept in a recording. */
const SECRET_NAME =
  /token|secret|password|passcode|joinMeetingId|conferenceId|assertion|code_verifier|^code$|state|key|^sig$|signature|cookie|authorization/i;
/** Fields that are credentials though their names say nothing: Slack's webhook address. */
const SECRET_FIELDS: Record<string, string> = { incoming_webhook: "url" };
/** Values that are credentials whatever their field: a JWT, a Slack token, a bearer string. */
const SECRET_VALUE = /eyJ[\w-]+\.[\w-]+\.[\w-]*|xox[abpre]-[\w-]+|Bearer\s+[\w.~+/-]+=*/g;
/** Names whose values name a person. */
const PERSON_NAME =
  /^(displayName|display_name|name|real_name|givenName|surname|userPrincipalName|upn)$/i;
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
/** A WebVTT voice tag, which names its speaker. */
const VOICE = /<v [^>]*>/g;

const REDACTED = "(redacted)";
const PERSON = "A Person";

/** A string with every credential and every person in it replaced. */
const scrubbed = (s: string) =>
  s
    .replace(SECRET_VALUE, REDACTED)
    .replace(EMAIL, "person@example.com")
    .replace(VOICE, `<v ${PERSON}>`);

/**
 * `body` with every credential and every person replaced, at any depth: a field by its name, a
 * field Slack makes a credential, and a value by its form wherever it is.
 */
export function redacted(body: unknown, parent = ""): unknown {
  if (typeof body === "string") return scrubbed(body);
  if (Array.isArray(body)) return body.map((v) => redacted(v, parent));
  if (!isObject(body)) return body;
  return Object.fromEntries(
    Object.entries(body).map(([k, v]) => {
      if (SECRET_NAME.test(k) || SECRET_FIELDS[parent] === k) return [k, REDACTED];
      if (PERSON_NAME.test(k) && typeof v === "string") return [k, PERSON];
      return [k, redacted(v, k)];
    }),
  );
}

/** `url` with each query parameter a credential by its name or its value redacted. */
function redactedUrl(url: string): string {
  const out = new URL(url);
  for (const [k, v] of [...out.searchParams])
    if (SECRET_NAME.test(k) || new RegExp(SECRET_VALUE.source).test(v))
      out.searchParams.set(k, REDACTED);
  return out.toString();
}

/** The headers a replay needs: the body's type and a named wait. */
const KEPT_HEADERS = ["content-type", "retry-after"];

/**
 * A fetch that records each exchange it makes into `into`, for a live run: the method and URL
 * asked, never a request's headers or body, which carry the credentials; and the status, the
 * headers a replay needs, and the body answered. Credentials and people are redacted (`redacted`),
 * query parameters too, and each value in `replace`, such as the live check's tenant or account,
 * becomes its placeholder in every form, in URLs and bodies alike, so the file can be committed.
 */
export function recordingFetch(
  fetch: typeof globalThis.fetch,
  into: Exchange[],
  replace: Record<string, string> = {},
): typeof fetch {
  const swaps = Object.entries(replace)
    .filter(([value]) => value)
    .sort(([a], [b]) => b.length - a.length)
    .flatMap(([value, placeholder]) => formsOf(value).map((form) => [form, placeholder] as const));
  const swapped = (s: string) => swaps.reduce((out, [form, to]) => out.split(form).join(to), s);
  return async (input, init) => {
    const request = new Request(input, init);
    const response = await fetch(request);
    const text = swapped(await response.clone().text());
    let body: unknown;
    try {
      body = redacted(JSON.parse(text));
    } catch {
      // Not JSON: kept as text, such as a WebVTT transcript, its speakers and credentials replaced.
      body = scrubbed(text);
    }
    const headers = Object.fromEntries(
      KEPT_HEADERS.flatMap((h) => {
        const v = response.headers.get(h);
        return v === null ? [] : [[h, v]];
      }),
    );
    into.push({
      request: { method: request.method, url: redactedUrl(swapped(request.url)) },
      response: { status: response.status, headers, body },
    });
    return response;
  };
}

/**
 * The variables a hand-run live check needs (ADR 0006, section 7). It never runs in CI, and refuses
 * when CI is set; otherwise it names every variable that is missing, so the person running it sets
 * them all at once.
 */
export function liveEnvironment<const K extends string>(
  names: readonly K[],
  env: Record<string, string | undefined> = process.env,
): Record<K, string> {
  if (env.CI) throw new Error("A live check runs by hand, never in CI.");
  const missing = names.filter((n) => !env[n]);
  if (missing.length) throw new Error(`Set ${missing.join(", ")} to run the live check.`);
  return Object.fromEntries(names.map((n) => [n, env[n] as string])) as Record<K, string>;
}
