import {
  type ContextAccess,
  type ContextSourcePort,
  isPortError,
  type RefreshGrant,
} from "@ofrecord/ports";
import {
  type ContextSource,
  contextProviderWords,
  contextSourceWords,
} from "@ofrecord/schemas/context";
import { caseIn } from "../cases/rows.ts";
import {
  type AccountPurpose,
  endConnection,
  keepRotated,
  liveConnections,
  refreshTokenOf,
} from "../connections/grants.ts";
import { refused } from "../errors.ts";
import { meetingDefaults, meetingSettingsOf } from "../meetings/settings.ts";
import { readProject } from "../projects.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import type { Tx } from "../session/index.ts";

/**
 * What a read of another app as someone uses (ADR 0014, section 7): a person's own grant, unsealed
 * for one request, or the Organization's Microsoft tenant for the app's own reads; and the refusal
 * when there is none. Search, pasted links, and the Case mailbox all read through these.
 */
type Ctx = OperationContext;

/** The grant's purpose in `account_connections`. */
export const CONTEXT_PURPOSE = "context";
const PURPOSE = CONTEXT_PURPOSE;

const appOf = (source: string) => contextSourceWords[source as ContextSource] ?? source;

/** The Organization's Microsoft tenant: as an administrator recorded it, or the deployment's own. */
export async function microsoftTenantOf(
  tx: Tx,
  deps: Pick<Ctx, "defaults" | "ports">,
  organizationId: string,
  port?: ContextSourcePort,
): Promise<string | null> {
  const set = await meetingSettingsOf(tx, organizationId);
  return (
    set.teams_tenant_id ??
    meetingDefaults(deps.defaults, deps.ports).teams_tenant_id ??
    port?.homeTenant ??
    null
  );
}

/**
 * The Organization's own tenant at a provider whose accounts have one: Microsoft's. A person's
 * Microsoft sign-in goes there, and an account of another tenant does not connect (SB-6).
 */
export const organizationTenant = (
  ctx: Pick<Ctx, "tx" | "defaults" | "ports" | "session">,
  provider: string,
): Promise<string | null> =>
  provider === "microsoft"
    ? microsoftTenantOf(ctx.tx, ctx, ctx.session.organizationId)
    : Promise.resolve(null);

/**
 * What a read of `port` for the caller uses, gathered before any app is asked: the caller's own
 * grant for an app that reads with one, or the Organization's tenant for one the app reads itself.
 * `kept` writes the refresh token the provider rotated to, in the caller's own transaction.
 */
export interface PreparedAccess {
  access: ContextAccess | undefined;
  kept(ctx: Ctx): Promise<void>;
  /** The grant ended at the provider: its row is ended in the caller's transaction. */
  ended(ctx: Ctx): Promise<void>;
}

export async function accessFor(
  deps: ServiceDeps,
  caller: CallerContext,
  port: ContextSourcePort,
): Promise<PreparedAccess> {
  const none = { kept: async () => {}, ended: async () => {} };
  if (!port.signIn) {
    // The app's own access, and for a port that checks membership first, who is reading (SB-2).
    const { tenantId, member } = await runAs(deps, caller, "link-context", async (ctx) => ({
      tenantId: await microsoftTenantOf(ctx.tx, ctx, ctx.session.organizationId, port),
      member: port.checksMember
        ? (await liveConnections(ctx.tx, ctx.actor.id, PURPOSE)).find(
            (c) => c.provider === port.checksMember?.provider,
          )?.subject
        : null,
    }));
    return { access: tenantId ? { tenantId, ...(member ? { member } : {}) } : undefined, ...none };
  }
  const prepared = await grantFor(deps, caller, port.signIn.provider, "link-context");
  // A grant that does not serve this app is as none: the person connects the app first (N-scopes).
  const serves =
    !port.signIn.appsGranted ||
    port.signIn.appsGranted(prepared?.scopes ?? []).includes(port.source);
  return prepared && serves
    ? { access: { grant: prepared.grant }, kept: prepared.kept, ended: prepared.ended }
    : { access: undefined, ...none };
}

/**
 * The caller's live grant at a provider, unsealed for this one request, or null when they have not
 * connected it. `kept` writes the refresh token the provider rotated to, and `ended` ends the grant,
 * each in a transaction of the caller's.
 */
