import { randomBytes } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { isPortError } from "@ofrecord/ports";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { databaseConstraint, invalid, refused, ServiceError } from "../errors.ts";
import { sha256Base64Url } from "../hash.ts";
import { meetingSettingsOf } from "../meetings/settings.ts";
import { runInContext } from "../registry/context.ts";
import {
  type CallerContext,
  implement,
  type OperationContext,
  type ServiceDeps,
} from "../registry/definition.ts";
import { seal, unsealFresh } from "../sealed.ts";
import { one } from "../session/index.ts";
import { lockTx } from "../sql.ts";
import { record } from "./admin.ts";
import { ensureRow, shown } from "./settings.ts";

/**
 * The Organization's Microsoft tenant, claimed through its administrator's consent (static review
 * SB-1; docs/deployment-profiles.md, Microsoft 365 context and search), as Slack's workspace is
 * claimed by Add to Slack. Typing a tenant id proves nothing, and the app's own reads of a tenant's
 * Teams meetings, messages, and the Case mailbox serve whoever names it, so a tenant is kept only
 * after Entra's admin consent page, a sign-in to the tenant it named whose ID token names it, and
 * the app's own token there. The state is sealed through the KMS port, names the Organization and
 * the administrator, works ten minutes, and once (its nonce is kept with the claim); a unique index
 * on live claims refuses a second Organization.
 */
const MINUTES = 10;
const PURPOSE = { purpose: "microsoft-tenant" };
/** The API paths Entra sends the browser back to, consent first; the API mounts its routes here. */
export const microsoftTenantPaths = {
  consented: "/microsoft/consented",
  signedIn: "/microsoft/signed-in",
} as const;
const TAKEN = "That Microsoft tenant is already connected to another OfRecord organization.";
const EXPIRED = "This Microsoft sign-in has expired or is not yours. Choose Connect again.";

const State = z.object({
  organization_id: z.string(),
  actor_id: z.string(),
  nonce: z.string(),
  expires_at: z.number(),
  /** Set once the consent page named it: the sign-in that proves it follows. */
  tenant: z.string().optional(),
  verifier: z.string().optional(),
});
type State = z.infer<typeof State>;

const at = (publicUrl: string, path: string) => new URL(path, new URL(publicUrl).origin).toString();

function portOf(ports: ServiceDeps["ports"]) {
  if (ports.microsoftTenant) return ports.microsoftTenant;
  throw refused({
    code: "microsoft-tenant-unavailable",
    message: "This deployment reads the Microsoft tenant it was set up with.",
  });
}

/** The sealed state the caller started, or a refusal when it is not theirs or has lapsed. */
async function stateOf(deps: ServiceDeps, caller: CallerContext, sealed: string): Promise<State> {
  const opened = await unsealFresh(deps.ports.kms, State, sealed, PURPOSE, deps.clock.now());
  const state = opened.ok ? opened.value : null;
  if (
    !state ||
    state.actor_id !== caller.actor.id ||
    state.organization_id !== caller.session.organizationId
  )
    throw invalid(EXPIRED);
  return state;
}

const connectMicrosoftTenant = implement(contracts.connectMicrosoftTenant, {
  scope: "organization",
  async handler(ctx) {
    const port = portOf(ctx.ports);
    const state: State = {
      organization_id: ctx.session.organizationId,
      actor_id: ctx.actor.id,
      nonce: uuidv7(),
      expires_at: ctx.now.getTime() + MINUTES * 60_000,
    };
    return {
      authorize_url: port.consentUrl({
        state: await seal(ctx.ports.kms, state, PURPOSE),
        redirectUri: at(ctx.publicUrl, microsoftTenantPaths.consented),
      }),
    };
  },
});

/**
 * Entra's consent page returned the tenant it was granted in, the browser's word for it: the
 * administrator now signs in to that tenant alone. Answers where the browser goes.
 */
