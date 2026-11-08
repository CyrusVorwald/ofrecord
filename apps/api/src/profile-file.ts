import { X509Certificate } from "node:crypto";
import { answerTypes, fromPem } from "@ofrecord/ports";
import { type ChecksCeiling, checksCeilings } from "@ofrecord/schemas";
import { type ChatPlatform, chatPlatformNames } from "@ofrecord/schemas/lists";
import { z } from "zod";

/**
 * The shape of a profile file (docs/deployment-profiles.md). Adapter names are the selections the
 * specification lists; which of them this build includes is the loader's check, not the schema's.
 */
const adapterNames = {
  identity: ["oidc", "workos"],
  identity_external: ["magic-link", "none"],
  email_out: ["mailpit", "ses", "graph", "smtp"],
  email_in: ["mailpit", "graph", "none"],
  storage: ["local", "gcs"],
  kms: ["local", "cloud-kms"],
  document_sources: ["local", "graph", "drive", "box"],
  document_processing: ["local", "extend"],
  pdf_renderer: ["chromium"],
  model_text: ["none", "fixture", "claude", "endpoint"],
  model_decisions: ["none", "fixture", "jev", "claude", "endpoint"],
  audit_filings: ["none", "file", "fac"],
  logs: ["stdout", "otel"],
  chat: ["teams", "slack"],
  timestamps: ["none", "rfc3161"],
  transcription: ["none", "fixture", "device", "google-stt", "endpoint"],
  /**
   * Context connectors (ADR 0014, section 7): `fixture`, the dev profile's pretend apps; `outlook`
   * and `teams`, Outlook mail and Teams messages through Graph on the Teams app's registration.
   */
  context_sources: ["fixture", "outlook", "teams"],
  /** Federated search as the person (ADR 0014, section 7): `microsoft`, Graph's search. */
  context_search: ["microsoft"],
  meeting_platforms: ["teams"],
  calendars: ["microsoft", "google"],
} as const;

/**
 * Where Teams is (ADR 0014; docs/deployment-profiles.md, Teams): Microsoft's commercial cloud, GCC,
 * GCC High, or DoD, or `local`, the fake Teams the dev profile serves itself.
 */
const chatClouds = ["commercial", "gcc", "gcc-high", "dod", "local"] as const;
export type ChatCloud = (typeof chatClouds)[number];

/**
 * Where Slack is (ADR 0014; docs/deployment-profiles.md, Slack): commercial Slack, GovSlack, or
 * `local`, the fake Slack the dev profile serves itself.
 */
const slackHosts = ["slack.com", "slack-gov.com", "local"] as const;

type ModelDecisions = (typeof adapterNames.model_decisions)[number];
type ModelText = (typeof adapterNames.model_text)[number];
type IdentityExternal = (typeof adapterNames.identity_external)[number];
type AuditFilings = (typeof adapterNames.audit_filings)[number];
type Transcription = (typeof adapterNames.transcription)[number];

