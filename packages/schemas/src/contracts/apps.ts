import { z } from "zod";
import { queryBoolean, rowId } from "../inputs.ts";
import { contract } from "../registry.ts";

/**
 * Apps and their Installations (ADR 0014, section 1; docs/api-surface.md, Apps, webhooks, and
 * chat). An App acts as itself through its Installation's App Actor, on channel `app:<slug>`, with
 * the Scopes an administrator approved, each with the purpose the App states for it. A private App,
 * a customer's own system, is approved by the Organization's administrator; OfRecord reviews only
 * Apps listed publicly, which are not built yet.
 */

/** An App's slug: lowercase letters, digits, and dashes, as its channel `app:<slug>` names it. */
const appSlug = z
  .string({ error: "Enter the app's slug." })
  .regex(/^[a-z][a-z0-9-]*$/, "An app's slug is lowercase letters, digits, and dashes.")
  .max(40, "An app's slug is at most 40 characters.");

const purpose = z
  .string({ error: "Say what the app needs this for." })
  .trim()
  .min(1, "Say what the app needs this for.")
  .max(300, "A purpose is at most 300 characters.");

/** A host name with no scheme, port, or path. */
const hostName = z
  .string()
  .regex(
    /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/,
    "Enter a host name, such as hooks.example.com.",
  );

/**
 * One Scope an App asks for: a registry operation by name, or a group of them, with its purpose. A
 * group asks for each of its operations an App may hold.
 */
const ScopeRequest = z
  .strictObject({
    operation: z.string().min(1).max(100).optional(),
    group: z.string().min(1).max(100).optional(),
    purpose,
  })
  .refine((s) => (s.operation === undefined) !== (s.group === undefined), {
    message: "Name an operation or a group, not both.",
  })
  // Nested, so a tool's input may carry it too: only the top of a tool's input refuses `oneOf`.
  .meta({
    oneOf: [
      { required: ["operation"], not: { required: ["group"] } },
      { required: ["group"], not: { required: ["operation"] } },
    ],
  });

/** A public key the App signs its token requests with, as a JSON Web Key (RFC 7517). */
const PublicKey = z.strictObject({
  kty: z.enum(["EC", "RSA"]),
  crv: z.literal("P-256").optional(),
  x: z.string().max(200).optional(),
  y: z.string().max(200).optional(),
  n: z.string().max(1200).optional(),
  e: z.string().max(20).optional(),
  kid: z.string().max(200).optional(),
  alg: z.enum(["ES256", "RS256"]).optional(),
  use: z.literal("sig").optional(),
});

/**
 * What an App says of itself, for an administrator to approve: its name, the API version it was
 * built against and what it needs of the deployment (ADR 0015, section 9), the Scopes it asks for
 * with their purposes, the hosts it sends to with theirs, and optionally the public key it signs
 * its token requests with.
 */
export const AppManifest = z
  .strictObject({
    slug: appSlug,
    name: z
      .string({ error: "Enter the app's name." })
      .trim()
      .min(1, "Enter the app's name.")
      .max(80, "An app's name is at most 80 characters."),
    description: z.string().trim().max(500).optional(),
    publisher: z.string().trim().max(120).optional(),
    api_version: z.string({ error: "Name the API version the app was built against." }),
    requires: z
      .strictObject({
        operations: z.array(z.string().min(1).max(100)).max(400).optional(),
        features: z.array(z.string().min(1).max(100)).max(50).optional(),
      })
      .optional(),
    scopes: z
      .array(ScopeRequest, { error: "List the scopes the app asks for." })
      .min(1, "An app asks for at least one scope.")
      .max(200),
    hosts: z
      .array(z.strictObject({ host: hostName, purpose }))
      .max(50)
      .optional(),
    public_key: PublicKey.optional(),
  })
  .meta({ id: "AppManifest" });
export type AppManifest = z.infer<typeof AppManifest>;

/** One Scope as the Installation holds it: what was asked, and whether it is granted. */
const InstallationScope = z.object({
  /** The registry operation, or null for a group. */
  operation: z.string().nullable(),
  group: z.string().nullable(),
  purpose: z.string(),
  /**
   * Reaches outside the Organization or cannot be taken back (tier 2b): granted only when the
   * administrator ticked it by name.
   */
  sensitive: z.boolean(),
  granted: z.boolean(),
});

const installationStatuses = ["active", "uninstalled"] as const;

export const InstallationRow = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    publisher: z.string().nullable(),
    /** The channel its calls are recorded on, `app:<slug>`. */
    channel: z.string(),
    /** The App Actor: the one Actor it acts as. */
    actor_id: z.string(),
    /** The client id its token requests name. */
    client_id: z.string(),
    /** Whether it may sign its token requests with its own key, as well as its secret. */
    public_key: z.boolean(),
    /** The API version its calls are served at when they name none (ADR 0015, section 4). */
    api_version: z.string(),
    /** The manifest version granted, counted from 1. */
    version: z.int(),
    scopes: z.array(InstallationScope),
    hosts: z.array(z.object({ host: z.string(), purpose: z.string() })),
    /** The Projects chosen at install: the only ones it sees. */
    project_ids: z.array(z.string()),
    status: z.enum(installationStatuses),
    /**
     * A newer version that asks for more Scopes or hosts, held until an administrator approves it;
     * the Installation keeps its grants until then. Null when none waits.
     */
    pending: z
      .object({
        version: z.int(),
        name: z.string(),
        added_scopes: z.array(InstallationScope),
        added_hosts: z.array(z.object({ host: z.string(), purpose: z.string() })),
        requested_at: z.string(),
      })
      .nullable(),
    installed_by_actor_id: z.string(),
    installed_at: z.string(),
    approved_by_actor_id: z.string(),
    approved_at: z.string(),
    uninstalled_at: z.string().nullable(),
    /** When one of its tokens was last used, kept at most once a minute; null before any. */
    last_used_at: z.string().nullable(),
    /**
     * What uninstalling would stop, for an administrator while it is active, else null: the open
     * Cases with an Assignment waiting on it, its webhooks, and the waiting outside systems told,
     * with the sentence the confirmation shows.
     */
    uninstalling: z
      .object({
        open_cases: z.int(),
        /** The open Cases it filed, which go on without it (wave 5 exploratory X-S8). */
        filed_cases: z.int(),
        webhooks: z.int(),
        callbacks: z.int(),
        confirmation: z.string(),
      })
      .nullable(),
  })
  .meta({ id: "Installation" });