export async function grantFor(
  deps: ServiceDeps,
  caller: CallerContext,
  provider: string,
  operation: string,
  /** The grant's purpose in `account_connections`: a context source's, or a calendar's. */
  purpose: AccountPurpose = PURPOSE,
): Promise<{
  grant: RefreshGrant;
  account: string;
  /** The scopes the grant holds, which say the apps it serves. */
  scopes: string[];
  kept(ctx: Ctx): Promise<void>;
  ended(ctx: Ctx): Promise<void>;
} | null> {
  const row = await runAs(deps, caller, operation, async (ctx) =>
    (await liveConnections(ctx.tx, ctx.actor.id, purpose)).find((c) => c.provider === provider),
  );
  if (!row) return null;
  // A grant sealed under a key this deployment no longer holds is of no use: it is ended, and the
  // person connects again, as after the provider ended it.
  const sealed = await refreshTokenOf(deps.ports.kms, purpose, caller.actor.id, row).catch(
    (error: unknown) => {
      // The KMS refuses the key, or what it answers is not the token sealed.
      if (isPortError(error) || error instanceof SyntaxError) return null;
      throw error;
    },
  );
  if (sealed === null) {
    await runAs(deps, caller, operation, (ctx) => endConnection(ctx.tx, row.id, ctx.now));
    return null;
  }
  let rotated: string | undefined;
  const grant = {
    refreshToken: sealed,
    // The next read of this request, such as an attachment's, uses the newest token too.
    rotated: (next: string) => {
      rotated = next;
      grant.refreshToken = next;
    },
  };
  return {
    grant,
    account: row.account,
    scopes: row.scopes,
    kept: async (ctx) => {
      if (rotated) await keepRotated(ctx.tx, ctx.ports.kms, purpose, ctx.actor.id, row, rotated);
    },
    ended: (ctx) => endConnection(ctx.tx, row.id, ctx.now),
  };
}

/**
 * Refuses, before any app is asked or any byte stored, a caller who may not take `contract` on the
 * Case `input` names: the contract's permissions in the Project, and the Case read as the caller.
 * A stopgap: the registry checks an operation's scope only after its `prepare`
 * (registry/execute.ts, held by wave 7), so each context operation whose `prepare` reads another
 * app checks here first. It goes once the registry checks scope before `prepare` (the held
 * follow-up "scope before prepare in execute.ts", lane svc-assistant E-7).
 */
export const mayAct = (
  deps: ServiceDeps,
  caller: CallerContext,
  contract: { name: string; permissions: readonly string[] },
  input: { project_id: string; case_id: string },
): Promise<void> =>
  runAs(deps, caller, contract.name, async (ctx) => {
    await readProject(ctx.tx, input.project_id, { lock: false, visible: true });
    for (const permission of contract.permissions) ctx.require(permission, input.project_id);
    await caseIn(ctx.tx, input);
  });

/** The refusal for an app the caller has not connected, or whose grant ended, or one not set up. */
export function accountNeeded(
  port: Pick<ContextSourcePort, "source" | "signIn" | "checksMember">,
  error: unknown,
  access?: ContextAccess,
) {
  const app = appOf(port.source);
  // The app reads it, but only once it finds the person in the chat or team by their own account.
  if (port.checksMember && access && "tenantId" in access && !access.member)
    return checkAccountNeeded(port.checksMember.provider, true, `are in that ${app} chat or team`);
  const account = providerWords(port.signIn?.provider ?? "");
  if (isPortError(error, "access_revoked"))
    return refused({
      code: "context-account-needed",
      message: `Your ${account} connection has ended. Connect it again in Settings, Connected accounts.`,
    });
  return refused({
    code: "context-account-needed",
    message: port.signIn
      ? `Connect your ${account} account in Settings, Connected accounts, to add from ${app}.`
      : `OfRecord is not set up to read ${app} here. Ask an administrator.`,
  });
}

const providerWords = (provider: string) =>
  contextProviderWords[provider as keyof typeof contextProviderWords] ?? provider;

/** Whether a person may connect an account at this provider here, for search or a source. */
export const connectable = (ports: ServiceDeps["ports"], provider: string) =>
  [...Object.values(ports.contextSearch ?? {}), ...Object.values(ports.contextSources ?? {})].some(
    (p) => p.signIn?.provider === provider,
  );

/**
 * The refusal for a check OfRecord makes by the caller's own account at a provider, such as being
 * in a Teams chat or invited to a meeting: connect it, or, where none can be connected here, ask
 * an administrator.
 */
export function checkAccountNeeded(provider: string, available: boolean, check: string) {
  const account = providerWords(provider);
  return refused({
    code: "context-account-needed",
    message: available
      ? `Connect your ${account} account in Settings, Connected accounts, so OfRecord can check you ${check}.`
      : `OfRecord is not set up to connect a ${account} account here, so it cannot check you ${check}. Ask an administrator.`,
  });
}
