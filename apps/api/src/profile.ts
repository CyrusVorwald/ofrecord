import { readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { chromiumPdfRenderer } from "@ofrecord/adapter-chromium";
import { CLAUDE, CLAUDE_TEXT, claudeModel, claudeText } from "@ofrecord/adapter-claude";
import { endpointModel, endpointTranscription } from "@ofrecord/adapter-endpoint";
import { fakeGoogle, googleCalendar } from "@ofrecord/adapter-google-calendar";
import { CHIRP, googleTranscription } from "@ofrecord/adapter-google-stt";
import { JEV, jevModel } from "@ofrecord/adapter-jev";
import {
  fileAuditFilings,
  fixtureContextSource,
  fixtureModel,
  fixtureText,
  localDocumentProcessing,
  localFolderSource,
  localKms,
  localStorage,
  mailpitEmail,
  readContextFixture,
} from "@ofrecord/adapter-local";
import { oidcIdentity } from "@ofrecord/adapter-oidc";
import { roleCredentials, sesEmail } from "@ofrecord/adapter-ses";
import { fakeSlack, slackChat, slackHost } from "@ofrecord/adapter-slack";
import {
  deviceTranscription,
  fixtureTranscription,
  platformTranscription,
} from "@ofrecord/adapter-speech";
import {
  clouds,
  type FakeTeams,
  fakeTeams,
  graphMeetings,
  graphOutlook,
  graphSearch,
  graphTeamsMessages,
  microsoftCalendar,
  microsoftTenantConsent,
  teamsChat,
  teamsTab,
} from "@ofrecord/adapter-teams";
import { rfc3161Timestamps } from "@ofrecord/adapter-tsa";
import type { Db } from "@ofrecord/db";
import {
  type ChatPort,
  type ChatPorts,
  type Clock,
  type HttpSurface,
  isPortError,
  type KmsPort,
  type ModelPort,
  type Ports,
  systemDomainRecords,
  type TextCompletionPort,
  type TranscriptionPort,
} from "@ofrecord/ports";
import { MAX_PDF_READ_BYTES, MAX_UPLOAD_BYTES } from "@ofrecord/schemas/limits";
import { createService, type ServiceDefaults, SIGN_UP_PER_DAY } from "@ofrecord/service";
import { type ProcessClock, processClock, startingShift } from "./clock.ts";
import { DELIVERY_REPORTS_PATH } from "./delivery-reports.ts";
import { type Env, parseEnv, repoRoot } from "./env.ts";
import {
  type AllowedServiceOf,
  allowedEndpointModel,
  allowedModelService,
  allowedRegistryService,
  allowedSpeechService,
  type ChatCloud,
  calendarReadingDefault,
  meetingCaptureDefault,
  type ProfileFile,
  parseProfileFile,
  participantLinks,
  platformNotifications,
  shapeOf,
  teamsSurface,
  timestampAnchors,
  timestampAuthority,
  timestampRevocationHosts,
  webhookDestinations,
} from "./profile-file.ts";

/**
 * The deployment profile selects adapters (docs/deployment-profiles.md, ADR 0006). This is the only
 * module that imports adapter packages. A profile file names an adapter for every port; this loader
 * builds the ones this build includes and refuses to start on any other.
 */
export interface Profile {
  name: string;
  /** The file's defaults, with the shape's filling what it leaves out. */
  defaults: ServiceDefaults & ProfileFile["defaults"];
  /** Where the browser reaches the app; signed URLs, the sign-in callback, and emailed links are built on it. */
  publicUrl: string;
  /** The build this process runs (`OFRECORD_RELEASE`). */
  release: string;
  /** The identity provider's issuer as configured (`OIDC_ISSUER`), which the demo signs its people in at. */
  oidcIssuer: string;
  /** Where the server listens and whether it serves the built web app, from the settings. */
  server: { port: number; webDist: string | null };
  databaseUrl: string;
  /** The most database sessions the process holds (`DATABASE_POOL_MAX`). */
  databasePoolMax: number;
  /** The server's clock: the database's time, which `main.ts` anchors it to (clock.ts). */
  clock: ProcessClock;
  /** The dev profile alone may shift its clock, at `/dev-clock` (app.ts). */
  devClock: boolean;
  /** The Organization a sign-in falls back to when the request names none; required for a single tree. */
  defaultOrganizationSlug: string | undefined;
  ports: Ports;
  /** Surfaces adapters serve themselves, mounted by the API. */
  http: HttpSurface[];
  /** The Teams app this deployment's package describes, where the profile selects Teams (ADR 0014). */
  teamsApp?: TeamsApp;
  /**
   * Self-serve sign-up (wave 7, OWN-2; DECISIONS.md): offered in the dev and SaaS shapes of many
   * Organization trees, never in a boundary install or a single tree; with how many proxies append
   * to `X-Forwarded-For` and where a government sign-up writes for an assisted install.
   */
  signUp: {
    offered: boolean;
    proxyHops: number | undefined;
    assistedInstallEmail: string | null;
    blockedDomains: readonly string[];
    /** Organizations a day per identity, mailbox, and domain; the owner's unless the file raises them. */
    perDay: { identity: number; mailbox: number; domain: number };
  };
}

/** What the Teams app package and the tab's page need to know of the profile's Teams. */
export interface TeamsApp {
  appId: string;
  /** `bot` draws approval cards; `tab` only opens OfRecord in Teams, with Graph notices. */
  surface: "bot" | "tab";
  /** The Teams clients that may frame the tab. */
  frameAncestors: string[];
  /**
   * Whether OfRecord reads a pasted Teams link with the app's own access (`context_sources` names
   * `teams`): the package then asks resource-specific consent, granted by a team's or chat's owner
   * when they add the app there (wave 6, slice K2).
   */
  readsMessages: boolean;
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
  "mail-report-signing": "ofrecord-dev-mail-report-signing",
  "teams-app-secret": "ofrecord-dev-teams-secret",
  "slack-client-secret": "ofrecord-dev-slack-client-secret",
  "slack-signing-secret": "ofrecord-dev-slack-signing-secret",
  "google-calendar-client-secret": "ofrecord-dev-google-calendar-secret",
};

/** The bot's application id the local fake Teams signs for, when the dev profile names none. */
const DEV_TEAMS_APP_ID = "00000000-0000-4000-8000-0000000000aa";
/** The tenant the local fake Teams signs its tab's sign-ins for, when the dev profile names none. */
const DEV_TEAMS_TENANT = "00000000-0000-4000-8000-0000000000bb";

/** The Slack app the local fake Slack knows, when the dev profile names none. */
const DEV_SLACK = { appId: "A0DEVAPP001", clientId: "1000000000.2000000000" };

/** Where Teams posts each activity, on the API process (chat.ts). */
export const TEAMS_MESSAGES_PATH = "/chat/teams/messages";

/** Slack's Interactivity URL: where it posts each press, on the API process (chat.ts). */
export const SLACK_ACTIONS_PATH = "/chat/slack/actions";

/** Slack's Event Subscriptions Request URL: where it posts `link_shared` (wave 7, CMP-7). */
export const SLACK_EVENTS_PATH = "/chat/slack/events";

/** What every port builder reads: the file's selections, the environment, and whether this is dev. */
interface Loading {
  spec: ProfileFile;
  settings: Env;
  env: Record<string, string | undefined>;
  dev: boolean;
  clock: Clock;
  /** The dev profile's fakes, built once and shared by every adapter that talks to them. */
  fakes: { teams?: FakeTeams; google?: ReturnType<typeof fakeGoogle> };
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
        signingKeyDir: resolve(l.settings.OFRECORD_DATA_DIR, "signing-keys"),
        secrets: { env: l.env, defaults: l.dev ? devSecrets : {} },
      }),
  });