/** What one deployment shape allows and defaults to: one row of `shapes`. */
interface ShapeRule {
  /** The typed-decision adapters it may select (docs/deployment-profiles.md, Checks per shape). */
  model_decisions: readonly ModelDecisions[];
  /** The text completion adapters, in SaaS only under a provider's signed terms (ADR 0009, section 1). */
  model_text: readonly ModelText[];
  /** `checks_ceiling` when the file leaves it out. */
  checks_ceiling: ChecksCeiling;
  /** What an Organization with no ceiling of its own is at; a deployment the customer runs opts in. */
  organization_default: "profile" | "off";
  /**
   * Whether MCP is served when the file says nothing (MCP per shape), and whether clients may name
   * themselves by a metadata document OfRecord reads, an outbound call a boundary does not make.
   */
  mcp: boolean;
  /**
   * Where a webhook or a callback may send (ADR 0014, section 2; Webhooks per shape): local
   * receivers too, over http; any public host over https, never a private or reserved address; or
   * only the hosts `allowed_services.webhooks` lists, inside the agency's network or out, over https.
   */
  webhooks: "local" | "public" | "listed";
  /** External Participants' links when the file leaves `identity_external` out (2): off where an approving agency must turn them on. */
  identity_external: IdentityExternal;
  /** The audit filings adapters it may select: a boundary calls nothing outside it, so a file or nothing (docs/public-records-plan.md). */
  audit_filings: readonly AuditFilings[];
  /**
   * The transcription adapters it may select: SaaS relays to Speech-to-Text or takes a device's
   * text; a boundary takes a device's text, its agency's own endpoint, or Speech-to-Text only once
   * the agency's authorization lists it, which the profile then lists too (question 38).
   */
  transcription: readonly Transcription[];
  /**
   * A shape the customer runs inside its own boundary: a chat platform reaches it only by a path
   * the agency authorized, and it calls no public Google service.
   */
  boundary: boolean;
  /** The local fakes (Teams, Slack, Graph, the context fixture) the dev profile serves itself. */
  local_fakes: boolean;
  /** Where Slack may be: any host, GovSlack alone (FedRAMP High, Impact Level 4), or none (IL5). */
  slack: "any" | "govslack" | "none";
  /** Self-serve sign-up where `organization_mode` is `multi-tree` (Self-serve sign-up per shape). */
  sign_up: boolean;
  /** Runs behind a proxy, so sign-up's limit per address needs `OFRECORD_PROXY_HOPS`. */
  behind_proxy: boolean;
  /** The Teams app's registration serves many tenants, so Graph is asked with no home tenant. */
  many_tenants: boolean;
  /** An Organization claims its Microsoft tenant by its administrator's consent (static review SB-1). */
  tenant_consent: boolean;
  /** Meeting capture where an Organization sets none (wave 6): a transcript, or off until turned on. */
  meeting_capture: "transcript" | "off";
  /** Whether people may connect a calendar where the Organization sets nothing. */
  calendar_reading: boolean;
  /** Whether a meeting platform may tell it a transcript is ready; a boundary takes nothing inbound and asks after the meeting ends (ADR 0005). */
  platform_notifications: boolean;
}

/** The rows the dev and SaaS shapes share apart from their adapters, defaults, and fakes. */
const hosted = {
  boundary: false,
  slack: "any",
  sign_up: true,
  tenant_consent: true,
  meeting_capture: "transcript",
  calendar_reading: true,
  platform_notifications: true,
} as const;

/** The rows every boundary shape shares. */
const inBoundary = {
  model_decisions: ["endpoint", "none"],
  model_text: ["endpoint", "none"],
  organization_default: "off",
  mcp: false,
  webhooks: "listed",
  audit_filings: ["file", "none"],
  transcription: ["device", "endpoint", "google-stt", "none"],
  boundary: true,
  local_fakes: false,
  sign_up: false,
  behind_proxy: false,
  many_tenants: false,
  tenant_consent: false,
  meeting_capture: "off",
  calendar_reading: false,
  platform_notifications: false,
} as const;

/**
 * What differs between deployment shapes, in one place: each row is what the shape allows and what
 * it defaults to. docs/deployment-profiles.md prints its per-shape tables from these rows (Checks,
 * Self-serve sign-up, MCP, Webhooks per shape).
 */
export const shapes = {
  dev: {
    ...hosted,
    model_decisions: ["fixture", "endpoint", "jev", "claude", "none"],
    model_text: ["fixture", "claude", "endpoint", "none"],
    checks_ceiling: "decide",
    organization_default: "profile",
    mcp: true,
    webhooks: "local",
    identity_external: "magic-link",
    audit_filings: adapterNames.audit_filings,
    transcription: adapterNames.transcription,
    local_fakes: true,
    behind_proxy: false,
    many_tenants: false,
  },
  saas: {
    ...hosted,
    model_decisions: ["jev", "claude", "none"],
    model_text: ["claude", "none"],
    checks_ceiling: "require",
    organization_default: "profile",
    mcp: true,
    webhooks: "public",
    identity_external: "magic-link",
    audit_filings: ["fac", "file", "none"],
    transcription: ["google-stt", "device", "none"],
    local_fakes: false,
    behind_proxy: true,
    many_tenants: true,
  },
  "state-local": {
    ...inBoundary,
    checks_ceiling: "advise",
    identity_external: "magic-link",
    slack: "any",
  },
  "federal-civilian": {
    ...inBoundary,
    checks_ceiling: "require",
    identity_external: "none",
    slack: "govslack",
  },
  il5: { ...inBoundary, checks_ceiling: "off", identity_external: "none", slack: "none" },
} as const satisfies Record<string, ShapeRule>;
type Shape = keyof typeof shapes;