export type InstallationRow = z.infer<typeof InstallationRow>;

/** An Installation as installing it answers once: its secret and its signing secret, never again. */
const InstalledApp = InstallationRow.extend({
  /** Exchanged for a token at `/oauth/token`; stored only as its hash. */
  client_secret: z.string(),
  /** What OfRecord signs its messages to the App's callbacks with (Standard Webhooks). */
  signing_secret: z.string(),
}).meta({ id: "InstalledApp" });

export const listInstallations = contract({
  name: "list-installations",
  group: "apps",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/installations",
  input: z.strictObject({ include_uninstalled: queryBoolean }),
  output: z.object({ items: z.array(InstallationRow) }),
  permissions: [],
  description:
    "The apps installed in the organization, newest first; uninstalled ones too when `include_uninstalled` is true. Any member may read it.",
});

export const getInstallation = contract({
  name: "get-installation",
  group: "apps",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/installations/{installation_id}",
  input: z.strictObject({ installation_id: rowId }),
  output: InstallationRow,
  permissions: [],
  description:
    "One installed app: its scopes with their purposes, its projects, a version waiting for approval, and, for an administrator, what uninstalling it would stop.",
});

export const installApp = contract({
  name: "install-app",
  group: "apps",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/installations",
  status: 201,
  input: z.strictObject({
    manifest: AppManifest,
    project_ids: z.array(rowId).min(1, "Choose at least one project.").max(200),
    /** The sensitive scopes the administrator grants, by operation name; the rest are not granted. */
    sensitive: z.array(z.string().min(1).max(100)).max(200).optional(),
  }),
  output: InstalledApp,
  permissions: ["org.manage"],
  archived: "allowed",
  confirmation:
    "Install {name}. It acts as itself in the projects chosen, with the scopes shown, until it is uninstalled.",
  description:
    "Installs a private app in the organization from its manifest: an App Actor named as the app, the scopes it asks for granted in the projects chosen, sensitive ones only when ticked by name. Refused when this deployment lacks an operation, a feature, or the API version the app needs, or when the app asks for something no app may do. Answers its client secret and signing secret once.",
});

export const updateInstallation = contract({
  name: "update-installation",
  group: "apps",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "PATCH",
  path: "/installations/{installation_id}",
  input: z.strictObject({
    installation_id: rowId,
    /** Grants the version waiting for approval, with what it asks for. */
    approve_pending: z.literal(true).optional(),
    project_ids: z.array(rowId).min(1, "Choose at least one project.").max(200).optional(),
    sensitive: z.array(z.string().min(1).max(100)).max(200).optional(),
    /** Issues a new client secret, shown once; the old one stops at once. */
    rotate_client_secret: z.literal(true).optional(),
    /** Issues a new signing secret, shown once; the old one still signs beside it for 24 hours. */
    rotate_signing_secret: z.literal(true).optional(),
  }),
  output: InstallationRow.extend({
    /** The new client secret, when one was issued; shown this once. */
    client_secret: z.string().optional(),
    /** The new signing secret, when one was issued; shown this once. */
    signing_secret: z.string().optional(),
    /** While the old signing secret still signs, when it stops. */
    previous_signing_secret_expires_at: z.string().optional(),
  }).meta({ id: "UpdatedInstallation" }),
  permissions: ["org.manage"],
  archived: "allowed",
  confirmation: "Change what this app may do.",
  description:
    "Approves a version waiting for approval, changes the projects an app sees or the sensitive scopes it holds, or rotates its client secret or its signing secret. A project added is a grant that grows, so only an administrator makes it. A new client secret ends the old one at once; a new signing secret signs beside the old one for 24 hours, as a webhook's rotation does.",
});

export const submitAppVersion = contract({
  name: "submit-app-version",
  group: "apps",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/installations/{installation_id}/versions",
  input: z.strictObject({ installation_id: rowId, manifest: AppManifest }),
  output: InstallationRow,
  permissions: [],
  archived: "allowed",
  confirmation: "Submit a new version of this app.",
  description:
    "Submits an app's next manifest, from the app itself or an administrator. A version that asks for no more scopes or hosts applies at once; one that asks for more waits for an administrator's approval, and the app keeps its grants until then.",
});

export const uninstallApp = contract({
  name: "uninstall-app",
  group: "apps",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  idempotent: true,
  destructive: true,
  method: "POST",
  path: "/installations/{installation_id}/uninstall",
  input: z.strictObject({ installation_id: rowId }),
  output: InstallationRow,
  permissions: ["org.manage"],
  archived: "allowed",
  confirmation:
    "Uninstall this app. Its tokens and webhooks stop at once, and what waits on it is cancelled.",
  description:
    "Uninstalls an app: its tokens stop working, its webhooks are removed, each outside system waiting on it is told once that its wait was cancelled, and every open assignment waiting on it closes as cancelled, the case saying why. Uninstalling again changes nothing.",
});

export const appContracts = [
  listInstallations,
  getInstallation,
  installApp,
  updateInstallation,
  submitAppVersion,
  uninstallApp,
];
