import { uuidv7 } from "@ofrecord/db/ids";
import { oauthClients, oauthGrants } from "@ofrecord/db/schema";
import { newestApiVersion } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/oauth";
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { databaseCode, databaseConstraint, notFound, ServiceError } from "../errors.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import type { Tx } from "../session/index.ts";
import { type DescribedClient, describeClient } from "./clients.ts";
import { endedAt } from "./grants.ts";

/**
 * The Organization's list of OAuth clients (ADR 0013, section 9, Clients): an administrator allows
 * a client by its id, and revoking it ends every connection it holds in the same transaction, so
 * its tokens stop at once.
 */

const columns = {
  id: oauthClients.id,
  client_id: oauthClients.clientId,
  kind: oauthClients.kind,
  name: oauthClients.name,
  slug: oauthClients.slug,
  redirect_uris: oauthClients.redirectUris,
  access: oauthClients.access,
  api_version: oauthClients.apiVersion,
  created_by_actor_id: oauthClients.createdByActorId,
  created_at: oauthClients.createdAt,
  revoked_at: oauthClients.revokedAt,
};

type ClientRow = Awaited<ReturnType<typeof byId>>[number];
type ClientAccess = (typeof oauthClients.access.enumValues)[number];

const asRow = (r: ClientRow) => ({
  id: r.id,
  client_id: r.client_id,
  kind: r.kind,
  name: r.name,
  channel: `mcp:${r.slug}` as const,
  redirect_uris: r.redirect_uris,
  access: r.access,
  api_version: r.api_version,
  allowed_by_actor_id: r.created_by_actor_id,
  created_at: r.created_at.toISOString(),
  revoked_at: r.revoked_at?.toISOString() ?? null,
});

const byId = (tx: Tx, id: string) =>
  tx.select(columns).from(oauthClients).where(eq(oauthClients.id, id));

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
  async handler(ctx, input) {
    // Newest first, by the id the server mints, which is creation order.
    const found = await pagedRowsBy<ClientRow>(
      ctx.tx,
      input,
      { name: contracts.listOauthClients.name, direction: "desc", keys: [idKey(sql`id`)] },
      (p) =>
        sql`SELECT id, client_id, kind, name, slug, redirect_uris, access, api_version, created_by_actor_id,
                   created_at, revoked_at
              FROM oauth_clients WHERE ${p.after} ${p.tail}`,
    );
    return { items: found.items.map(asRow), next_cursor: found.next_cursor };
  },
});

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
  row: { id: string; described: DescribedClient; access: ClientAccess },
): Promise<string> {
  const { described } = row;
  const [own] = await ctx.tx
    .select({ slug: oauthClients.slug })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, described.clientId))
    .orderBy(desc(oauthClients.createdAt), desc(oauthClients.id))
    .limit(1);
  const others = await ctx.tx
    .select({ slug: oauthClients.slug })
    .from(oauthClients)
    .where(ne(oauthClients.clientId, described.clientId));
  const taken = new Set(others.map((o) => o.slug));
  for (let tries = 0; tries < 20; tries++) {
    const slug = own?.slug ?? channelSlug(described.name, taken);
    try {
      await ctx.tx.transaction((inner) =>
        inner.insert(oauthClients).values({
          id: row.id,
          organizationId: ctx.session.organizationId,
          clientId: described.clientId,
          kind: described.kind,
          name: described.name,
          slug,
          redirectUris: described.redirectUris,
          access: row.access,
          apiVersion: newestApiVersion,
          createdAt: ctx.now,
          updatedAt: ctx.now,
          createdByActorId: ctx.actor.id,
        }),
      );
      return slug;
    } catch (error) {
      if (databaseCode(error) !== "23505") throw error;
      if (own || databaseConstraint(error) === "oauth_clients_live_unique") throw ALREADY_ALLOWED();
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
    const live = await ctx.tx
      .select({ id: oauthClients.id })
      .from(oauthClients)
      .where(and(eq(oauthClients.clientId, described.clientId), isNull(oauthClients.revokedAt)));
    if (live.length > 0) throw ALREADY_ALLOWED();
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
    const [row] = await byId(ctx.tx, id);
    if (!row) throw notFound();
    return asRow(row);
  },
});