export async function consentedMicrosoftTenant(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { state: string; tenant: string; adminConsent: boolean },
): Promise<string> {
  const port = portOf(deps.ports);
  const state = await stateOf(deps, caller, input.state);
  if (!input.adminConsent || !/^[0-9a-f-]{36}$/i.test(input.tenant)) throw invalid(EXPIRED);
  const verifier = randomBytes(32).toString("base64url");
  const next: State = { ...state, tenant: input.tenant.toLowerCase(), verifier };
  return port.signInUrl({
    tenant: next.tenant as string,
    state: await seal(deps.ports.kms, next, PURPOSE),
    challenge: sha256Base64Url(verifier),
    nonce: state.nonce,
    redirectUri: at(deps.publicUrl, microsoftTenantPaths.signedIn),
  });
}

/** The sign-in to the tenant: kept as the Organization's when Entra proves it, once. */
export async function finishMicrosoftTenant(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { code: string; state: string },
): Promise<string> {
  const port = portOf(deps.ports);
  const state = await stateOf(deps, caller, input.state);
  if (!(state.tenant && state.verifier)) throw invalid(EXPIRED);
  const context = {
    auditSubject: { kind: "operation" as const, detail: { operation: "connect-microsoft-tenant" } },
  };
  // A caller no longer an administrator has their code refused before Entra is asked to exchange
  // it; `claim` checks again as it binds the tenant, since the exchange takes a moment (quality H-7).
  await runInContext(deps, caller, context, async (ctx) => ctx.require("org.manage", null));
  const proven = await port
    .confirm({
      tenant: state.tenant,
      code: input.code,
      verifier: state.verifier,
      nonce: state.nonce,
      redirectUri: at(deps.publicUrl, microsoftTenantPaths.signedIn),
    })
    .catch((error: unknown) => {
      if (isPortError(error, "invalid_input") || isPortError(error, "not_consented"))
        throw invalid(EXPIRED);
      throw error;
    });
  await runInContext(deps, caller, context, (ctx) =>
    claim(ctx, proven.tenantId, state.nonce, proven.account),
  );
  return proven.tenantId;
}

async function claim(ctx: OperationContext, tenantId: string, nonce: string, account: string) {
  // Held to the permission when the tenant is bound, not only when the trip began (quality H-7).
  ctx.require("org.manage", null);
  const organizationId = ctx.session.organizationId;
  await lockTx(ctx.tx, "organization_settings", organizationId);
  const used = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM organization_settings WHERE teams_tenant_state_nonce = ${nonce}`,
  );
  if (used) throw invalid(EXPIRED);
  const from = (await meetingSettingsOf(ctx.tx, organizationId)).teams_tenant_id;
  await ensureRow(ctx);
  await ctx.tx
    .execute(
      sql`UPDATE organization_settings
             SET teams_tenant_id = ${tenantId}, teams_tenant_claimed_at = ${ctx.now},
                 teams_tenant_claimed_by_actor_id = ${ctx.actor.id}, teams_tenant_state_nonce = ${nonce}
           WHERE organization_id = ${organizationId}`,
    )
    .catch((error: unknown) => {
      // One Organization's at a time: a clash on the unique tenant is a conflict, which the
      // browser's return reads as taken (meeting-platforms.ts); no operation answers it.
      if (databaseConstraint(error) === "organization_settings_teams_tenant_unique")
        throw new ServiceError("conflict", TAKEN);
      throw error;
    });
  await record(ctx, "settings.changed", "organization", organizationId, {
    setting: "teams_tenant_id",
    from,
    to: tenantId,
    by: "admin_consent",
    account,
  });
}

const disconnectMicrosoftTenant = implement(contracts.disconnectMicrosoftTenant, {
  scope: "organization",
  async handler(ctx) {
    const organizationId = ctx.session.organizationId;
    await lockTx(ctx.tx, "organization_settings", organizationId);
    const from = (await meetingSettingsOf(ctx.tx, organizationId)).teams_tenant_id;
    if (from !== null) {
      await ctx.tx.execute(
        sql`UPDATE organization_settings
               SET teams_tenant_id = NULL, teams_tenant_claimed_at = NULL, teams_tenant_claimed_by_actor_id = NULL
             WHERE organization_id = ${organizationId}`,
      );
      await record(ctx, "settings.changed", "organization", organizationId, {
        setting: "teams_tenant_id",
        from,
        to: null,
      });
    }
    return shown(ctx);
  },
});

export const microsoftTenantOperations = [connectMicrosoftTenant, disconnectMicrosoftTenant];