/**
 * The trusted timestamp authority the Audit package's seal asks (wave 5; docs/deployment-profiles.md,
 * Timestamp authority): only the address the profile lists, or none, which the package then says.
 */
const buildTimestamps = (l: Loading) => {
  if (l.spec.adapters.timestamps === "none") return undefined;
  const url = timestampAuthority(l.spec);
  if (!url) throw new Error(`Profile ${l.spec.profile} names no timestamp authority.`);
  return rfc3161Timestamps({
    url,
    anchors: timestampAnchors(l.spec),
    revocationHosts: timestampRevocationHosts(l.spec),
  });
};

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

/**
 * The SES adapter's credentials (docs/deployment-profiles.md, Email): the role of the container
 * or instance, read again before it ends, as AWS advises, when no `ses-credentials` secret is set;
 * otherwise the secret's long-lived key, `accessKeyId:secretAccessKey`. Temporary credentials in
 * the secret are refused, since they would end within hours and nothing could read them again.
 * The role is read once here, so a process with neither refuses to start.
 */
async function sesCredentials(l: Loading, kms: KmsPort) {
  let secret: string;
  try {
    secret = await kms.getSecret("ses-credentials");
  } catch (error) {
    if (!isPortError(error, "unknown_secret")) throw error;
    const role = roleCredentials({ env: l.env });
    await role().catch((cause) => {
      throw new Error(
        `The ses adapter has no ses-credentials secret and could not read the container's or instance's role. ${(cause as Error).message}`,
      );
    });
    return role;
  }
  const [accessKeyId, secretAccessKey, sessionToken, ...rest] = secret.trim().split(":");
  if (!accessKeyId || !secretAccessKey || rest.length)
    throw new Error("The secret ses-credentials is accessKeyId:secretAccessKey.");
  if (sessionToken)
    throw new Error(
      "The secret ses-credentials holds temporary credentials, which end and are never read again. Leave it unset to use the container's or instance's role.",
    );
  return { accessKeyId, secretAccessKey };
}