/** A client another request revoked first, as it now stands. */
async function revokedAlready(ctx: OperationContext, id: string) {
  const [after] = await byId(ctx.tx, id);
  if (!after) throw notFound();
  return asRow(after);
}

const revokeOauthClient = implement(contracts.revokeOauthClient, {
  scope: "organization",
  async handler(ctx, input) {
    const [row] = await byId(ctx.tx, input.oauth_client_id);
    if (!row) throw notFound("That client was not found.");
    if (row.revoked_at) return asRow(row);
    // Only a live client is revoked, so of two revokes at once the second finds it done.
    const revoked = await ctx.tx
      .update(oauthClients)
      .set({ revokedAt: ctx.now, revokedByActorId: ctx.actor.id })
      .where(and(eq(oauthClients.id, row.id), isNull(oauthClients.revokedAt)))
      .returning({ id: oauthClients.id });
    if (revoked.length === 0) return revokedAlready(ctx, row.id);
    const ended = await ctx.tx
      .update(oauthGrants)
      .set(endedAt(ctx.now))
      .where(and(eq(oauthGrants.oauthClientId, row.id), isNull(oauthGrants.revokedAt)))
      .returning({ id: oauthGrants.id });
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "oauth_client.revoked",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "oauth_client",
      subjectId: row.id,
      detail: { client_id: row.client_id, connections_ended: ended.length },
    });
    const [after] = await byId(ctx.tx, row.id);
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
  async handler(ctx, input) {
    const found = await pagedRowsBy<{
      oauth_client_id: string;
      name: string;
      slug: string;
      scope: string;
      connected_at: Date;
      last_used_at: Date;
    }>(
      ctx.tx,
      input,
      {
        name: contracts.listConnections.name,
        direction: "desc",
        keys: [
          instantKey(sql`x.last_used_at`),
          { ...idKey(sql`x.oauth_client_id`), cursor: { field: "oauth_client_id" } },
        ],
      },
      (p) =>
        sql`SELECT x.*${p.keys} FROM (
              SELECT c.id AS oauth_client_id, c.name, c.slug, max(g.scope) AS scope,
                     min(g.created_at) AS connected_at, max(g.updated_at) AS last_used_at
                FROM oauth_grants g JOIN oauth_clients c ON c.id = g.oauth_client_id
               WHERE g.actor_id = ${ctx.actor.id} AND g.revoked_at IS NULL AND c.revoked_at IS NULL
                 AND g.code_used_at IS NOT NULL AND g.refresh_expires_at > ${ctx.now}
               GROUP BY c.id, c.name, c.slug) x
             WHERE ${p.after} ${p.tail}`,
    );
    return {
      items: found.items.map((r) => ({
        oauth_client_id: r.oauth_client_id,
        name: r.name,
        channel: `mcp:${r.slug}` as const,
        // The grant's OAuth scope is space-separated tokens (RFC 6749, section 3.3).
        access: r.scope.split(" ").includes("write") ? ("write" as const) : ("read" as const),
        connected_at: r.connected_at.toISOString(),
        last_used_at: r.last_used_at.toISOString(),
      })),
      next_cursor: found.next_cursor,
    };
  },
});

/** Ends every token one client holds for the caller, at once; other members' connections stay. */
const disconnectConnection = implement(contracts.disconnectConnection, {
  scope: "own",
  async handler(ctx, input) {
    const ended = await ctx.tx
      .update(oauthGrants)
      .set(endedAt(ctx.now))
      .where(
        and(
          eq(oauthGrants.oauthClientId, input.oauth_client_id),
          eq(oauthGrants.actorId, ctx.actor.id),
          isNull(oauthGrants.revokedAt),
        ),
      )
      .returning({ id: oauthGrants.id });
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
