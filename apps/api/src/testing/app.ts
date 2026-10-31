import { mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { databaseUrl } from "@ofrecord/db/testing";
import { createHarness, type Harness, type Person } from "@ofrecord/service/testing";
import { type App, type AppOptions, createApp } from "../app.ts";
import { SESSION_COOKIE, WEB_CHANNEL } from "../caller.ts";
import { loadProfile, type Profile } from "../profile.ts";

/**
 * The API under test: the dev profile over the service harness's Organization and database, so a
 * test signs one of the harness's people in and calls the routes as a browser would.
 */
export interface TestApp extends App {
  harness: Harness;
  profile: Profile;
  /** A `Cookie` header value for a signed-in person. */
  cookieFor(person: Person): Promise<string>;
  /** Headers for a JSON request as `person`, with any extras. */
  headersFor(person: Person, extra?: Record<string, string>): Promise<Record<string, string>>;
  /** Posts a form from the app's own origin, as a browser on its pages does. */
  postForm(
    path: string,
    fields?: [string, string][],
    extra?: Record<string, string>,
  ): Response | Promise<Response>;
  close(): Promise<void>;
}

export const hasDatabase = () => databaseUrl() !== undefined;

let scratch: string | undefined;

/**
 * The dev profile with its data folder outside the repository, one per test process, removed when
 * the process exits (quality api C-16): a profile loaded with no `OFRECORD_DATA_DIR` reads and
 * writes the repository's own `.data`, the dev server's key among it.
 */
export function loadDevProfile() {
  if (!scratch) {
    const dir = mkdtempSync(join(tmpdir(), "ofrecord-api-data-"));
    process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
    scratch = dir;
  }
  return loadProfile({ name: "dev", env: { OFRECORD_DATA_DIR: scratch } });
}

/**
 * A request's body as a browser sends it over HTTP: a form or a text with its length said
 * (`Content-Length`), which a `Request` made in-process leaves out; a stream as it is, chunked.
 */
async function asSent(init: RequestInit | undefined): Promise<RequestInit | undefined> {
  const body = init?.body;
  if (body === undefined || body === null || body instanceof ReadableStream) return init;
  const encoded = new Request("http://localhost/", {
    method: "POST",
    headers: init?.headers ?? {},
    body,
  });
  const bytes = new Uint8Array(await encoded.arrayBuffer());
  const headers = new Headers(encoded.headers);
  // A length the test states is sent as stated, as a client that lies about it would.
  if (!headers.has("content-length")) headers.set("content-length", String(bytes.byteLength));
  return { ...init, headers, body: bytes };
}

export interface TestAppOptions
  extends Pick<
    AppOptions,
    "streamTiming" | "accessLog" | "databaseUrl" | "listen" | "streamShare"
  > {
  /**
   * Runs the app on the harness's fixed clock instead of the system's, so emailed links the
   * harness's worker mints are read at the same time they were issued and have not expired.
   */
  harnessClock?: true;
  /**
   * Generates Audit package PDFs with the profile's Chromium renderer, at `CHROMIUM_PATH`, instead
   * of the harness's static one. Close the app to stop the browser.
   */
  realPdf?: true;
  /** The `file` adapter's audit filings, in place of dev/audit-filings.json. */
  auditFilings?: string;
  /** Reads a client's metadata document in place of the network when an administrator allows one. */
  fetchClientMetadata?: (url: string) => Promise<string>;
  /** OfRecord's own capture on, paused in every profile otherwise (wave 6, slice C). */
  nativeMeetings?: true;
}

export async function testApp({
  harnessClock,
  realPdf,
  auditFilings,
  fetchClientMetadata,
  nativeMeetings,
  ...options
}: TestAppOptions = {}): Promise<TestApp> {
  // What setup has made, ended in reverse by close, or as soon as a later step of setup throws, so
  // a failed setup leaves no pool, browser, or folder behind and reports its own error.
  const made: (() => Promise<unknown>)[] = [];
  const end = async () => {
    const failed: unknown[] = [];
    for (const step of made.splice(0).reverse()) await step().catch((e: unknown) => failed.push(e));
    if (failed.length > 0) throw failed[0];
  };
  const dataDir = await mkdtemp(join(tmpdir(), "ofrecord-api-"));
  made.push(() => rm(dataDir, { recursive: true, force: true }));
  let loaded: Profile;
  let harness: Harness;
  let app: App;
  let profile: Profile;
  try {
    loaded = await loadProfile({
      name: "dev",
      env: {
        OFRECORD_DATA_DIR: dataDir,
        OFRECORD_DOCUMENTS_DIR: dataDir,
        CHROMIUM_PATH: process.env.CHROMIUM_PATH,
        ...(auditFilings ? { OFRECORD_AUDIT_FILINGS_FILE: auditFilings } : {}),
      },
    });
    const renderer = loaded.ports.pdfRenderer;
    made.push(() => renderer.close());
    // Emailed links carry the app's own origin, the one its csrf check accepts.
    harness = await createHarness({
      publicUrl: loaded.publicUrl,
      ...(realPdf ? { pdfRenderer: loaded.ports.pdfRenderer } : {}),
      ...(fetchClientMetadata ? { fetchClientMetadata } : {}),
    });
    made.push(() => harness.close());
    // Packages are sealed by the harness's worker, so the app publishes the harness's signing keys;
    // the profile's secrets, such as the chat platforms' signing secrets, stay the profile's.
    const secrets = loaded.ports.kms;
    const kms: typeof secrets = {
      ...harness.ports.ports.kms,
      getSecret: (name) => secrets.getSecret(name),
    };
    profile = {
      ...loaded,
      ...(nativeMeetings ? { defaults: { ...loaded.defaults, native_meetings: true } } : {}),
      ports: { ...loaded.ports, kms, ...(harnessClock ? { clock: harness.clock } : {}) },
    };
    const url = databaseUrl();
    if (!url) throw new Error("No test database: the db package's global setup did not run");
    app = createApp({ profile, db: harness.db, databaseUrl: url, ...options });
    made.push(() => app.close());
  } catch (error) {
    await end().catch(() => {});
    throw error;
  }
  const cookies = new Map<Person, string>();
  const cookieFor = async (person: Person) => {
    const known = cookies.get(person);
    if (known) return known;
    const signedIn = await harness.service.signIn({
      organizationSlug: harness.slug,
      claims: { issuer: "https://idp.test", subject: person },
    });
    const created = await app.service.sessions.create({
      signedIn,
      idToken: `id-token-${person}`,
      channel: WEB_CHANNEL,
    });
    const cookie = `${SESSION_COOKIE}=${created.token}`;
    cookies.set(person, cookie);
    return cookie;
  };
  // The app as a browser reaches it, each body's length said (`asSent`).
  const request: typeof app.app.request = async (input, init, ...rest) =>
    app.app.request(input, await asSent(init), ...rest);
  const served = Object.assign(Object.create(app.app) as typeof app.app, { request });
  return {
    ...app,
    app: served,
    harness,
    profile,
    cookieFor,
    postForm: (path, fields = [], extra = {}) =>
      served.request(path, {
        method: "POST",
        headers: {
          origin: new URL(profile.publicUrl).origin,
          "content-type": "application/x-www-form-urlencoded",
          ...extra,
        },
        body: new URLSearchParams(fields).toString(),
      }),
    headersFor: async (person, extra = {}) => ({
      cookie: await cookieFor(person),
      "content-type": "application/json",
      ...extra,
    }),
    close: end,
  };
}
