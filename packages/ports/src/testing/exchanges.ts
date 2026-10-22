import { existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * Vendor exchanges kept as fixtures (ADR 0006, section 7): what an adapter asked a vendor and what
 * the vendor answered, so a test can replay them. Each file says where its exchanges came from:
 * `recorded`, from a live run of the adapter (`pnpm adapter-contracts:live`), with the date and the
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

export function writeExchanges(url: URL, file: ExchangeFile): void {
  writeFileSync(url, `${JSON.stringify(file, null, 2)}\n`);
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

/** Field names whose values are credentials, never kept in a recording. */
const SECRET = /token|secret|password|assertion|code_verifier|^code$/i;

/** `body` with every credential's value replaced, at any depth. */
export function redacted(body: unknown): unknown {
  if (Array.isArray(body)) return body.map(redacted);
  if (!isObject(body)) return body;
  return Object.fromEntries(
    Object.entries(body).map(([k, v]) => [k, SECRET.test(k) ? "(redacted)" : redacted(v)]),
  );
}

/** The headers a replay needs: the body's type and a named wait. */
const KEPT_HEADERS = ["content-type", "retry-after"];

/**
 * A fetch that records each exchange it makes into `into`, for a live run: the method and URL
 * asked, never a request's headers or body, which carry the credentials; and the status, the
 * headers a replay needs, and the body answered, its credentials redacted.
 */
export function recordingFetch(fetch: typeof globalThis.fetch, into: Exchange[]): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const response = await fetch(request);
    const text = await response.clone().text();
    let body: unknown = text;
    try {
      body = redacted(JSON.parse(text));
    } catch {
      // Not JSON: kept as text, such as a WebVTT transcript.
    }
    const headers = Object.fromEntries(
      KEPT_HEADERS.flatMap((h) => {
        const v = response.headers.get(h);
        return v === null ? [] : [[h, v]];
      }),
    );
    into.push({
      request: { method: request.method, url: request.url },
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
