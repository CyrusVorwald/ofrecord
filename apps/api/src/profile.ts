import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { chromiumPdfRenderer } from "@ofrecord/adapter-chromium";
import {
  localDocumentProcessing,
  localFolderSource,
  localKms,
  localStorage,
  mailpitEmail,
} from "@ofrecord/adapter-local";
import { oidcIdentity } from "@ofrecord/adapter-oidc";
import type { Db } from "@ofrecord/db";
import type { Clock, HttpSurface, KmsPort, Ports } from "@ofrecord/ports";
import { MAX_PDF_READ_BYTES } from "@ofrecord/schemas/limits";
import { createService } from "@ofrecord/service";
import { type Env, parseEnv } from "./env.ts";
import { type ProfileFile, parseProfileFile } from "./profile-file.ts";

/**
 * The deployment profile selects adapters (docs/deployment-profiles.md, ADR 0006). This is the only
 * module that imports adapter packages. A profile file names an adapter for every port; this loader
 * builds the ones this build includes and refuses to start on any other.
 */
export interface Profile {
  name: string;
  defaults: ProfileFile["defaults"];
  /** Where the browser reaches the app; signed URLs, the sign-in callback, and emailed links are built on it. */
  publicUrl: string;
  databaseUrl: string;
  /** The Organization a sign-in falls back to when the request names none; required for a single tree. */
  defaultOrganizationSlug: string | undefined;
  ports: Ports;
  /** Surfaces adapters serve themselves, mounted by the API. */
  http: HttpSurface[];
}

interface LoadProfileOptions {
  /** A profile name resolved under `profilesDir`, or a path ending in `.json`. */
  name?: string;
  env?: Record<string, string | undefined>;
  profilesDir?: string;
}

/** Secrets the dev profile falls back to; every other profile gets them from the platform. */
const devSecrets: Record<string, string> = {
  "oidc-client-secret": "ofrecord-dev-client-secret",
  "storage-signing": "ofrecord-dev-storage-signing",
};

/** What every port builder reads: the file's selections, the environment, and whether this is dev. */
interface Loading {
  spec: ProfileFile;
  settings: Env;
  env: Record<string, string | undefined>;
  dev: boolean;
  clock: Clock;
}

/** Builds the adapter the profile names for `port`, or refuses to start when this build lacks it. */
async function build<T>(
  port: string,
  adapter: string,
  factories: Record<string, () => T | Promise<T>>,
): Promise<T> {
  const factory = factories[adapter];
  if (!factory) throw new Error(`Adapter ${adapter} for ${port} is not included in this build.`);
  return factory();
}

const buildKms = (l: Loading) =>
  build("kms", l.spec.adapters.kms, {
    local: () =>
      localKms({
        keyFile: resolve(l.settings.OFRECORD_DATA_DIR, "local.key"),
        secrets: { env: l.env, defaults: l.dev ? devSecrets : {} },
      }),
  });

const buildIdentity = (l: Loading, kms: KmsPort) =>
  build("identity", l.spec.adapters.identity, {
    oidc: async () =>
      oidcIdentity({
        issuer: l.settings.OIDC_ISSUER,
        clientId: l.settings.OIDC_CLIENT_ID,
        clientSecret: await kms.getSecret("oidc-client-secret"),
        clock: l.clock,
        allowInsecureRequests: l.settings.OIDC_ISSUER.startsWith("http:"),
      }),
  });

const buildEmail = (l: Loading) =>
  build("email_out", l.spec.adapters.email_out, {
    mailpit: () => mailpitEmail({ url: l.settings.MAILPIT_URL, from: l.settings.EMAIL_FROM }),
  });

const buildStorage = (l: Loading, kms: KmsPort) =>
  build("storage", l.spec.adapters.storage, {
    local: async () =>
      localStorage({
        root: resolve(l.settings.OFRECORD_DATA_DIR, "storage"),
        publicBaseUrl: l.settings.OFRECORD_PUBLIC_URL,
        secret: await kms.getSecret("storage-signing"),
        clock: l.clock,
      }),
  });

async function buildDocumentSources(l: Loading): Promise<Ports["documentSources"]> {
  const sources: Ports["documentSources"] = {};
  for (const source of l.spec.adapters.document_sources) {
    sources[source] = await build("document_sources", source, {
      local: () => localFolderSource({ root: l.settings.OFRECORD_DOCUMENTS_DIR }),
    });
  }
  return sources;
}

