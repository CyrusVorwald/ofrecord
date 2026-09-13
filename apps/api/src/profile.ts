import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { localFolderSource, localKms, localStorage, mailpitEmail } from "@ofrecord/adapter-local";
import { oidcIdentity } from "@ofrecord/adapter-oidc";
import type { Clock, HttpSurface, Ports } from "@ofrecord/ports";
import { type Env, parseEmailAddress, parseEnv } from "./env.ts";
import { type ProfileFile, parseProfileFile } from "./profile-file.ts";

/**
 * The deployment profile selects adapters (docs/deployment-profiles.md, ADR 0006). This is the only
 * module that imports adapter packages. A profile file names an adapter for every port; this loader
 * builds the ones this build includes and refuses to start on any other.
 */
export interface Profile {
  name: string;
  organizationMode: ProfileFile["organization_mode"];
  defaults: ProfileFile["defaults"];
  /** Where the browser reaches the app; signed URLs, the sign-in callback, and emailed links are built on it. */
  publicUrl: string;
  ports: Ports;
  /** Surfaces adapters serve themselves, mounted by the API. */
  http: HttpSurface[];
}

/** The clock is a port for testability, not an environment-varying dependency, so it lives here. */
export const systemClock: Clock = { now: () => new Date() };

export interface LoadProfileOptions {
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

const notBuilt = (port: string, adapter: string) =>
  new Error(`Adapter ${adapter} for ${port} is not included in this build.`);

export async function loadProfile({
  name = process.env.OFRECORD_PROFILE ?? "dev",
  env = process.env,
  profilesDir = resolve(import.meta.dirname, "../profiles"),
}: LoadProfileOptions = {}): Promise<Profile> {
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
  const dev = spec.profile === "dev";
  const settings = parseEnv(env, { dev });
  const clock = systemClock;

  // Keys and secrets first: the other adapters take their secrets from here.
  const kms = build("kms", spec.adapters.kms, {
    local: () =>
      localKms({
        keyFile: resolve(settings.OFRECORD_DATA_DIR, "local.key"),
        secrets: { env, defaults: dev ? devSecrets : {} },
      }),
  });

  const identity = await buildAsync("identity", spec.adapters.identity, {
    oidc: async () =>
      oidcIdentity({
        issuer: settings.OIDC_ISSUER,
        clientId: settings.OIDC_CLIENT_ID,
        clientSecret: await kms.getSecret("oidc-client-secret"),
        clock,
        // Plain HTTP to the identity provider is a development convenience and nothing else.
        allowInsecureRequests: dev && settings.OIDC_ISSUER.startsWith("http:"),
      }),
  });

  const email = build("email_out", spec.adapters.email_out, {
    mailpit: () =>
      mailpitEmail({ url: settings.MAILPIT_URL, from: parseEmailAddress(settings.EMAIL_FROM) }),
  });

  const storage = await buildAsync("storage", spec.adapters.storage, {
    local: async () =>
      localStorage({
        root: resolve(settings.OFRECORD_DATA_DIR, "storage"),
        publicBaseUrl: settings.OFRECORD_PUBLIC_URL,
        secret: await kms.getSecret("storage-signing"),
        clock,
      }),
  });

  const documentSources: Ports["documentSources"] = {};
  for (const source of spec.adapters.document_sources) {
    documentSources[source] = build("document_sources", source, {
      local: () => localFolderSource({ root: settings.OFRECORD_DOCUMENTS_DIR }),
    });
  }

  const model = build("model_gateway", spec.adapters.model_gateway, { none: () => undefined });

  // identity_external, email_in, and logs select nothing in Phase 1: magic links are built in the
  // service, inbound mail is Phase 2, and logs go to stdout.
  check("identity_external", spec.adapters.identity_external, ["magic-link", "none"]);
  check("email_in", spec.adapters.email_in, ["mailpit", "none"]);
  check("logs", spec.adapters.logs, ["stdout"]);

  const ports: Ports = {
    clock,
    identity,
    email,
    storage,
    kms,
    documentSources,
    ...(model ? { model } : {}),
  };
  const http = [storage.http].filter((s): s is HttpSurface => s !== undefined);
  return {
    name: spec.profile,
    organizationMode: spec.organization_mode,
    defaults: spec.defaults,
    publicUrl: settings.OFRECORD_PUBLIC_URL,
    ports,
    http,
  };
}

function build<T>(port: string, adapter: string, factories: Record<string, () => T>): T {
  const factory = factories[adapter];
  if (!factory) throw notBuilt(port, adapter);
  return factory();
}

async function buildAsync<T>(
  port: string,
  adapter: string,
  factories: Record<string, () => Promise<T>>,
): Promise<T> {
  const factory = factories[adapter];
  if (!factory) throw notBuilt(port, adapter);
  return factory();
}

function check(port: string, adapter: string, built: string[]) {
  if (!built.includes(adapter)) throw notBuilt(port, adapter);
}

export type { Env };
