import type { DelegatedSignIn } from "@ofrecord/ports";
import * as contracts from "@ofrecord/schemas/contracts/context";
import { audit } from "../audit/log.ts";
import {
  type ConnectionRow,
  endConnection,
  finishConnect,
  liveConnections,
  revokeAtProvider,
  startConnect,
} from "../connections/grants.ts";
import { refused } from "../errors.ts";
import { type CallerContext, implement, type ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { CONTEXT_PURPOSE, organizationTenant } from "./access.ts";

/**
 * A person's own accounts searched and read as them (ADR 0014, section 7; docs/api-surface.md,
 * Context), such as Microsoft 365, connected only when they choose to, in Settings, Connected
 * accounts: one grant per provider for its search and its pasted links, on the calendar's grant
 * mechanism (connections/grants.ts) with the purpose `context`.
 */

const PURPOSE = CONTEXT_PURPOSE;
const RETURN_PATH = "/accounts/connected";

/** Where the provider sends the browser back, on the API process. */
const accountReturn = (publicUrl: string) =>
  new URL(RETURN_PATH, new URL(publicUrl).origin).toString();

/**
 * The providers a person may connect, each once for everything read as them there: its sign-in
 * (search's, whose scopes cover the pasted links' too) and the apps it serves.
 */
function providersOf(ports: ServiceDeps["ports"]) {
  const by = new Map<string, { signIn: DelegatedSignIn; apps: Set<string> }>();
  const add = (signIn: DelegatedSignIn | undefined, apps: readonly string[]) => {
    if (!signIn) return;
    const held = by.get(signIn.provider) ?? { signIn, apps: new Set<string>() };
    for (const a of apps) held.apps.add(a);
    by.set(signIn.provider, held);
  };
  for (const p of Object.values(ports.contextSearch ?? {})) add(p.signIn, p.covers);
  for (const p of Object.values(ports.contextSources ?? {})) add(p.signIn, [p.source]);
  return by;
}

/** The apps a grant serves: those its scopes cover, or every app where one grant serves all. */
export const grantedApps = (
  signIn: DelegatedSignIn | undefined,
  apps: Iterable<string>,
  row: Pick<ConnectionRow, "scopes"> | undefined,
): string[] =>
  row ? (signIn?.appsGranted?.(row.scopes) ?? [...apps]).filter((a) => [...apps].includes(a)) : [];

const accountShown = (
  provider: string,
  held: { signIn: DelegatedSignIn; apps: Set<string> } | undefined,
  row: ConnectionRow | undefined,
) => ({
  provider,
  apps: [...(held?.apps ?? [])],
  available: held !== undefined,
  account: row?.account ?? null,
  connected_at: row ? row.created_at.toISOString() : null,
  granted_apps: grantedApps(held?.signIn, held?.apps ?? [], row),
});

const listContextAccounts = implement(contracts.listContextAccounts, {
  scope: "organization",
  async handler(ctx) {
    const live = await liveConnections(ctx.tx, ctx.actor.id, PURPOSE);
    return {
      items: [...providersOf(ctx.ports)].map(([provider, p]) =>
        accountShown(
          provider,
          p,
          live.find((c) => c.provider === provider),
        ),
      ),
    };
  },
});

const connectContextAccount = implement(contracts.connectContextAccount, {
  scope: "organization",
  async handler(ctx, input) {
    const named = providersOf(ctx.ports).get(input.provider);
    if (!named)
      throw refused({
        code: "context-account-unavailable",
        message: "This deployment cannot connect that account.",
      });
    // Each app's scopes are asked when the person first connects it, kept with those granted.
    const held = (await liveConnections(ctx.tx, ctx.actor.id, PURPOSE)).find(
      (c) => c.provider === input.provider,
    );
    const apps = new Set([
      ...grantedApps(named.signIn, named.apps, held),
      ...(input.apps ?? [...named.apps]).filter((a) => named.apps.has(a)),
    ]);
    const scopes = named.signIn.scopesFor?.([...apps]);
    return {
      authorize_url: await startConnect(ctx, {
        purpose: PURPOSE,
        signIn: named.signIn,
        redirectUri: accountReturn(ctx.publicUrl),
        tenant: await organizationTenant(ctx, input.provider),
        ...(scopes ? { scopes } : {}),
      }),
    };
  },
});

/** The provider's return: the grant kept sealed for the person. Answers the provider. */
export async function finishContextAccount(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { code: string; state: string },
): Promise<string> {
  const { provider } = await finishConnect(deps, caller, input, {
    purpose: PURPOSE,
    signInOf: (state) => providersOf(deps.ports).get(state.provider)?.signIn,
    redirectUri: accountReturn(deps.publicUrl),
    audit: "context_account.connected",
    tenantOf: organizationTenant,
  });
  return provider;
}

const disconnectContextAccount = implement(contracts.disconnectContextAccount, {
  scope: "organization",
  prepare: (deps, caller, input) =>
    revokeAtProvider(
      deps,
      caller,
      PURPOSE,
      providersOf(deps.ports).get(input.provider)?.signIn,
      "disconnect-context-account",
    ),
  async handler(ctx, input) {
    const live = (await liveConnections(ctx.tx, ctx.actor.id, PURPOSE)).find(
      (c) => c.provider === input.provider,
    );
    if (live) {
      await endConnection(ctx.tx, live.id, ctx.now);
      await audit(ctx.tx, scopeOf(ctx), {
        kind: "context_account.disconnected",
        actorId: ctx.actor.id,
        channel: ctx.channel,
        detail: { provider: input.provider },
      });
    }
    return accountShown(input.provider, providersOf(ctx.ports).get(input.provider), undefined);
  },
});

export const contextAccountOperations = [
  listContextAccounts,
  connectContextAccount,
  disconnectContextAccount,
];