/** A file's shape's row. */
export const shapeOf = (spec: Pick<ProfileFile, "shape">): ShapeRule => shapes[spec.shape];

/** Meeting capture where an Organization sets none (wave 6; DECISIONS.md, ADR 0018 group). */
export const meetingCaptureDefault = (spec: ProfileFile) => shapeOf(spec).meeting_capture;

/** The destinations a profile's webhooks and callbacks may reach. */
export function webhookDestinations(spec: ProfileFile) {
  const kind = shapeOf(spec).webhooks;
  if (kind === "local") return { hosts: null, private_addresses: true, http: true };
  if (kind === "public") return { hosts: null, private_addresses: false, http: false };
  return {
    hosts: spec.allowed_services.webhooks.map((w) => w.host),
    private_addresses: true,
    http: false,
  };
}

type Listing = "model_decisions" | "model_text" | "audit_filings";
/**
 * The adapters that call a provider the profile must list (ADR 0009, ADR 0010), by port. Text
 * completion's `endpoint` has no entry to list until an agency's endpoint is wired, so its builder
 * refuses it, not the parse.
 */
const listed: Record<Listing, readonly string[]> = {
  model_decisions: ["jev", "claude", "endpoint"],
  model_text: ["claude"],
  audit_filings: ["fac"],
};

/**
 * Where a listed adapter may call: its provider's host name, with no scheme, port, or path, the
 * pinned model, the region, and for `claude` how it holds its credentials.
 */
const provider = {
  host: z
    .string()
    .regex(/^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/),
  model: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/),
  region: z.enum(["us"]),
};
const registryService = z.strictObject({ adapter: z.literal("fac"), host: provider.host });
/**
 * The model an agency's own endpoint serves, as the profile records it (owner, 2026-10-30;
 * quality api C-5): the port describes it with no call at startup, and the endpoint naming another
 * is refused.
 */
const pinnedModel = z.strictObject({ name: z.string().min(1), version: z.string().min(1) });
/**
 * Where a transcription adapter that calls out may call (ADR 0009, section 4): Speech-to-Text's
 * regional host with the pinned model and region, or the agency's own endpoint's host.
 */
const speechService = z.discriminatedUnion("adapter", [
  z.strictObject({
    adapter: z.literal("google-stt"),
    ...provider,
    // Google names its models with an underscore, as `chirp_3`.
    model: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/),
  }),
  z.strictObject({ adapter: z.literal("endpoint"), host: provider.host, model: pinnedModel }),
]);
type SpeechService = z.infer<typeof speechService>;
/** Whether every PEM block is a certificate Node reads, and there is at least one. */
function certificatesIn(text: string): boolean {
  const certificates = fromPem("CERTIFICATE", text);
  return (
    certificates.length > 0 &&
    certificates.every((c) => {
      try {
        return Boolean(new X509Certificate(c));
      } catch {
        return false;
      }
    })
  );
}

/**
 * A timestamp authority (RFC 3161; wave 5): the one address the `rfc3161` adapter posts to, and
 * the authority certificate a token must chain to, pinned as PEM (its root, as DigiCert's Trusted
 * Root G4, or a CA under it). Most authorities serve plain HTTP, which is safe because each token is
 * verified against that pin; the address carries its path.
 */
