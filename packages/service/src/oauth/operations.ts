import { uuidv7 } from "@ofrecord/db/ids";
import { newestApiVersion } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/oauth";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { databaseCode, notFound, ServiceError } from "../errors.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { type DescribedClient, describeClient } from "./clients.ts";

/**
 * The Organization's list of OAuth clients (ADR 0013, section 9, Clients): an administrator allows
 * a client by its id, and revoking it ends every connection it holds in the same transaction, so
 * its tokens stop at once.
 */

interface ClientRow {
  id: string;
  client_id: string;
  kind: "metadata_document" | "registered";
  name: string;
  slug: string;
  redirect_uris: string[];
  access: "read" | "write";
  api_version: string;
  created_by_actor_id: string;
  created_at: Date;
  revoked_at: Date | null;
}

const columns = sql`id, client_id, kind, name, slug, redirect_uris, access, api_version, created_by_actor_id, created_at, revoked_at`;

const asRow = (r: ClientRow) => ({
  id: r.id,
  client_id: r.client_id,
  kind: r.kind,
  name: r.name,
  channel: `mcp:${r.slug}`,
  redirect_uris: r.redirect_uris,
  access: r.access,
  api_version: r.api_version,
  allowed_by_actor_id: r.created_by_actor_id,
  created_at: r.created_at.toISOString(),
  revoked_at: r.revoked_at?.toISOString() ?? null,
});

const byId = (tx: Tx, id: string) =>
  one<ClientRow>(tx, sql`SELECT ${columns} FROM oauth_clients WHERE id = ${id}`);

/**
 * The client's channel name: its name in lowercase words joined by hyphens, at most 40 characters,
 * numbered when another client of the Organization, revoked ones included, already has it, so a
 * channel in the record names one client for good.
 */
export function channelSlug(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "client";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

const listOauthClients = implement(contracts.listOauthClients, {
  scope: "organization",
  async handler(ctx) {
    const found = await rows<ClientRow>(
      ctx.tx,
      sql`SELECT ${columns} FROM oauth_clients ORDER BY created_at DESC, id DESC`,
    );
    return { items: found.map(asRow) };
  },
});

/** The constraint a unique violation names, on the error or on its cause. */
const constraintOf = (error: unknown): string | undefined =>
  (error as { cause?: { constraint?: string } })?.cause?.constraint ??
  (error as { constraint?: string })?.constraint;

const ALREADY_ALLOWED = () => new ServiceError("conflict", "This client is already allowed.");

/**
 * Stores an allowed client under its channel's slug (ADR 0013, section 9): the slug it held before
 * when it is allowed again, so a rule written for its channel still binds it (wave 5 exploratory
 * X-M2), else a new one no other client ever held. Two allows at once that reach for one slug are
 * settled here, the later taking the next free one (X-N5); two of one client answer that it is
 * already allowed.
 */
async function insertClient(
  ctx: OperationContext,
  row: { id: string; described: DescribedClient; access: string },
): Promise<string> {
  const { described } = row;
  const own = await one<{ slug: string }>(
    ctx.tx,
    sql`SELECT slug FROM oauth_clients WHERE client_id = ${described.clientId} ORDER BY created_at DESC, id DESC LIMIT 1`,
  );
  const others = await rows<{ slug: string }>(
    ctx.tx,
    sql`SELECT slug FROM oauth_clients WHERE client_id <> ${described.clientId}`,
  );
  const taken = new Set(others.map((o) => o.slug));
  for (let tries = 0; tries < 20; tries++) {
    const slug = own?.slug ?? channelSlug(described.name, taken);
    try {
      await ctx.tx.transaction((inner) =>
        inner.execute(
          sql`INSERT INTO oauth_clients (id, organization_id, client_id, kind, name, slug, redirect_uris, access, api_version,
                created_at, updated_at, created_by_actor_id)
              VALUES (${row.id}, ${ctx.session.organizationId}, ${described.clientId}, ${described.kind}, ${described.name}, ${slug},
                ${sql.param(described.redirectUris)}::text[], ${row.access}, ${newestApiVersion}, ${ctx.now}, ${ctx.now}, ${ctx.actor.id})`,
        ),
      );
      return slug;
    } catch (error) {
      if (databaseCode(error) !== "23505") throw error;
      if (own || constraintOf(error) === "oauth_clients_live_unique") throw ALREADY_ALLOWED();
      taken.add(slug);
    }
  }
  throw ALREADY_ALLOWED();
}

const allowOauthClient = implement(contracts.allowOauthClient, {
  scope: "organization",
  // Reading a metadata document reaches outside, so it happens before the transaction opens.
  prepare: (deps, _caller, input): Promise<DescribedClient> =>
    describeClient(input.client_id, {
      metadataDocuments: deps.defaults.oauth_metadata_documents,
      ...(deps.fetchClientMetadata ? { fetch: deps.fetchClientMetadata } : {}),
    }),
  async handler(ctx: OperationContext, input, described: DescribedClient) {
    const live = await one(
      ctx.tx,
      sql`SELECT 1 FROM oauth_clients WHERE client_id = ${described.clientId} AND revoked_at IS NULL`,
    );
    if (live) throw ALREADY_ALLOWED();
    const id = uuidv7();
    const access = input.access ?? "write";
    const slug = await insertClient(ctx, { id, described, access });
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "oauth_client.allowed",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "oauth_client",
      subjectId: id,
      detail: { client_id: described.clientId, access, slug },
    });
    const row = await byId(ctx.tx, id);
    if (!row) throw notFound();
    return asRow(row);
  },
});