const buildEmail = (l: Loading, kms: KmsPort) =>
  build("email_out", l.spec.adapters.email_out, {
    // A simulated failure is reported to this process's own listener, not the public URL, which
    // in dev is the web app's and proxies no `/hooks`; signed as the fake Slack signs its presses.
    mailpit: async () =>
      mailpitEmail({
        url: l.settings.MAILPIT_URL,
        from: l.settings.EMAIL_FROM,
        clock: l.clock,
        reports: {
          to: `http://127.0.0.1:${serverOf(l.settings).port}${DELIVERY_REPORTS_PATH}`,
          secret: await kms.getSecret("mail-report-signing"),
        },
      }),
    // SES in the profile's region, its SNS topic pinned; the credentials from `sesCredentials`.
    ses: async () => {
      const { SES_REGION: region, SES_TOPIC_ARN: topicArn } = l.settings;
      if (!region || !topicArn)
        throw new Error("The ses adapter needs SES_REGION and SES_TOPIC_ARN.");
      const credentials = await sesCredentials(l, kms);
      return sesEmail({
        region,
        topicArn,
        credentials,
        from: l.settings.EMAIL_FROM,
        ...(l.settings.SES_CONFIGURATION_SET
          ? { configurationSet: l.settings.SES_CONFIGURATION_SET }
          : {}),
        ...(l.settings.SES_URL ? { url: l.settings.SES_URL } : {}),
        now: () => l.clock.now(),
      });
    },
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
      local: () =>
        localFolderSource({ root: l.settings.OFRECORD_DOCUMENTS_DIR, maxBytes: MAX_UPLOAD_BYTES }),
    });
  }
  return sources;
}

/**
 * The context connectors (ADR 0014, section 7), one port per app. `fixture` is the dev profile's
 * pretend Teams, Outlook, and Slack, read from `dev/context-items.json`, calling nothing. `outlook`
 * and `teams` read Graph on the Teams app's registration in the profile's Teams cloud (the local
 * fake's recorded Graph in dev). Each port names its app; they are keyed by adapter, so the
 * fixture's pretend Outlook and Graph's both answer their own links.
 */
async function buildContextSources(
  l: Loading,
  kms: KmsPort,
): Promise<NonNullable<Ports["contextSources"]>> {
  const named = l.spec.adapters.context_sources;
  const sources: NonNullable<Ports["contextSources"]> = {};
  if (named.includes("fixture")) {
    const items = await readContextFixture(resolve(repoRoot, "dev/context-items.json"));
    sources["fixture.teams"] = fixtureContextSource("teams", ["chat_thread"], items);
    sources["fixture.outlook"] = fixtureContextSource("outlook", ["mail_thread"], items);
    sources["fixture.slack"] = fixtureContextSource("slack", ["chat_thread"], items);
  }
  if (!(named.includes("outlook") || named.includes("teams"))) return sources;
  const options = await microsoftContextOptions(l, kms);
  if (named.includes("outlook")) sources.outlook = graphOutlook(options);
  if (named.includes("teams")) sources.teams = graphTeamsMessages(options);
  return sources;
}

/** The Teams app's registration in the profile's Teams cloud, for Graph's context reads as anyone. */
async function microsoftContextOptions(l: Loading, kms: KmsPort) {
  const place = l.spec.meeting_platforms.teams ?? l.spec.chat.teams;
  if (!place) throw new Error("Microsoft 365 context needs a Teams cloud in the profile.");
  const { cloud, appId, tenantId } = teamsRegistration(l, place.cloud);
  return {
    cloud,
    appId,
    appSecret: await kms.getSecret("teams-app-secret"),
    clock: l.clock,
    ...(shapeOf(l.spec).many_tenants ? {} : { homeTenant: tenantId }),
  };
}

/**
 * Federated search as the person (ADR 0014, section 7), by provider: `microsoft`, Graph's search
 * over their mail, Teams, SharePoint, OneDrive, and calendar, on the same registration.
 */
async function buildContextSearch(
  l: Loading,
  kms: KmsPort,
): Promise<NonNullable<Ports["contextSearch"]>> {
  if (!l.spec.adapters.context_search.includes("microsoft")) return {};
  return { microsoft: graphSearch(await microsoftContextOptions(l, kms)) };
}

/** Each field of Claude's federation and the setting it is read from, every one of them needed. */
const federationSettings = {
  ruleId: "ANTHROPIC_FEDERATION_RULE_ID",
  organizationId: "ANTHROPIC_ORGANIZATION_ID",
  serviceAccountId: "ANTHROPIC_SERVICE_ACCOUNT_ID",
  workspaceId: "ANTHROPIC_WORKSPACE_ID",
  audience: "ANTHROPIC_IDENTITY_AUDIENCE",
} as const;
/** Claude's credentials by federation from the settings, or a refusal naming those unset. */
function federation(settings: Env) {
  const unset = Object.values(federationSettings).filter((name) => !settings[name]);
  if (unset.length) throw new Error(`The claude adapter's federation needs ${unset.join(", ")}.`);
  const read = Object.entries(federationSettings).map(([field, name]) => [field, settings[name]]);
  return {
    federation: Object.fromEntries(read) as Record<keyof typeof federationSettings, string>,
  };
}