const timestampService = z.strictObject({
  adapter: z.literal("rfc3161"),
  url: z
    .url({ protocol: /^https?$/, error: "Name the authority's http or https address." })
    .max(2048),
  trust_anchors: z
    .string()
    .max(65_536)
    .refine(certificatesIn, "Give the authority's root certificate, or a CA under it, as PEM."),
  /**
   * The hosts the authority's certificates name for OCSP and CRLs (`ocsp.digicert.com`,
   * `crl3.digicert.com`), which the adapter alone may call to gather the seal's long-term
   * validation data (PAdES B-LT); a certificate naming another refuses the seal.
   */
  revocation_hosts: z.array(provider.host).max(8).default([]),
});
const allowedService = z.discriminatedUnion("adapter", [
  z.strictObject({ adapter: z.literal("jev"), ...provider }),
  z.strictObject({
    adapter: z.literal("claude"),
    ...provider,
    credentials: z.enum(["federation", "key"]),
  }),
  /**
   * The agency's own typed-decision endpoint: its host and the description it serves, pinned, as
   * `jev` and `claude` pin their model (owner, 2026-10-30; quality api C-5).
   */
  z.strictObject({
    adapter: z.literal("endpoint"),
    host: provider.host,
    model: pinnedModel,
    answer_types: z.array(z.enum(answerTypes)).min(1),
    reports_confidence: z.boolean(),
    max_state_characters: z.int().min(1),
  }),
]);
type AllowedService = z.infer<typeof allowedService>;
/** The listing entry of one model adapter. */
export type AllowedServiceOf<A extends AllowedService["adapter"]> = Extract<
  AllowedService,
  { adapter: A }
>;