const revokeOauthClient = implement(contracts.revokeOauthClient, {
  scope: "organization",
  async handler(ctx, input) {
    const row = await byId(ctx.tx, input.oauth_client_id);
    if (!row) throw notFound("That client was not found.");
    if (row.revoked_at) return asRow(row);
    await ctx.tx.execute(
      sql`UPDATE oauth_clients SET revoked_at = ${ctx.now}, revoked_by_actor_id = ${ctx.actor.id} WHERE id = ${row.id}`,
    );
    const ended = await rows<{ id: string }>(
      ctx.tx,
      sql`UPDATE oauth_grants SET revoked_at = ${ctx.now} WHERE oauth_client_id = ${row.id} AND revoked_at IS NULL RETURNING id`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "oauth_client.revoked",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "oauth_client",
      subjectId: row.id,
      detail: { client_id: row.client_id, connections_ended: ended.length },
    });
    const after = await byId(ctx.tx, row.id);
    if (!after) throw notFound();
    return asRow(after);
  },
});

/**
 * A person's own connections (the "Connected clients" page, as GitHub lists a person's authorized
 * OAuth apps): each client they signed in to and have not disconnected, one row per client however
 * many sign-ins it took, most recently used first. A grant renews its tokens at least hourly while
 * in use, so its `updated_at` says when it was last used.
 */
const listConnections = implement(contracts.listConnections, {
  scope: "handler",
  async handler(ctx) {
    const found = await rows<{
      oauth_client_id: string;
      name: string;
      slug: string;
      scope: string;
      connected_at: Date;
      last_used_at: Date;
    }>(
      ctx.tx,
      sql`SELECT c.id AS oauth_client_id, c.name, c.slug, max(g.scope) AS scope,
                 min(g.created_at) AS connected_at, max(g.updated_at) AS last_used_at
            FROM oauth_grants g JOIN oauth_clients c ON c.id = g.oauth_client_id
           WHERE g.actor_id = ${ctx.actor.id} AND g.revoked_at IS NULL AND c.revoked_at IS NULL
             AND g.code_used_at IS NOT NULL AND g.refresh_expires_at > ${ctx.now}
           GROUP BY c.id, c.name, c.slug
           ORDER BY last_used_at DESC, c.id`,
    );
    return {
      items: found.map((r) => ({
        oauth_client_id: r.oauth_client_id,
        name: r.name,
        channel: `mcp:${r.slug}`,
        scope: r.scope,
        connected_at: r.connected_at.toISOString(),
        last_used_at: r.last_used_at.toISOString(),
      })),
    };
  },
});

/** Ends every token one client holds for the caller, at once; other members' connections stay. */
const disconnectConnection = implement(contracts.disconnectConnection, {
  scope: "handler",
  async handler(ctx, input) {
    const ended = await rows<{ id: string }>(
      ctx.tx,
      sql`UPDATE oauth_grants SET revoked_at = ${ctx.now}
           WHERE oauth_client_id = ${input.oauth_client_id} AND actor_id = ${ctx.actor.id} AND revoked_at IS NULL
          RETURNING id`,
    );
    if (ended.length > 0)
      await audit(ctx.tx, scopeOf(ctx), {
        kind: "oauth.disconnected",
        actorId: ctx.actor.id,
        channel: ctx.channel,
        subjectKind: "oauth_client",
        subjectId: input.oauth_client_id,
        detail: { connections_ended: ended.length },
      });
    return { ended: ended.length };
  },
});

export const oauthOperations = [
  listOauthClients,
  allowOauthClient,
  revokeOauthClient,
  listConnections,
  disconnectConnection,
];
