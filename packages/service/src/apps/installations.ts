import { createPublicKey, type JsonWebKeyInput } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { canonical, count, joinNames } from "@ofrecord/engine";
import type { AppManifest, InstallationRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/apps";
import { type SQL, sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { hashSecret, newSecret } from "../auth/secrets.ts";
import { invalid, notFound, ServiceError } from "../errors.ts";
import { deploymentMeta } from "../organization/meta.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { asSystem } from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { newSigningSecret, rotateSecret, storeSecret } from "../webhooks/signing.ts";
import { writeGrantRule } from "./gate.ts";
import {
  checkRequirements,
  grantedOperations,
  growth,
  impliedPermissions,
  type ResolvedScope,
  resolveScopes,
  sensitiveOperations,
} from "./manifest.ts";
import { endInstallation } from "./uninstall.ts";

/**
 * Installing an App in the Organization (ADR 0014, section 1; docs/api-surface.md, Apps, webhooks,
 * and chat): an administrator approves its manifest, each Scope with its purpose, in the Projects
 * chosen, ticking each sensitive Scope by name. The App acts as its own App Actor, which holds the
 * Installation's permissions as actor grants in those Projects, so row-level security reads it as
 * it reads anyone. A version that asks for more waits for an administrator and grants nothing
 * until approved.
 */

interface InstallationDbRow {
  id: string;
  slug: string;
  name: string;
  actor_id: string;
  client_id: string;
  public_key: Record<string, string> | null;
  api_version: string;
  version: number;
  manifest: AppManifest;
  sensitive: string[];
  project_ids: string[];
  pending_manifest: AppManifest | null;
  pending_at: Date | null;
  approved_by_actor_id: string;
  approved_at: Date;
  uninstalled_at: Date | null;
  created_by_actor_id: string;
  created_at: Date;
  last_used_at: Date | null;
}

const columns = sql`i.id, i.slug, i.name, i.actor_id, i.client_id, i.public_key, i.api_version, i.version, i.manifest, i.sensitive,
  i.project_ids, i.pending_manifest, i.pending_at, i.approved_by_actor_id, i.approved_at, i.uninstalled_at, i.created_by_actor_id,
  i.created_at, (SELECT max(t.last_used_at) FROM installation_tokens t WHERE t.installation_id = i.id) AS last_used_at`;

/**
 * The Installation, its row locked until the transaction ends, so update-installation,
 * submit-app-version and uninstall-app each write from what is there now, one at a time (quality
 * H-3): an approval never drops a version submitted while it waited, nor a submit grant to an App
 * uninstalled meanwhile.
 */
const lockedInstallation = (tx: Tx, id: string) =>
  one<InstallationDbRow>(
    tx,
    sql`SELECT ${columns} FROM installations i WHERE i.id = ${id} FOR UPDATE OF i`,
  );

const scopeRow = (s: ResolvedScope, ticked: readonly string[]) => ({
  operation: s.operation,
  group: s.group,
  purpose: s.purpose,
  sensitive: s.sensitive,
  granted: !s.sensitive || s.operations.some((name) => ticked.includes(name)),
});

/**
 * Uninstall's confirmation, from what it stops: "Uninstall Expense sync. Its tokens stop at once,
 * its 2 webhooks are removed, 3 open cases waiting on it are told why, and 1 waiting system hears
 * its wait was cancelled."
 */
function uninstallSentence(name: string, counts: Counts): string {
  const parts = [
    "its tokens stop at once",
    ...(counts.webhooks
      ? [`its ${count(counts.webhooks, "webhook is", "webhooks are")} removed`]
      : []),
    ...(counts.open_cases
      ? [
          `${count(counts.open_cases, "open case", "open cases")} waiting on it ${counts.open_cases === 1 ? "stops" : "stop"} waiting, the case saying why`,
        ]
      : []),
    ...(counts.filed_cases
      ? [
          `the ${count(counts.filed_cases, "open case", "open cases")} it filed ${counts.filed_cases === 1 ? "goes" : "go"} on without it`,
        ]
      : []),
    ...(counts.callbacks
      ? [
          `${count(counts.callbacks, "waiting system hears", "waiting systems hear")} that the wait was cancelled`,
        ]
      : []),
  ];
  const list = joinNames(parts);
  return `Uninstall ${name}. ${list.charAt(0).toUpperCase()}${list.slice(1)}.`;
}

type Counts = { open_cases: number; filed_cases: number; webhooks: number; callbacks: number };

/**
 * What uninstalling each would stop, as columns: the open Cases waiting on its App Actor, and those
 * it filed that wait on others (wave 5 exploratory X-S8). The Cases it touches may be any.
 */
const counts = sql`(SELECT count(DISTINCT a.case_id)::int FROM assignments a WHERE a.assignee_actor_id = i.actor_id AND a.status = 'open') AS open_cases,
  (SELECT count(*)::int FROM cases c WHERE c.created_by_actor_id = i.actor_id AND c.final_state IS NULL
     AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.case_id = c.id AND a.assignee_actor_id = i.actor_id AND a.status = 'open')) AS filed_cases,
  (SELECT count(*)::int FROM webhooks w WHERE w.installation_id = i.id AND w.deleted_at IS NULL) AS webhooks,
  (SELECT count(*)::int FROM case_callbacks c WHERE c.installation_id = i.id AND c.ended_at IS NULL) AS callbacks`;

type Read = InstallationDbRow & Partial<Counts>;

/**
 * The Installations `where` names, by one query (exploratory X-S4): for an administrator with what
 * uninstalling each would stop, read as the System, since the Cases it touches may be any.
 */
async function readInstallations(
  ctx: Pick<OperationContext, "tx" | "session" | "permissions">,
  where: SQL,
  input: { limit: number; cursor?: string | undefined } = { limit: 1 },
) {
  // Newest first, by the id the server mints, which is creation order.
  const sort = {
    name: contracts.listInstallations.name,
    direction: "desc" as const,
    keys: [idKey(sql`i.id`)],
  };
  const query = (withCounts: boolean) => (p: { after: SQL; tail: SQL }) =>
    sql`SELECT ${columns}${withCounts ? sql`, ${counts}` : sql``} FROM installations i
         WHERE ${where} AND ${p.after} ${p.tail}`;
  if (!ctx.permissions.organization.has("org.manage"))
    return pagedRowsBy<Read>(ctx.tx, input, sort, query(false));
  return asSystem(ctx.tx, ctx.session, (sys) => pagedRowsBy<Read>(sys, input, sort, query(true)));
}

/** An Installation in its wire shape; what uninstalling would stop only for an administrator. */
function installationRow(row: Read): InstallationRow {
  const scopes = resolveScopes(row.manifest);
  const pending = row.pending_manifest ? growth(row.manifest, row.pending_manifest) : null;
  const stops: Counts | null =
    row.open_cases !== undefined && !row.uninstalled_at
      ? {
          open_cases: row.open_cases,
          filed_cases: row.filed_cases ?? 0,
          webhooks: row.webhooks ?? 0,
          callbacks: row.callbacks ?? 0,
        }
      : null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.manifest.description ?? null,
    publisher: row.manifest.publisher ?? null,
    channel: `app:${row.slug}`,
    actor_id: row.actor_id,
    client_id: row.client_id,
    public_key: row.public_key !== null,
    api_version: row.api_version,
    version: row.version,
    scopes: scopes.map((s) => scopeRow(s, row.sensitive)),
    hosts: row.manifest.hosts ?? [],
    project_ids: row.project_ids,
    status: row.uninstalled_at ? "uninstalled" : "active",
    pending:
      row.pending_manifest && pending && row.pending_at
        ? {
            version: row.version + 1,
            name: row.pending_manifest.name,
            added_scopes: pending.scopes.map((s) => scopeRow(s, row.sensitive)),
            added_hosts: pending.hosts,
            requested_at: row.pending_at.toISOString(),
          }
        : null,
    installed_by_actor_id: row.created_by_actor_id,
    installed_at: row.created_at.toISOString(),
    approved_by_actor_id: row.approved_by_actor_id,
    approved_at: row.approved_at.toISOString(),
    uninstalled_at: row.uninstalled_at?.toISOString() ?? null,
    last_used_at: row.last_used_at?.toISOString() ?? null,
    uninstalling: stops ? { ...stops, confirmation: uninstallSentence(row.name, stops) } : null,
  };
}

/** One Installation in its wire shape, read again. */
const reread = async (ctx: Pick<OperationContext, "tx" | "session" | "permissions">, id: string) =>
  installationRow((await readInstallations(ctx, sql`i.id = ${id}`)).items[0] as Read);

/** The features a manifest may require: what this deployment makes available, each on or off. */
const featuresOf = (ctx: OperationContext): Record<string, boolean> => {
  const { teams_app_url: _, ...features } = deploymentMeta(ctx).features;
  return { ...features, webhooks: true };
};

/** A public key that is a usable P-256 or RSA verification key, else refused. */
function checkPublicKey(manifest: AppManifest): void {
  if (!manifest.public_key) return;
  try {
    const key = createPublicKey({
      key: manifest.public_key as JsonWebKeyInput["key"],
      format: "jwk",
    });
    const type = key.asymmetricKeyType;
    if (type !== "ec" && type !== "rsa") throw new Error(type);
    // An RSA key under 2048 bits can be factored (NIST SP 800-131A; static review B10).
    if (type === "rsa" && (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      throw new Error("short");
  } catch {
    throw invalid(`${manifest.name}'s public key is not one OfRecord can check signatures with.`, [
      {
        path: ["manifest", "public_key"],
        message: "Give a P-256 or RSA public key of at least 2048 bits as a JWK.",
      },
    ]);
  }
}

/** Refuses a tick of a Scope the manifest does not ask for, or of one that is not sensitive. */
function checkTicked(scopes: readonly ResolvedScope[], ticked: readonly string[]): void {
  const sensitive = sensitiveOperations(scopes);
  const stray = ticked.filter((name) => !sensitive.includes(name));
  if (stray.length)
    throw invalid(
      `Tick only the sensitive scopes the app asks for. ${stray.join(", ")} is not one.`,
      [{ path: ["sensitive"], message: "Tick only the sensitive scopes the app asks for." }],
    );
}

/** The Projects named, each one the Organization has; refused otherwise. */
async function checkProjects(tx: Tx, ids: readonly string[]): Promise<string[]> {
  const unique = [...new Set(ids)].sort();
  const found = await rows<{ id: string }>(
    tx,
    sql`SELECT id FROM projects WHERE id = ANY(${uuidArray(unique)})`,
  );
  if (found.length !== unique.length) throw notFound("That project was not found.");
  return unique;
}

/**
 * Brings the App Actor's actor grants to `permissions` in each of `projects`: revokes the rest and
 * adds what is missing, by the acting Actor; a grant another write added meanwhile is kept.
 */
async function regrant(
  ctx: OperationContext,
  actorId: string,
  projects: readonly string[],
  permissions: readonly string[],
): Promise<void> {
  const held = await rows<{ id: string; project_id: string; permission: string }>(
    ctx.tx,
    sql`SELECT id, project_id, permission FROM actor_grants WHERE actor_id = ${actorId} AND revoked_at IS NULL`,
  );
  const wanted = new Set(projects.flatMap((p) => permissions.map((perm) => `${p}:${perm}`)));
  const stale = held.filter((g) => !wanted.has(`${g.project_id}:${g.permission}`));
  if (stale.length)
    await ctx.tx.execute(
      sql`UPDATE actor_grants SET revoked_at = ${ctx.now} WHERE id = ANY(${uuidArray(stale.map((g) => g.id))})`,
    );
  const have = new Set(held.map((g) => `${g.project_id}:${g.permission}`));
  for (const key of wanted) {
    if (have.has(key)) continue;
    const [projectId, permission] = key.split(":") as [string, string];
    await ctx.tx.execute(
      sql`INSERT INTO actor_grants (id, organization_id, actor_id, permission, project_id, created_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${actorId}, ${permission}, ${projectId}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT (actor_id, project_id, permission) WHERE revoked_at IS NULL DO NOTHING`,
    );
  }
}

/**
 * The grants an Installation's manifest, ticks, and Projects give: the operations it may call, as
 * its permission rule on its own channel, resolved now so a later release adding an operation to a
 * group widens nothing, and its App Actor's permissions in those Projects.
 */
async function grantsFor(
  ctx: OperationContext,
  row: Pick<
    InstallationDbRow,
    "id" | "slug" | "name" | "actor_id" | "manifest" | "sensitive" | "project_ids"
  >,
): Promise<void> {
  const operations = grantedOperations(resolveScopes(row.manifest), row.sensitive);
  await writeGrantRule(ctx, row, operations);
  await regrant(ctx, row.actor_id, row.project_ids, impliedPermissions(operations));
}

const changed = (ctx: OperationContext, installationId: string) =>
  ctx.emit([
    { type: "installation.changed", subjectId: installationId, projectId: null, payload: {} },
  ]);

const recorded = (
  ctx: OperationContext,
  kind: Parameters<typeof audit>[2]["kind"],
  row: Pick<InstallationDbRow, "id" | "slug">,
  detail: Record<string, unknown>,
) =>
  audit(ctx.tx, scopeOf(ctx), {
    kind,
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "installation",
    subjectId: row.id,
    detail: { slug: row.slug, ...detail },
  });

/** A live Installation by id, locked, or not found; refused for one uninstalled. */
async function liveInstallation(tx: Tx, id: string): Promise<InstallationDbRow> {
  const row = await lockedInstallation(tx, id);
  if (!row) throw notFound("That app was not found.");
  // A conflict with the Installation's state, not a bad request (static review B16).
  if (row.uninstalled_at)
    throw new ServiceError("conflict", `${row.name} was uninstalled. Install it again.`);
  return row;
}

const listInstallations = implement(contracts.listInstallations, {
  scope: "organization",
  async handler(ctx, input) {
    const live = input.include_uninstalled ? sql`true` : sql`i.uninstalled_at IS NULL`;
    const found = await readInstallations(ctx, live, input);
    return { items: found.items.map(installationRow), next_cursor: found.next_cursor };
  },
});

const getInstallation = implement(contracts.getInstallation, {
  scope: "organization",
  async handler(ctx, input) {
    const [row] = (await readInstallations(ctx, sql`i.id = ${input.installation_id}`)).items;
    if (!row) throw notFound("That app was not found.");
    return installationRow(row);
  },
});

const installApp = implement(contracts.installApp, {
  scope: "organization",
  async handler(ctx, input) {
    const { manifest } = input;
    checkRequirements(manifest, featuresOf(ctx));
    checkPublicKey(manifest);
    const scopes = resolveScopes(manifest);
    const ticked = [...new Set(input.sensitive ?? [])].sort();
    checkTicked(scopes, ticked);
    const projects = await checkProjects(ctx.tx, input.project_ids);
    const live = await one(
      ctx.tx,
      sql`SELECT 1 FROM installations WHERE slug = ${manifest.slug} AND uninstalled_at IS NULL`,
    );
    if (live) throw new ServiceError("conflict", `${manifest.name} is already installed.`);
    const actorId = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO actors (id, organization_id, kind, display_name, created_at, created_by_actor_id)
          VALUES (${actorId}, ${ctx.session.organizationId}, 'app', ${manifest.name}, ${ctx.now}, ${ctx.actor.id})`,
    );
    const clientId = `app_${newSecret().slice(0, 24)}`;
    const clientSecret = `appsecret_${newSecret()}`;
    const id = uuidv7();
    const row = {
      id,
      slug: manifest.slug,
      name: manifest.name,
      actor_id: actorId,
      manifest,
      sensitive: ticked,
      project_ids: projects,
    };
    await ctx.tx.execute(
      sql`INSERT INTO installations (id, organization_id, slug, name, actor_id, client_id, secret_hash, public_key, api_version,
            version, manifest, sensitive, project_ids, approved_by_actor_id, approved_at, created_at, updated_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${manifest.slug}, ${manifest.name}, ${actorId}, ${clientId},
            ${hashSecret(clientSecret)}, ${manifest.public_key ? JSON.stringify(manifest.public_key) : null}::jsonb,
            ${manifest.api_version}, 1, ${JSON.stringify(manifest)}::jsonb, ${sql.param(ticked)}::text[],
            ${uuidArray(projects)}, ${ctx.actor.id}, ${ctx.now}, ${ctx.now}, ${ctx.now}, ${ctx.actor.id})`,
    );
    await grantsFor(ctx, row);
    const signingSecret = newSigningSecret();
    await storeSecret(
      ctx.tx,
      ctx.ports.kms,
      { organizationId: ctx.session.organizationId, installationId: id },
      signingSecret,
      { id: uuidv7(), actorId: ctx.actor.id, now: ctx.now },
    );
    await recorded(
      ctx,
      "installation.installed",
      { id, slug: manifest.slug },
      {
        version: 1,
        projects,
        operations: grantedOperations(scopes, ticked),
        sensitive: ticked,
      },
    );
    changed(ctx, id);
    return {
      ...(await reread(ctx, id)),
      client_secret: clientSecret,
      signing_secret: signingSecret,
    };
  },
});

/** Grants a waiting version: its manifest becomes the Installation's, at the next version. */
async function approvePending(ctx: OperationContext, row: InstallationDbRow): Promise<void> {
  const next = row.pending_manifest;
  if (!next) throw invalid(`No new version of ${row.name} is waiting.`);
  await ctx.tx.execute(
    sql`UPDATE installations SET manifest = ${JSON.stringify(next)}::jsonb, name = ${next.name},
          api_version = ${next.api_version}, version = version + 1,
          public_key = ${next.public_key ? JSON.stringify(next.public_key) : null}::jsonb,
          pending_manifest = NULL, pending_at = NULL, approved_by_actor_id = ${ctx.actor.id}, approved_at = ${ctx.now}
         WHERE id = ${row.id}`,
  );
}

const updateInstallation = implement(contracts.updateInstallation, {
  scope: "organization",
  async handler(ctx, input) {
    const row = await liveInstallation(ctx.tx, input.installation_id);
    if (input.approve_pending) await approvePending(ctx, row);
    const manifest = input.approve_pending ? (row.pending_manifest as AppManifest) : row.manifest;
    const scopes = resolveScopes(manifest);
    if (input.sensitive) checkTicked(scopes, input.sensitive);
    // A tick of a Scope the approved version no longer asks for lapses with it.
    const asked = sensitiveOperations(scopes);
    const ticked = [...new Set(input.sensitive ?? row.sensitive)]
      .filter((name) => asked.includes(name))
      .sort();
    const projects = input.project_ids
      ? await checkProjects(ctx.tx, input.project_ids)
      : row.project_ids;
    await ctx.tx.execute(
      sql`UPDATE installations SET sensitive = ${sql.param(ticked)}::text[], project_ids = ${uuidArray(projects)}
           WHERE id = ${row.id}`,
    );
    await grantsFor(ctx, {
      ...row,
      name: input.approve_pending ? manifest.name : row.name,
      manifest,
      sensitive: ticked,
      project_ids: projects,
    });
    await recorded(ctx, "installation.changed", row, {
      ...(input.approve_pending ? { approved_version: row.version + 1 } : {}),
      projects,
      sensitive: ticked,
    });
    const rotated = await rotateSecrets(ctx, row, input);
    changed(ctx, row.id);
    return { ...(await reread(ctx, row.id)), ...rotated };
  },
});

/** How long a rotated signing secret still signs beside the new one, as a webhook's does. */
const SIGNING_OVERLAP_HOURS = 24;

/**
 * Rotates an Installation's secrets on request (static review B5), as GitHub Apps rotate theirs:
 * a new client secret ends the old one at once, since a leaked one must stop; a new signing secret
 * signs beside the old one for a day, so the App's receiver can change over. Each shown once.
 */
async function rotateSecrets(
  ctx: OperationContext,
  row: Pick<InstallationDbRow, "id" | "slug">,
  input: { rotate_client_secret?: true | undefined; rotate_signing_secret?: true | undefined },
) {
  const out: {
    client_secret?: string;
    signing_secret?: string;
    previous_signing_secret_expires_at?: string;
  } = {};
  if (input.rotate_client_secret) {
    const clientSecret = `appsecret_${newSecret()}`;
    await ctx.tx.execute(
      sql`UPDATE installations SET secret_hash = ${hashSecret(clientSecret)} WHERE id = ${row.id}`,
    );
    await recorded(ctx, "installation.changed", row, { rotated: "client_secret" });
    out.client_secret = clientSecret;
  }
  if (input.rotate_signing_secret) {
    const owner = { organizationId: ctx.session.organizationId, installationId: row.id };
    const until = new Date(ctx.now.getTime() + SIGNING_OVERLAP_HOURS * 3_600_000);
    const signingSecret = await rotateSecret(ctx.tx, ctx.ports.kms, owner, until, {
      id: uuidv7(),
      actorId: ctx.actor.id,
      now: ctx.now,
    });
    await recorded(ctx, "installation.changed", row, { rotated: "signing_secret" });
    out.signing_secret = signingSecret;
    out.previous_signing_secret_expires_at = until.toISOString();
  }
  return out;
}

/**
 * Whether a newer manifest asks for more, or says otherwise who it is: an operation, a host,
 * another key to sign with, or another name, description, or publisher, since the history and the
 * consent screen name the App by them (static review B13; GitHub holds a permission change).
 */
const asksMore = (before: AppManifest, after: AppManifest): boolean => {
  const grew = growth(before, after);
  // One canonical JSON, since jsonb keeps a stored key's fields in its own order (quality H-2).
  const same = (a: unknown, b: unknown) => canonical(a ?? null) === canonical(b ?? null);
  const renamed = ["name", "description", "publisher"].some(
    (k) => !same(before[k as keyof AppManifest], after[k as keyof AppManifest]),
  );
  return (
    grew.scopes.length > 0 ||
    grew.hosts.length > 0 ||
    !same(before.public_key, after.public_key) ||
    renamed
  );
};

const submitAppVersion = implement(contracts.submitAppVersion, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await liveInstallation(ctx.tx, input.installation_id);
    // The App itself submits for its own Installation; anyone else must administer the Organization.
    if (ctx.actor.kind === "app") {
      if (!ctx.permissions.owns(row.actor_id)) throw notFound("That app was not found.");
    } else ctx.require("org.manage", null);
    const { manifest } = input;
    if (manifest.slug !== row.slug)
      throw invalid(`A new version keeps the app's slug, ${row.slug}.`, [
        { path: ["manifest", "slug"], message: `Keep the slug ${row.slug}.` },
      ]);
    checkRequirements(manifest, featuresOf(ctx));
    checkPublicKey(manifest);
    resolveScopes(manifest);
    const held = asksMore(row.manifest, manifest);
    if (held) {
      await ctx.tx.execute(
        sql`UPDATE installations SET pending_manifest = ${JSON.stringify(manifest)}::jsonb, pending_at = ${ctx.now}
             WHERE id = ${row.id}`,
      );
    } else {
      // A version that asks for no more applies at once; one that asks for less takes the grants back.
      await ctx.tx.execute(
        sql`UPDATE installations SET manifest = ${JSON.stringify(manifest)}::jsonb, name = ${manifest.name},
              api_version = ${manifest.api_version}, version = version + 1, pending_manifest = NULL, pending_at = NULL
             WHERE id = ${row.id}`,
      );
      await grantsFor(ctx, { ...row, name: manifest.name, manifest });
    }
    await recorded(ctx, "installation.version_submitted", row, {
      version: row.version + 1,
      waits_for_approval: held,
    });
    changed(ctx, row.id);
    return reread(ctx, row.id);
  },
});

const uninstallApp = implement(contracts.uninstallApp, {
  scope: "organization",
  async handler(ctx, input) {
    const row = await lockedInstallation(ctx.tx, input.installation_id);
    if (!row) throw notFound("That app was not found.");
    if (row.uninstalled_at) return reread(ctx, row.id);
    const ended = await endInstallation(ctx, row);
    await writeGrantRule(ctx, row, []);
    await recorded(ctx, "installation.uninstalled", row, ended);
    changed(ctx, row.id);
    return reread(ctx, row.id);
  },
});

export const installationOperations = [
  listInstallations,
  getInstallation,
  installApp,
  updateInstallation,
  submitAppVersion,
  uninstallApp,
];