const profileFileSchema = z
  .strictObject({
    profile: z.string().regex(/^[a-z][a-z0-9-]*$/),
    shape: z.enum(Object.keys(shapes) as [Shape, ...Shape[]]),
    organization_mode: z.enum(["multi-tree", "single-tree"]),
    adapters: z.strictObject({
      identity: z.enum(adapterNames.identity),
      identity_external: z.enum(adapterNames.identity_external).optional(),
      email_out: z.enum(adapterNames.email_out),
      email_in: z.enum(adapterNames.email_in),
      storage: z.enum(adapterNames.storage),
      kms: z.enum(adapterNames.kms),
      document_sources: z.array(z.enum(adapterNames.document_sources)),
      document_processing: z.enum(adapterNames.document_processing),
      pdf_renderer: z.enum(adapterNames.pdf_renderer),
      model_text: z.enum(adapterNames.model_text),
      model_decisions: z.enum(adapterNames.model_decisions),
      audit_filings: z.enum(adapterNames.audit_filings).default("none"),
      logs: z.enum(adapterNames.logs),
      /** The chat platforms cards are drawn on; a deployment may serve both. */
      chat: z.array(z.enum(adapterNames.chat)).default([]),
      /** A trusted timestamp authority for the Audit package's seal (wave 5); every shape may name one, or none. */
      timestamps: z.enum(adapterNames.timestamps).default("none"),
      /** Speech to text for meeting capture (wave 6); none leaves capture unavailable. */
      transcription: z.enum(adapterNames.transcription).default("none"),
      /** The apps context is pulled in from (wave 6); none leaves linking a pasted link unavailable. */
      context_sources: z.array(z.enum(adapterNames.context_sources)).default([]),
      /** The providers a person may search as themselves (wave 6, slice K2); none, no search. */
      context_search: z.array(z.enum(adapterNames.context_search)).default([]),
      /** Platforms whose transcripts a Meeting may take after it ends (wave 6, slice C). */
      meeting_platforms: z.array(z.enum(adapterNames.meeting_platforms)).default([]),
      /** Calendars a person may connect, read only (wave 6, slice C). */
      calendars: z.array(z.enum(adapterNames.calendars)).default([]),
    }),
    /**
     * Where each meeting platform is: Teams' cloud, Microsoft's (commercial and GCC on one app
     * registration, GCC High and DoD on Azure Government) or `local`, the dev profile's fake.
     */
    meeting_platforms: z
      .strictObject({
        teams: z.strictObject({ cloud: z.enum(chatClouds) }).optional(),
      })
      .default({}),
    /**
     * The PDF renderer's settings. `sandbox: false` runs Chromium without its OS sandbox, for a host
     * that cannot give it one; this is where a deployment records that choice, on purpose.
     */
    pdf_renderer: z.strictObject({ sandbox: z.boolean().default(true) }).default({ sandbox: true }),
    /**
     * Each selected platform's place: Teams' cloud, and Slack's host; and for a deployment the
     * customer runs, whether the agency authorized the one inbound path the platform posts presses
     * to (ADR 0014, Boundary installs); without it, no Approve button.
     */
    chat: z
      .strictObject({
        teams: z
          .strictObject({
            cloud: z.enum(chatClouds),
            inbound_authorized: z.boolean().default(false),
            /**
             * `bot`: approval cards with buttons, which Teams posts presses of to OfRecord.
             * `tab`: OfRecord's own page as a tab in Teams and activity feed notifications through
             * Graph, nothing inbound. A boundary without `inbound_authorized` is `tab`.
             */
            surface: z.enum(["bot", "tab"]).optional(),
          })
          .optional(),
        slack: z
          .strictObject({
            host: z.enum(slackHosts),
            inbound_authorized: z.boolean().default(false),
          })
          .optional(),
      })
      .default({}),
    defaults: z.strictObject({
      require_sign_in_for_decisions: z.boolean(),
      mcp_tier4_enabled: z.boolean(),
      /** Serves MCP; the shape's default when absent, off in every boundary shape. */
      mcp_enabled: z.boolean().optional(),
      /**
       * The most Organizations a day self-serve sign-up makes per identity, mailbox, and email
       * domain (wave 7, OWN-2); absent, the owner's 3, 3, and 5. The dev profile raises them, so a
       * developer, and the browser tests run again on one database, sign up as often as they need.
       */
      sign_up_per_day: z
        .strictObject({
          identity: z.int().min(1),
          mailbox: z.int().min(1),
          domain: z.int().min(1),
        })
        .optional(),
      checks_ceiling: z.enum(checksCeilings).optional(),
      checks_timeout_ms: z.int().min(100).max(30_000).default(2000),
      checks_sample_rate: z.number().min(0).max(1).default(0.1),
      /** OfRecord's own capture, invitations, and calendars, paused: off unless set (wave 6, slice C). */
      native_meetings: z.boolean().default(false),
      /**
       * Whether legal holds work here (wave 6, slice F; ADR 0018, section 8): on wherever this
       * release runs; a government customer's capture stays off where a file turns it off.
       */
      legal_holds: z.boolean().default(true),
    }),
    allowed_services: z
      .strictObject({
        model_decisions: z.array(allowedService).default([]),
        /** Where text completion's `claude` may call (ADR 0009, section 2), as typed decisions list theirs. */
        model_text: z.array(allowedService).default([]),
        audit_filings: z.array(registryService).default([]),
        /** The hosts a boundary's webhooks and callbacks may send to, each with why (ADR 0006, section 5). */
        webhooks: z
          .array(z.strictObject({ host: provider.host, purpose: z.string().min(1) }))
          .default([]),
        timestamps: z.array(timestampService).max(1).default([]),
        transcription: z.array(speechService).max(1).default([]),
      })
      // Parsed from nothing, so each list takes its own default (C-15).
      .prefault({}),
  })
  .superRefine((file, ctx) => {
    const refuse = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message: `Profile ${file.profile} ${message}` });
    for (const [path, problem] of chatProblems(file)) refuse(path, problem);
    for (const [path, problem] of transcriptionProblems(file)) refuse(path, problem);
    for (const [path, problem] of contextProblems(file)) refuse(path, problem);
    for (const [path, problem] of meetingPlatformProblems(file)) refuse(path, problem);
    const authorities = file.allowed_services.timestamps;
    if (file.adapters.timestamps === "rfc3161" && authorities.length === 0)
      refuse(
        ["allowed_services", "timestamps"],
        "selects rfc3161 but does not list its authority.",
      );
    if (file.adapters.timestamps === "none" && authorities.length > 0)
      refuse(["allowed_services", "timestamps"], "lists a timestamp authority it does not select.");
    const allowances = {
      model_decisions: shapes[file.shape].model_decisions,
      model_text: shapes[file.shape].model_text,
      audit_filings: shapes[file.shape].audit_filings,
    };
    for (const [port, allowed] of Object.entries(allowances) as [Listing, readonly string[]][]) {
      const selected = file.adapters[port];
      const services = file.allowed_services[port];
      if (!allowed.includes(selected))
        refuse(
          ["adapters", port],
          `is a ${file.shape} profile, which allows ${allowed.join(", ")} for ${port}.`,
        );
      else if (listed[port].includes(selected) && !services.some((e) => e.adapter === selected))
        refuse(
          ["allowed_services", port],
          `selects ${selected} but does not list where it may call.`,
        );
      services.forEach((e, i) => {
        const path = ["allowed_services", port, i, "adapter"];
        if (!allowed.includes(e.adapter))
          refuse(path, `is a ${file.shape} profile, which may not list ${e.adapter}.`);
        else if (e.adapter !== selected)
          refuse(path, `lists ${e.adapter}, which it does not select.`);
      });
    }
  });

