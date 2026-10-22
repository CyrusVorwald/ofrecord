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

/**
 * What the recorder hides, as VCR's `filter_sensitive_data` and Polly.js do: each known value and
 * the placeholder it becomes. A value a vendor also carries inside an id in base64 (Graph's
 * meeting id is base64 of `1*<organizer>*0**<thread>`) is named in `base64` as the whole string
 * the id encodes, with a placeholder of the same length modulo 3, so its padding agrees.
 */
export interface Hidden {
  replace?: Record<string, string>;
  base64?: Record<string, string>;
}

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const GUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `value` with each GUID in it in lower case, as Microsoft writes ids. */
const guidsLowered = (value: string) => value.replace(GUID, (g) => g.toLowerCase());

/** `value` as a URL or a body may carry it: as it is, and URL-escaped once and twice. */
const escapedForms = (value: string) => {
  const once = encodeURIComponent(value);
  return [value, once, encodeURIComponent(once)];
};

/** `value` in each base64 alphabet and padding, each also URL-escaped. */
const base64Forms = (value: string) => {
  const bytes = Buffer.from(value, "utf8");
  const padded = bytes.toString("base64");
  const urlsafe = bytes.toString("base64url");
  const pad = padded.slice(padded.replace(/=+$/, "").length);
  return [padded, padded.replace(/=+$/, ""), urlsafe, urlsafe + pad].flatMap((form) => [
    form,
    encodeURIComponent(form),
  ]);
};

/**
 * Each form `real` takes paired with the same form of `placeholder`, by kind and never by
 * position, so an unpadded or escaped id becomes an unpadded or escaped placeholder and a replay
 * that echoes it still matches. Refuses a base64 placeholder whose padding would differ.
 */
function swapsOf(given: string, standIn: string, base64: boolean): [string, string][] {
  // Graph writes an object id in lower case, whatever case the person running the check pasted.
  const real = guidsLowered(given);
  const placeholder = guidsLowered(standIn);
  const spellings = (v: string) =>
    GUID_ONLY.test(v)
      ? [v, v.toUpperCase(), v.replaceAll("-", ""), v.replaceAll("-", "").toUpperCase()]
      : [v];
  const to = spellings(placeholder);
  const pairs = [...new Set([given, ...spellings(real)])].flatMap((spelled) => {
    const i = Math.max(0, spellings(real).indexOf(spelled));
    const from = escapedForms(spelled);
    const into = escapedForms(to[i] ?? placeholder);
    return from.map((form, k): [string, string] => [form, into[k] as string]);
  });
  if (!base64) return pairs;
  const length = (v: string) => Buffer.byteLength(v, "utf8") % 3;
  if (length(real) !== length(placeholder))
    throw new Error("A base64 placeholder must be as long as its value, modulo 3, to pad alike.");
  const b64To = base64Forms(placeholder);
  return [
    ...pairs,
    ...base64Forms(real).map((form, i): [string, string] => [form, b64To[i] as string]),
  ];
}

/** The swaps of every hidden value, the longest first, so a value inside another is not cut. */
function swapsFor(hidden: Hidden): [string, string][] {
  const entries = [
    ...Object.entries(hidden.replace ?? {}).flatMap(([real, to]) => swapsOf(real, to, false)),
    ...Object.entries(hidden.base64 ?? {}).flatMap(([real, to]) => swapsOf(real, to, true)),
  ];
  return entries.filter(([real]) => real).sort(([a], [b]) => b.length - a.length);
}

/** `text` with `%XX` escapes undone, twice, so a value escaped once or twice reads plainly. */
const unescaped = (text: string) => {
  const once = (t: string) =>
    t.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  return once(once(text));
};

/**
 * The text each run of base64 in `text` may decode to: runs split at every character outside the
 * URL-safe and standard alphabets but `/`, which a run inside a path never spans, each decoded at
 * all four offsets, since an id may follow a prefix of any length.
 */
const decodedRuns = (text: string) =>
  (text.match(/[A-Za-z0-9+_-]{16,}/g) ?? []).flatMap((run) =>
    [0, 1, 2, 3].map((offset) => Buffer.from(run.slice(offset), "base64").toString("latin1")),
  );

/**
 * Writes the file, refusing when it still holds a credential's form (`SECRET_VALUE`) or a value of
 * `forbid`, such as a live check's tenant, account, or meeting id: as it is, escaped, or in base64,
 * after undoing URL escapes. A field the recorder missed fails here, loudly, before it is committed.
 */
export function writeExchanges(
  url: URL,
  file: ExchangeFile,
  forbid: Record<string, string> = {},
): void {
  const text = `${JSON.stringify(file, null, 2)}\n`;
  const plain = unescaped(text);
  const lower = plain.toLowerCase();
  const decoded = decodedRuns(plain).map((d) => d.toLowerCase());
  // A value is held whatever its case and with or without hyphens, as an id may be pasted or
  // written either way; base64 is compared exactly, in each case its GUIDs may take.
  const held = Object.entries(forbid)
    .filter(([, value]) => {
      if (!value) return false;
      const plainly = [value.toLowerCase(), value.toLowerCase().replaceAll("-", "")];
      const encoded = [...base64Forms(value), ...base64Forms(guidsLowered(value))];
      return (
        plainly.some((v) => lower.includes(v) || decoded.some((d) => d.includes(v))) ||
        encoded.some((form) => plain.includes(form))
      );
    })
    .map(([name]) => name);
  if (held.length) throw new Error(`The recording still holds the value of ${held.join(", ")}.`);
  if (new RegExp(SECRET_VALUE.source).test(plain))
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
 * query parameters too, and each value `hidden` names, such as the live check's tenant, account, or
 * meeting id, becomes its placeholder in every form, in URLs and bodies alike, so the file can be
 * committed and still replays.
 */
export function recordingFetch(
  fetch: typeof globalThis.fetch,
  into: Exchange[],
  hidden: Hidden = {},
): typeof fetch {
  const swaps = swapsFor(hidden);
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