/** Extend is the planned hosted choice (docs/documents.md); no build includes it yet. */
const buildDocumentProcessing = (l: Loading) =>
  build("document_processing", l.spec.adapters.document_processing, {
    local: () => localDocumentProcessing({ maxPdfBytes: MAX_PDF_READ_BYTES }),
  });

/** The Audit package PDF; the browser starts on the first render, in the worker. */
const buildPdfRenderer = (l: Loading) =>
  build("pdf_renderer", l.spec.adapters.pdf_renderer, {
    chromium: () =>
      chromiumPdfRenderer(
        l.settings.CHROMIUM_PATH ? { executablePath: l.settings.CHROMIUM_PATH } : {},
      ),
  });

/** Ports that select nothing in Phase 1 still refuse a name this build does not know. */
const nothingBuilt = (port: string, adapter: string, known: string[]) =>
  build<undefined>(port, adapter, Object.fromEntries(known.map((k) => [k, () => undefined])));

function readProfileFile(name: string, profilesDir: string): ProfileFile {
  const file = name.endsWith(".json") ? resolve(name) : resolve(profilesDir, `${name}.json`);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (cause) {
    throw new Error(`Unknown deployment profile ${name}: ${file} could not be read.`, { cause });
  }
  const spec = parseProfileFile(text, file);
  if (spec.profile !== basename(file, ".json")) {
    throw new Error(`Profile ${file} names itself ${spec.profile}; the file name must match.`);
  }
  return spec;
}

export async function loadProfile({
  name = process.env.OFRECORD_PROFILE ?? "dev",
  env = process.env,
  profilesDir = resolve(import.meta.dirname, "../profiles"),
}: LoadProfileOptions = {}): Promise<Profile> {
  const spec = readProfileFile(name, profilesDir);
  const dev = spec.profile === "dev";
  // The clock is a port for testability, not chosen per environment.
  const clock: Clock = { now: () => new Date() };
  const l: Loading = { spec, settings: parseEnv(env, { dev }), env, dev, clock };
  if (spec.organization_mode === "single-tree" && !l.settings.OFRECORD_ORGANIZATION) {
    throw new Error(
      "A single-tree profile needs OFRECORD_ORGANIZATION, the slug of its one organization.",
    );
  }
  // Plain HTTP to the identity provider is a development convenience and nothing else.
  if (!dev && l.settings.OIDC_ISSUER.startsWith("http:")) {
    throw new Error("OIDC_ISSUER must be an https address outside the dev profile.");
  }

  // Keys and secrets first: the other adapters take their secrets from there.
  const kms = await buildKms(l);
  const identity = await buildIdentity(l, kms);
  const email = await buildEmail(l);
  const storage = await buildStorage(l, kms);
  const documentSources = await buildDocumentSources(l);
  const documentProcessing = await buildDocumentProcessing(l);
  const pdfRenderer = await buildPdfRenderer(l);
  // identity_external, email_in, logs, and model_gateway select nothing in Phase 1: magic links are
  // built in the service, inbound mail is Phase 2, logs go to stdout, and no AI feature ships yet.
  // Every identity_external the schema allows is built in, so only the other three can refuse.
  await nothingBuilt("email_in", spec.adapters.email_in, ["mailpit", "none"]);
  await nothingBuilt("logs", spec.adapters.logs, ["stdout"]);
  await nothingBuilt("model_gateway", spec.adapters.model_gateway, ["none"]);

  const ports: Ports = {
    clock: l.clock,
    identity,
    email,
    storage,
    kms,
    documentSources,
    documentProcessing,
    pdfRenderer,
  };
  return {
    name: spec.profile,
    defaults: spec.defaults,
    publicUrl: l.settings.OFRECORD_PUBLIC_URL,
    databaseUrl: l.settings.DATABASE_URL,
    defaultOrganizationSlug: l.settings.OFRECORD_ORGANIZATION,
    ports,
    http: [storage.http].filter((s): s is HttpSurface => s !== undefined),
  };
}

/** The service a profile's process runs: the API, the worker, and the scripts. */
export const serviceFor = (profile: Profile, db: Db) =>
  createService({
    db,
    ports: profile.ports,
    defaults: profile.defaults,
    publicUrl: profile.publicUrl,
  });