export type ProfileFile = z.infer<typeof profileFileSchema>;

type ChatPlace = {
  inbound_authorized: boolean;
  cloud?: string;
  host?: string;
  surface?: "bot" | "tab" | undefined;
};

/**
 * What Teams is in a profile (ADR 0014, Boundary installs): the bot with its Approve buttons, or
 * OfRecord as a tab with notifications through Graph, which a boundary that has not authorized
 * Teams' inbound path gets, since Teams then cannot reach it.
 */
export const teamsSurface = (shape: Shape, place: ChatPlace): "bot" | "tab" =>
  place.surface ?? (shapes[shape].boundary && !place.inbound_authorized ? "tab" : "bot");
type Problem = [(string | number)[], string];

/** The place a platform's block names, as its fake reads it: `cloud` for Teams, `host` for Slack. */
const placeOf = (place: ChatPlace) => place.cloud ?? place.host;

/**
 * Where Slack may be for a shape: GovSlack is FedRAMP High and Defense Department Impact Level 4,
 * so a federal boundary uses it, and an IL5 boundary has no Slack at all.
 */
function slackHostProblem(shape: Shape, host: string | undefined): Problem | undefined {
  const slack = shapes[shape].slack;
  if (slack === "none")
    return [
      ["adapters", "chat"],
      `is an ${shape} profile: GovSlack is authorized to Impact Level 4, so it has no Slack.`,
    ];
  if (slack === "govslack" && host !== "slack-gov.com")
    return [
      ["chat", "slack", "host"],
      `is a ${shape} profile, which uses GovSlack, slack-gov.com.`,
    ];
  return undefined;
}

/**
 * What is wrong with one platform's selection: it needs its block; the local fake is the dev
 * profile's alone; and a boundary may draw Approve buttons only where the agency authorized the
 * inbound path, since the platform posts every press over the public internet (ADR 0014).
 */
function platformProblems(
  shape: Shape,
  platform: ChatPlatform,
  place: ChatPlace | undefined,
): Problem[] {
  const name = chatPlatformNames[platform];
  if (!place) return [[["chat", platform], `selects ${platform} but names where ${name} is.`]];
  if (placeOf(place) === "local" && !shapes[shape].local_fakes)
    return [[["chat", platform], `uses the local fake ${name}, which only the dev profile may.`]];
  const host = platform === "slack" ? slackHostProblem(shape, place.host) : undefined;
  if (host) return [host];
  // A tab takes nothing inbound, so it needs no authorization.
  if (platform === "teams" && teamsSurface(shape, place) === "tab") return [];
  if (shapes[shape].boundary && !place.inbound_authorized)
    return [
      [
        ["chat", platform, "inbound_authorized"],
        `is a ${shape} profile: ${name} reaches OfRecord over the public internet, so it needs inbound_authorized, the agency's decision to allow that one path.`,
      ],
    ];
  return [];
}

/** What is wrong with a file's chat selections, each platform's and each block without one. */
function chatProblems(file: {
  shape: Shape;
  adapters: { chat: readonly ChatPlatform[] };
  chat: { teams?: ChatPlace | undefined; slack?: ChatPlace | undefined };
}): Problem[] {
  const selected = file.adapters.chat;
  return [
    ...(new Set(selected).size === selected.length
      ? []
      : ([[["adapters", "chat"], "names a chat platform twice."]] as Problem[])),
    ...selected.flatMap((p) => platformProblems(file.shape, p, file.chat[p])),
    ...(["teams", "slack"] as const)
      .filter((p) => file.chat[p] && !selected.includes(p))
      .map((p): Problem => [["chat", p], `says where ${p} is but does not select it.`]),
  ];
}

/**
 * What is wrong with a file's context connectors and search (wave 6): the fixture is the dev
 * shape's alone; Outlook mail, Teams messages, and Microsoft search (slice K2) read Graph in the
 * profile's Teams cloud, so they need one, and the local fake's only in dev. Teams meetings need
 * one of them too, since only a person's connected Microsoft account proves they may link a
 * meeting (service E-1).
 */