/**
 * Typed decisions (A): none, the committed fixture, an endpoint the deployment authorized, or a
 * provider's adapter, `jev` or `claude`, only at the host, model, and region the profile lists (ADR
 * 0009), or the endpoint at the host and with the description it lists. None calls out at startup
 * to be built: a token exchange or an endpoint that fails then fails only the calls made meanwhile
 * (quality api C-5; owner, 2026-10-30).
 */
const buildModel = (l: Loading, kms: KmsPort) =>
  build<ModelPort | undefined>("model_decisions", l.spec.adapters.model_decisions, {
    none: () => undefined,
    jev: async () => {
      allowedModelService(l.spec, { adapter: "jev", ...JEV });
      return jevModel({ key: (await kms.getSecret("jev-key")).trim() });
    },
    claude: async () => {
      const entry = allowedModelService(l.spec, { adapter: "claude", ...CLAUDE });
      const credentials = await claudeCredentials(l, kms, entry);
      return claudeModel({ credentials });
    },
    fixture: () => fixtureModel({ source: resolve(repoRoot, "dev/model-answers.json") }),
    endpoint: async () => {
      const url = l.settings.MODEL_DECISIONS_URL;
      if (!url) throw new Error("The endpoint for model_decisions needs MODEL_DECISIONS_URL.");
      const entry = allowedEndpointModel(l.spec, new URL(url).hostname);
      const key = await kms.getSecret("model-decisions-key");
      return endpointModel({
        url,
        key,
        description: {
          model: entry.model,
          answerTypes: entry.answer_types,
          reportsConfidence: entry.reports_confidence,
          maxStateCharacters: entry.max_state_characters,
        },
      });
    },
  });

/** The `claude` adapter's credentials as the profile's entry names them: federation or the key. */
async function claudeCredentials(l: Loading, kms: KmsPort, entry: AllowedServiceOf<"claude">) {
  if (entry.credentials === "federation") return federation(l.settings);
  return {
    key: (await kms.getSecret("anthropic-key")).trim(),
    ...(l.settings.ANTHROPIC_WORKSPACE_ID && { workspaceId: l.settings.ANTHROPIC_WORKSPACE_ID }),
  };
}

// A word every 20 ms, so the assistant streams in dev as a model does.
const textFixture = () =>
  fixtureText({ source: resolve(repoRoot, "dev/assistant-replies.json"), wordMs: 20 });

/**
 * Text completion (ADR 0009, section 2): none, the committed replies, or Claude at the host the
 * profile lists. In dev, `claude` with no key configured serves the committed replies instead and
 * says so once, so a checkout runs the assistant with no secret and no key is ever committed.
 */
const buildText = (l: Loading, kms: KmsPort) =>
  build<TextCompletionPort | undefined>("model_text", l.spec.adapters.model_text, {
    none: () => undefined,
    fixture: textFixture,
    claude: async () => {
      const entry = allowedModelService(
        l.spec,
        { adapter: "claude", ...CLAUDE_TEXT },
        "model_text",
      );
      const credentials = await claudeCredentials(l, kms, entry).catch((error) => {
        if (l.dev && isPortError(error, "unknown_secret")) return null;
        throw error;
      });
      if (credentials === null) {
        console.log("No Anthropic key is configured: the committed replies serve text completion.");
        return textFixture();
      }
      return claudeText({ credentials });
    },
  });

/**
 * Transcription for meeting capture (ADR 0009, section 4): none, the scripted fixture the demo
 * meeting plays, a device's own text, Speech-to-Text at the host, model, and region the profile
 * lists, or the agency's endpoint at the host and with the model it lists. Neither needs a call at
 * startup to be built: with no token or the endpoint down, only the sessions started meanwhile fail
 * (quality api C-5; owner, 2026-10-30).
 */
const buildTranscription = (l: Loading, kms: KmsPort) =>
  build<TranscriptionPort | undefined>("transcription", l.spec.adapters.transcription, {
    none: () => undefined,
    fixture: () =>
      fixtureTranscription({
        script: JSON.parse(readFileSync(resolve(repoRoot, "dev/meeting-script.json"), "utf8")),
      }),
    device: () => deviceTranscription(),
    "google-stt": async () => {
      allowedSpeechService(l.spec, {
        adapter: "google-stt",
        host: CHIRP.host,
        model: CHIRP.model,
        region: CHIRP.location,
      });
      const project = l.settings.GOOGLE_STT_PROJECT;
      if (!project) throw new Error("The google-stt adapter needs GOOGLE_STT_PROJECT.");
      const token = l.dev ? await kms.getSecret("google-stt-token").catch(() => "") : "";
      return googleTranscription({ project, ...(token && { accessToken: token.trim() }) });
    },
    endpoint: async () => {
      const url = l.settings.SPEECH_ENDPOINT_URL;
      if (!url) throw new Error("The endpoint for transcription needs SPEECH_ENDPOINT_URL.");
      const entry = allowedSpeechService(l.spec, {
        adapter: "endpoint",
        host: new URL(url).hostname,
      });
      const key = await kms.getSecret("speech-endpoint-key");
      return endpointTranscription({ url, key: key.trim(), model: entry.model });
    },
  });