function contextProblems(file: {
  shape: Shape;
  adapters: {
    context_sources: readonly string[];
    context_search: readonly string[];
    meeting_platforms: readonly string[];
  };
  meeting_platforms: { teams?: { cloud: string } | undefined };
  chat: { teams?: ChatPlace | undefined };
}): [(string | number)[], string][] {
  const out: [(string | number)[], string][] = [];
  if (!shapes[file.shape].local_fakes && file.adapters.context_sources.includes("fixture"))
    out.push([["adapters", "context_sources"], "names fixture, which only the dev shape serves."]);
  const wants =
    file.adapters.context_sources.some((s) => s === "outlook" || s === "teams") ||
    file.adapters.context_search.includes("microsoft");
  if (!wants) {
    if (file.adapters.meeting_platforms.includes("teams"))
      out.push([
        ["adapters", "meeting_platforms"],
        "links Teams meetings, which needs a Microsoft account connected: name outlook or teams in context_sources, or microsoft in context_search.",
      ]);
    return out;
  }
  const teams = file.meeting_platforms.teams ?? file.chat.teams;
  if (!teams)
    out.push([["adapters", "context_sources"], "reads Microsoft 365 but names no Teams cloud."]);
  else if (teams.cloud === "local" && !shapes[file.shape].local_fakes)
    out.push([
      ["adapters", "context_sources"],
      "uses the local fake Graph, which only the dev profile may.",
    ]);
  return out;
}

/**
 * What is wrong with a file's meeting platforms and calendars (wave 6, slice C): Teams needs its
 * cloud, the local fake is dev's alone, and Google Calendar is a public service a boundary does not
 * call; an Outlook calendar is Graph in the profile's own cloud.
 */
function meetingPlatformProblems(file: {
  shape: Shape;
  adapters: { meeting_platforms: readonly string[]; calendars: readonly string[] };
  meeting_platforms: { teams?: { cloud: string } | undefined };
  chat: { teams?: ChatPlace | undefined };
}): Problem[] {
  const out: Problem[] = [];
  const teams = file.meeting_platforms.teams ?? file.chat.teams;
  const needsTeams =
    file.adapters.meeting_platforms.includes("teams") ||
    file.adapters.calendars.includes("microsoft");
  if (needsTeams && !teams)
    out.push([["meeting_platforms", "teams"], "selects Teams meetings but names no cloud."]);
  if (teams?.cloud === "local" && !shapes[file.shape].local_fakes && needsTeams)
    out.push([
      ["meeting_platforms", "teams"],
      "uses the local fake Teams, which only the dev profile may.",
    ]);
  if (file.adapters.calendars.includes("google") && shapes[file.shape].boundary)
    out.push([
      ["adapters", "calendars"],
      `is a ${file.shape} profile, which calls no public Google service; connect Outlook calendars through Graph instead.`,
    ]);
  return out;
}

/** Whether people may connect a calendar where the Organization sets nothing. */
export const calendarReadingDefault = (spec: ProfileFile) => shapeOf(spec).calendar_reading;

/** Whether a meeting platform may tell the deployment a transcript is ready (ADR 0005). */
export const platformNotifications = (spec: ProfileFile) => shapeOf(spec).platform_notifications;

/**
 * Refuses a provider call the profile does not list: one entry must name the adapter, host, model,
 * and region it would use.
 */
export function allowedModelService<A extends "jev" | "claude">(
  spec: ProfileFile,
  used: { adapter: A } & Omit<AllowedServiceOf<"jev">, "adapter">,
  port: "model_decisions" | "model_text" = "model_decisions",
): AllowedServiceOf<A> {
  const { adapter, host, model, region } = used;
  const entry = spec.allowed_services[port].find(
    (e): e is AllowedServiceOf<A> =>
      e.adapter === adapter && e.host === host && e.model === model && e.region === region,
  );
  if (entry) return entry;
  throw new Error(
    `Profile ${spec.profile} does not list ${adapter} at ${host} with model ${model} in region ${region}${port === "model_text" ? " for text completion" : ""}.`,
  );
}

/** Why the file's transcription selection or listing does not hold; empty when it does. */
function transcriptionProblems(file: {
  shape: Shape;
  adapters: { transcription: Transcription };
  allowed_services: { transcription: SpeechService[] };
}): Problem[] {
  const selected = file.adapters.transcription;
  const allowed: readonly Transcription[] = shapes[file.shape].transcription;
  const [entry] = file.allowed_services.transcription;
  if (!allowed.includes(selected))
    return [
      [
        ["adapters", "transcription"],
        `is a ${file.shape} profile, which allows ${allowed.join(", ")} for transcription.`,
      ],
    ];
  const calls = selected === "google-stt" || selected === "endpoint";
  if (calls && entry?.adapter !== selected)
    return [
      [
        ["allowed_services", "transcription"],
        `selects ${selected} but does not list where it may call.`,
      ],
    ];
  if (!calls && entry)
    return [
      [["allowed_services", "transcription"], `lists ${entry.adapter}, which it does not select.`],
    ];
  return [];
}

/** The typed-decision endpoint the profile lists at `host`, with the description it pins. */
export function allowedEndpointModel(
  spec: ProfileFile,
  host: string,
): AllowedServiceOf<"endpoint"> {
  const entry = spec.allowed_services.model_decisions.find(
    (e): e is AllowedServiceOf<"endpoint"> => e.adapter === "endpoint" && e.host === host,
  );
  if (entry) return entry;
  throw new Error(`Profile ${spec.profile} does not list endpoint at ${host} for model_decisions.`);
}

/** The listed host of the transcription adapter that calls out, with Speech-to-Text's model and region. */
export function allowedSpeechService<A extends SpeechService["adapter"]>(
  spec: ProfileFile,
  used: A extends "endpoint"
    ? { adapter: A; host: string }
    : Extract<SpeechService, { adapter: "google-stt" }>,
): Extract<SpeechService, { adapter: A }> {
  const same = (e: SpeechService): e is Extract<SpeechService, { adapter: A }> =>
    e.adapter === used.adapter &&
    e.host === used.host &&
    (e.adapter === "endpoint" ||
      (used.adapter === "google-stt" && e.model === used.model && e.region === used.region));
  const entry = spec.allowed_services.transcription.find(same);
  if (entry) return entry;
  throw new Error(`Profile ${spec.profile} does not list ${used.adapter} at ${used.host}.`);
}

/** The timestamp authority the profile lists, which the `rfc3161` adapter alone may call. */
export const timestampAuthority = (spec: ProfileFile): string | undefined =>
  spec.allowed_services.timestamps[0]?.url;

/** The hosts the profile lets the timestamp adapter ask for revocation data. */
export const timestampRevocationHosts = (spec: ProfileFile): string[] =>
  spec.allowed_services.timestamps[0]?.revocation_hosts ?? [];

/** The authority certificates the profile pins, DER, which every token must chain to. */
export const timestampAnchors = (spec: ProfileFile): Uint8Array[] =>
  fromPem("CERTIFICATE", spec.allowed_services.timestamps[0]?.trust_anchors ?? "");

/** Refuses a registry call the profile does not list, matched on host. */
export function allowedRegistryService(spec: ProfileFile, used: z.infer<typeof registryService>) {
  if (!spec.allowed_services.audit_filings.some((e) => e.host === used.host))
    throw new Error(`Profile ${spec.profile} does not list ${used.adapter} at ${used.host}.`);
}

/**
 * Whether External Participants act by link (2; docs/deployment-profiles.md): the file's
 * `identity_external`, or its shape's when it leaves it out.
 */
export const participantLinks = (spec: ProfileFile): boolean =>
  (spec.adapters.identity_external ?? shapeOf(spec).identity_external) === "magic-link";

/** Parses a profile file, naming the file, the field, and the allowed values on failure. */
export function parseProfileFile(text: string, fileName: string): ProfileFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    throw new Error(`Profile ${fileName} is not valid JSON.`, { cause });
  }
  const result = profileFileSchema.safeParse(raw);
  if (result.success) return result.data;
  throw new Error(`Profile ${fileName} is not valid.\n${z.prettifyError(result.error)}`);
}