/**
 * Audit filings (docs/public-records-plan.md): none, a JSON file in the port's shape, or the FAC,
 * only at the host the profile lists. The `fac` builder is the plan's P4, taking `fac-key` through
 * the KMS port; until it lands this build checks the host and refuses it.
 */
const buildAuditFilings = (l: Loading) =>
  build<Ports["auditFilings"]>("audit_filings", l.spec.adapters.audit_filings, {
    none: () => undefined,
    file: () => {
      const path = l.settings.OFRECORD_AUDIT_FILINGS_FILE;
      if (!(path && statSync(path, { throwIfNoEntry: false })?.isFile()))
        throw new Error("The file adapter needs OFRECORD_AUDIT_FILINGS_FILE to name a file.");
      return fileAuditFilings({ path });
    },
    fac: () => {
      allowedRegistryService(l.spec, { adapter: "fac", host: "api.fac.gov" });
      throw new Error("Adapter fac for audit_filings is not included in this build.");
    },
  });

type Built = { port: ChatPort; surfaces: HttpSurface[]; teamsApp?: TeamsApp };

/**
 * Approval cards in Teams (ADR 0014): the Teams adapter in the profile's cloud. The local cloud is
 * the fake Teams the dev profile serves at `/fake-teams`, which the real adapter verifies as it
 * verifies Microsoft; every other cloud is Microsoft's, with the bot's id, home tenant, and secret
 * from the platform.
 */
async function buildTeams(
  l: Loading,
  kms: KmsPort,
  place: NonNullable<ProfileFile["chat"]["teams"]>,
): Promise<Built> {
  const appSecret = await kms.getSecret("teams-app-secret");
  const publicUrl = l.settings.OFRECORD_PUBLIC_URL;
  const tab = teamsSurface(l.spec.shape, place) === "tab";
  const { cloud, appId, tenantId } = teamsRegistration(l, place.cloud);
  const options = { cloud, appId, tenantId, appSecret, clock: l.clock, publicUrl };
  const port = tab ? teamsTab(options) : teamsChat(options);
  const teamsApp: TeamsApp = {
    appId,
    surface: tab ? "tab" : "bot",
    frameAncestors: cloud.frameAncestors,
    readsMessages: l.spec.adapters.context_sources.includes("teams"),
  };
  return { port, surfaces: [], teamsApp };
}

/** The dev profile's fake Teams, made once whichever adapter asks first. */
function localTeams(l: Loading): FakeTeams {
  const origin = new URL(l.settings.OFRECORD_PUBLIC_URL).origin;
  l.fakes.teams ??= fakeTeams({
    publicUrl: origin,
    appId: l.settings.TEAMS_APP_ID ?? DEV_TEAMS_APP_ID,
    botEndpoint: `${origin}${TEAMS_MESSAGES_PATH}`,
  });
  return l.fakes.teams;
}

/**
 * Teams' app registration in a cloud (ADR 0014; docs/deployment-profiles.md, Teams transcripts):
 * one for the commercial cloud and GCC, one in Azure Government for GCC High and DoD, named by
 * TEAMS_APP_ID and TEAMS_TENANT_ID; the local fake's in dev.
 */
function teamsRegistration(l: Loading, cloudName: ChatCloud) {
  const local = cloudName === "local";
  const appId = l.settings.TEAMS_APP_ID ?? (local ? DEV_TEAMS_APP_ID : undefined);
  const tenantId = l.settings.TEAMS_TENANT_ID ?? (local ? DEV_TEAMS_TENANT : undefined);
  if (!(appId && tenantId))
    throw new Error("The teams adapter needs TEAMS_APP_ID and TEAMS_TENANT_ID.");
  const cloud = cloudName === "local" ? localTeams(l).cloud : clouds[cloudName];
  return { cloud, appId, tenantId };
}

/**
 * Teams transcripts through Graph and Outlook calendars (wave 6, slice C) on the Teams app's
 * registration in the profile's cloud. In SaaS the app serves every customer's tenant, each named by
 * its administrator; a deployment the customer runs reads its own tenant, TEAMS_TENANT_ID.
 */
async function buildMeetingPlatforms(l: Loading, kms: KmsPort) {
  const place = l.spec.meeting_platforms.teams ?? l.spec.chat.teams;
  const wantsTeams = l.spec.adapters.meeting_platforms.includes("teams");
  const wantsOutlook = l.spec.adapters.calendars.includes("microsoft");
  if (!(place && (wantsTeams || wantsOutlook))) return {};
  const { cloud, appId, tenantId } = teamsRegistration(l, place.cloud);
  const appSecret = await kms.getSecret("teams-app-secret");
  const shared = shapeOf(l.spec).many_tenants;
  return {
    ...(wantsTeams && {
      teams: graphMeetings({
        cloud,
        cloudName: place.cloud,
        appId,
        appSecret,
        clock: l.clock,
        ...(shared ? {} : { homeTenant: tenantId }),
      }),
    }),
    ...(wantsOutlook && { microsoft: microsoftCalendar({ cloud, appId, appSecret }) }),
  };
}

/**
 * How an Organization claims its Microsoft tenant (static review SB-1): where the Teams app's
 * registration serves many tenants, SaaS and the dev profile's fake, by its administrator's
 * consent on the registration in the profile's cloud. A deployment the customer runs reads its own
 * TEAMS_TENANT_ID and offers none.
 */
async function buildMicrosoftTenant(l: Loading, kms: KmsPort) {
  const place = l.spec.meeting_platforms.teams ?? l.spec.chat.teams;
  const microsoftApps =
    l.spec.adapters.meeting_platforms.includes("teams") ||
    l.spec.adapters.calendars.includes("microsoft") ||
    l.spec.adapters.context_sources.some((s) => s === "outlook" || s === "teams") ||
    l.spec.adapters.context_search.includes("microsoft");
  if (!(place && microsoftApps && shapeOf(l.spec).tenant_consent)) return undefined;
  const { cloud, appId } = teamsRegistration(l, place.cloud);
  const appSecret = await kms.getSecret("teams-app-secret");
  return microsoftTenantConsent({ cloud, appId, appSecret, clock: l.clock });
}

/** People's Google calendars, read only, on the OAuth client the environment names; the fake's in dev. */
async function buildGoogleCalendar(l: Loading, kms: KmsPort) {
  if (!l.spec.adapters.calendars.includes("google")) return undefined;
  const clientId = l.settings.GOOGLE_CALENDAR_CLIENT_ID ?? (l.dev ? "ofrecord-dev" : undefined);
  if (!clientId) throw new Error("The google calendar needs GOOGLE_CALENDAR_CLIENT_ID.");
  const clientSecret = await kms.getSecret("google-calendar-client-secret");
  if (!l.dev || l.settings.GOOGLE_CALENDAR_CLIENT_ID)
    return googleCalendar({ clientId, clientSecret });
  l.fakes.google ??= fakeGoogle(l.settings.OFRECORD_PUBLIC_URL);
  return googleCalendar({ clientId, clientSecret, hosts: l.fakes.google.hosts });
}

/**
 * Approval cards in Slack (ADR 0014): the Slack adapter on the profile's host, `slack.com` or
 * GovSlack's `slack-gov.com`, with the app's client id and id from the environment and its client
 * and signing secrets through the KMS port. The local host is the fake Slack the dev profile
 * serves at `/fake-slack`, which signs its deliveries with the same signing secret.
 */
async function buildSlack(
  l: Loading,
  kms: KmsPort,
  place: NonNullable<ProfileFile["chat"]["slack"]>,
): Promise<Built> {
  const clientSecret = await kms.getSecret("slack-client-secret");
  const signingSecret = await kms.getSecret("slack-signing-secret");
  if (place.host === "local") {
    const appId = l.settings.SLACK_APP_ID ?? DEV_SLACK.appId;
    const clientId = l.settings.SLACK_CLIENT_ID ?? DEV_SLACK.clientId;
    const origin = new URL(l.settings.OFRECORD_PUBLIC_URL).origin;
    const fake = fakeSlack({
      publicUrl: origin,
      appId,
      clientId,
      clientSecret,
      signingSecret,
      actionsEndpoint: `${origin}${SLACK_ACTIONS_PATH}`,
      eventsEndpoint: `${origin}${SLACK_EVENTS_PATH}`,
    });
    const port = slackChat({
      host: fake.host,
      appId,
      clientId,
      clientSecret,
      signingSecret,
      clock: l.clock,
    });
    return { port, surfaces: [fake.surface] };
  }
  const { SLACK_APP_ID: appId, SLACK_CLIENT_ID: clientId } = l.settings;
  if (!(appId && clientId))
    throw new Error("The slack adapter needs SLACK_APP_ID and SLACK_CLIENT_ID.");
  const port = slackChat({
    host: slackHost(place.host),
    appId,
    clientId,
    clientSecret,
    signingSecret,
    clock: l.clock,
  });
  return { port, surfaces: [] };
}

/** Approval cards in each chat platform the profile selects (ADR 0014), and their fakes in dev. */
async function buildChat(
  l: Loading,
  kms: KmsPort,
): Promise<{ ports?: ChatPorts; surfaces: HttpSurface[]; teamsApp?: TeamsApp }> {
  const ports: ChatPorts = {};
  const surfaces: HttpSurface[] = [];
  let teamsApp: TeamsApp | undefined;
  const { teams, slack } = l.spec.chat;
  for (const platform of l.spec.adapters.chat) {
    const built =
      platform === "teams" && teams
        ? await buildTeams(l, kms, teams)
        : platform === "slack" && slack
          ? await buildSlack(l, kms, slack)
          : undefined;
    if (!built) continue;
    ports[platform] = built.port;
    surfaces.push(...built.surfaces);
    teamsApp ??= built.teamsApp;
  }
  return {
    ...(Object.keys(ports).length ? { ports } : {}),
    surfaces,
    ...(teamsApp ? { teamsApp } : {}),
  };
}

/** Extend is the planned hosted choice (docs/documents.md); no build includes it yet. */
const buildDocumentProcessing = (l: Loading) =>
  build("document_processing", l.spec.adapters.document_processing, {
    local: () => localDocumentProcessing({ maxPdfBytes: MAX_PDF_READ_BYTES }),
  });

/** The Audit package PDF; the browser starts on the first render, in the worker. */
const buildPdfRenderer = (l: Loading) =>
  build("pdf_renderer", l.spec.adapters.pdf_renderer, {
    chromium: () => {
      const { sandbox } = l.spec.pdf_renderer;
      if (!sandbox)
        console.log(
          "The PDF renderer runs Chromium without its OS sandbox, as this deployment's profile sets.",
        );
      return chromiumPdfRenderer({
        ...(l.settings.CHROMIUM_PATH ? { executablePath: l.settings.CHROMIUM_PATH } : {}),
        sandbox,
      });
    },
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
  // The dev allowances and secrets are the dev profile's alone.
  if ((spec.shape === "dev") !== (spec.profile === "dev")) {
    throw new Error(
      `Profile ${spec.profile} cannot be of shape ${spec.shape}; only dev is, and dev is no other.`,
    );
  }
  return spec;
}

/** Settings the profile needs, and addresses that are https outside dev with no password. */
function checkSettings(l: Loading): void {
  if (l.spec.organization_mode === "single-tree" && !l.settings.OFRECORD_ORGANIZATION) {
    throw new Error(
      "A single-tree profile needs OFRECORD_ORGANIZATION, the slug of its one organization.",
    );
  }
  // Plain HTTP is a development convenience and nothing else; an address never carries a password.
  for (const name of [
    "OIDC_ISSUER",
    "MODEL_DECISIONS_URL",
    "SES_URL",
    "SPEECH_ENDPOINT_URL",
  ] as const) {
    const url = URL.parse(l.settings[name] ?? "");
    const secure = url?.protocol === "https:" || url?.protocol === "wss:";
    if (url && ((!l.dev && !secure) || url.username || url.password))
      throw new Error(`${name} must be https outside dev, with no user name or password.`);
  }
  // Behind a proxy every socket peer is the proxy, so sign-up's limit per address would be one for
  // everyone; SaaS runs behind one, so it must say how many entries its proxies append.
  if (
    shapeOf(l.spec).behind_proxy &&
    signUpOffered(l.spec) &&
    l.settings.OFRECORD_PROXY_HOPS === undefined
  )
    throw new Error(
      "A SaaS profile that offers sign-up needs OFRECORD_PROXY_HOPS, how many X-Forwarded-For entries its proxies append (2 behind Google's external Application Load Balancer).",
    );
}

/** Self-serve sign-up is offered where the shape offers it, in many trees, nowhere else (DECISIONS.md). */
const signUpOffered = (spec: Pick<ProfileFile, "shape" | "organization_mode">) =>
  shapeOf(spec).sign_up && spec.organization_mode === "multi-tree";

/** What sign-up reads of the profile and the environment. */
const signUpOf = (l: Loading): Profile["signUp"] => ({
  offered: signUpOffered(l.spec),
  proxyHops: l.settings.OFRECORD_PROXY_HOPS,
  assistedInstallEmail: l.settings.OFRECORD_ASSISTED_INSTALL_EMAIL ?? null,
  blockedDomains: l.settings.OFRECORD_BLOCKED_SIGNUP_DOMAINS ?? [],
  perDay: l.spec.defaults.sign_up_per_day ?? SIGN_UP_PER_DAY,
});

/** Why a process with no profile named does not start, and how to name one. */
export const NO_PROFILE =
  "OFRECORD_PROFILE is not set. Set it to a profile in apps/api/profiles, or the path of a profile file. For local development, copy .env.example to .env, which sets it to dev.";

/**
 * Refuses a command that writes development data under any profile but dev (quality api C-9), so
 * `pnpm seed` or `pnpm demo` run against a pilot or production database writes nothing.
 */
export function requireDevProfile(profile: Pick<Profile, "name">): void {
  if (profile.name !== "dev")
    throw new Error(
      `This command writes development data, so it runs under the dev profile only, and OFRECORD_PROFILE names ${profile.name}.`,
    );
}

export async function loadProfile({
  env = process.env,
  name = env.OFRECORD_PROFILE,
  profilesDir = resolve(import.meta.dirname, "../profiles"),
}: LoadProfileOptions = {}): Promise<Profile> {
  // No default: a forgotten variable must not run a process with dev's allowances (C-1).
  if (!name) throw new Error(NO_PROFILE);
  const spec = readProfileFile(name, profilesDir);
  const dev = spec.profile === "dev";
  const settings = parseEnv(env, { dev });
  // A port for testability; the server's follows the database's time (clock.ts).
  const clock = processClock(startingShift(settings.OFRECORD_DEV_CLOCK_SHIFT, dev));
  const l: Loading = { spec, settings, env, dev, clock, fakes: {} };
  checkSettings(l);

  // Keys and secrets first: the other adapters take their secrets from there.
  const kms = await buildKms(l);
  const model = await buildModel(l, kms);
  const text = await buildText(l, kms);
  const identity = await buildIdentity(l, kms);
  const email = await buildEmail(l, kms);
  const storage = await buildStorage(l, kms);
  const documentSources = await buildDocumentSources(l);
  const contextSources = await buildContextSources(l, kms);
  const contextSearch = await buildContextSearch(l, kms);
  const documentProcessing = await buildDocumentProcessing(l);
  const pdfRenderer = await buildPdfRenderer(l);
  const auditFilings = await buildAuditFilings(l);
  const timestamps = buildTimestamps(l);
  const chat = await buildChat(l, kms);
  const transcription = await buildTranscription(l, kms);
  const { teams: meetingTeams, microsoft } = await buildMeetingPlatforms(l, kms);
  const google = await buildGoogleCalendar(l, kms);
  const calendars = { ...(microsoft && { microsoft }), ...(google && { google }) };
  const microsoftTenant = await buildMicrosoftTenant(l, kms);
  // identity_external, email_in, and logs select no adapter yet: magic links are built in the
  // service, and identity_external only turns External Participants' links on or off
  // (`external_participant_links`); inbound mail is Phase 2, and logs go to stdout. Every
  // identity_external the schema allows is built in, so only the other two refuse; text
  // completion's `endpoint` is refused by its builder until an agency's endpoint is wired.
  await nothingBuilt("email_in", spec.adapters.email_in, ["mailpit", "none"]);
  await nothingBuilt("logs", spec.adapters.logs, ["stdout"]);

  const ports: Ports = {
    clock: l.clock,
    identity,
    email,
    storage,
    kms,
    documentSources,
    contextSources,
    contextSearch,
    documentProcessing,
    pdfRenderer,
    ...(model && { model }),
    ...(text && { text }),
    ...(auditFilings && { auditFilings }),
    ...(timestamps && { timestamps }),
    ...(chat.ports && { chat: chat.ports }),
    ...(transcription && { transcription }),
    transcripts: (platform) => platformTranscription({ platform }),
    ...(meetingTeams && { meetingPlatforms: { teams: meetingTeams } }),
    ...(Object.keys(calendars).length && { calendars }),
    ...(microsoftTenant && { microsoftTenant }),
    // Every profile resolves names for its own mail and identity provider; a domain's TXT records
    // verify the domains an Organization lets people join by (owner, 22 October).
    domainRecords: systemDomainRecords(),
  };
  const shape = shapeOf(spec);
  const signUp = signUpOf(l);
  return {
    name: spec.profile,
    defaults: {
      ...spec.defaults,
      sign_in: {
        provider: spec.adapters.identity,
        issuer_host: new URL(l.settings.OIDC_ISSUER).host,
      },
      sign_up: { offered: signUp.offered, blocked_domains: signUp.blockedDomains },
      checks_ceiling: spec.defaults.checks_ceiling ?? shape.checks_ceiling,
      checks_organization_default: shape.organization_default,
      external_participant_links: participantLinks(spec),
      mcp_enabled: spec.defaults.mcp_enabled ?? shape.mcp,
      oauth_metadata_documents: shape.mcp,
      webhook_destinations: webhookDestinations(spec),
      meeting_capture: meetingCaptureDefault(spec),
      calendar_reading: calendarReadingDefault(spec),
      platform_notifications: platformNotifications(spec),
      deployment_shape: spec.shape,
    },
    publicUrl: l.settings.OFRECORD_PUBLIC_URL,
    release: l.settings.OFRECORD_RELEASE,
    oidcIssuer: l.settings.OIDC_ISSUER,
    server: serverOf(l.settings),
    databaseUrl: l.settings.DATABASE_URL,
    databasePoolMax: l.settings.DATABASE_POOL_MAX,
    clock,
    devClock: dev,
    defaultOrganizationSlug: l.settings.OFRECORD_ORGANIZATION,
    ports,
    http: [storage.http, l.fakes.teams?.surface, ...chat.surfaces, l.fakes.google?.surface].filter(
      (s): s is HttpSurface => s !== undefined,
    ),
    ...(chat.teamsApp ? { teamsApp: chat.teamsApp } : {}),
    signUp,
  };
}

/** Where the server listens, and the built web app it serves in production (docs/deployment-profiles.md). */
function serverOf(settings: Env): Profile["server"] {
  const production = settings.NODE_ENV === "production";
  return {
    // PORT, as a host or CI sets it, wins over API_PORT, the checkout's slot in .env.
    port: settings.PORT ?? settings.API_PORT ?? 3001,
    webDist: production ? (settings.WEB_DIST ?? resolve(repoRoot, "apps/web/dist")) : null,
  };
}

/** The service a profile's process runs: the API, the worker, and the scripts. */
export const serviceFor = (profile: Profile, db: Db) =>
  createService({
    db,
    ports: profile.ports,
    defaults: profile.defaults,
    publicUrl: profile.publicUrl,
    release: profile.release,
  });
