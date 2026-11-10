import type { ChatIdentityRow } from "@ofrecord/schemas";
import { invalid, notFound } from "../errors.ts";
import type { CallerContext, RegistryDeps } from "../registry/definition.ts";
import { sealConnect } from "./identities.ts";
import { type OAuthState, oauthReturn, sealState, unsealState } from "./workspaces.ts";

/**
 * Slack's two browser sign-ins (ADR 0014, section 4, core 2; docs/api-surface.md, Approval cards):
 * Add to Slack, which adds the app to a workspace for the Organization, and Sign in with Slack,
 * which connects a person's own Slack account from their settings, as Brex and Linear connect it,
 * so no card has to be pressed first. Both send the browser to Slack with a sealed state naming the
 * person and their Organization, which the return must carry back to that same person; Sign in
 * with Slack's ID token must carry the state's nonce too. A matching email address is never a
 * connection: the account is the one Slack signed in.
 */

function slackOAuth(deps: RegistryDeps) {
  const oauth = deps.ports.chat?.slack?.oauth;
  if (!oauth) throw notFound("This deployment does not use Slack.");
  return oauth;
}

/**
 * Where to send the caller's browser to add Slack, or to sign in with it. Adding needs the
 * Organization's management, checked here before Slack is asked, so no one else's return can leave
 * a token at Slack that OfRecord then refuses.
 */
export async function slackAuthorizeUrl(
  deps: RegistryDeps,
  caller: CallerContext,
  kind: OAuthState["kind"],
  expect?: OAuthState["expect"],
): Promise<string> {
  const oauth = slackOAuth(deps);
  if (kind === "install") await deps.registryCall("list-chat-workspaces", caller, {});
  const { state, nonce } = await sealState(deps.ports.kms, {
    kind,
    platform: "slack",
    organization_id: caller.session.organizationId,
    actor_id: caller.actor.id,
    ...(expect ? { expect } : {}),
    now: deps.clock.now(),
  });
  return oauth.authorizeUrl(kind, { state, nonce, redirectUri: oauthReturn(deps.publicUrl, kind) });
}

/** Why a Sign in with Slack's return does not connect. */
const refused =
  "This Slack sign-in has expired or is not yours. Choose Connect Slack again in settings.";

/** Whether the account Slack signed in is the one a Connect link named. */
const sameAccount = (
  user: { tenantId: string; userId: string; teamId?: string },
  expect: NonNullable<OAuthState["expect"]>,
) =>
  user.userId === expect.user_id &&
  (user.tenantId === expect.tenant_id || user.teamId === expect.tenant_id);

/**
 * A Sign in with Slack's return: the state checked against the caller, the code exchanged for the
 * account Slack signed in, and the account connected through `connect-chat-identity`, sealed as
 * proven to the caller, so its rules hold the same: one account to one person, and only in a
 * workspace the Organization added. Where it confirms a Connect link, Slack must have signed in
 * the very account the link named, so a link a stranger sent cannot connect their account to the
 * person who opened it (static review C-2; Slack's account-linking guidance).
 */
export async function slackSignedIn(
  deps: RegistryDeps,
  caller: CallerContext,
  input: { code: string; state: string },
): Promise<ChatIdentityRow> {
  const oauth = slackOAuth(deps);
  const now = deps.clock.now();
  const state = await unsealState(deps.ports.kms, input.state, now);
  if (
    state?.kind !== "sign-in" ||
    // A state sealed for another platform's callback is not this one's.
    state.platform !== "slack" ||
    state.actor_id !== caller.actor.id ||
    state.organization_id !== caller.session.organizationId
  )
    throw invalid(refused);
  const user = await oauth.signIn({
    code: input.code,
    redirectUri: oauthReturn(deps.publicUrl, "sign-in"),
    nonce: state.nonce,
  });
  if (state.expect && !sameAccount(user, state.expect))
    throw invalid(
      `You signed in to Slack as ${user.name ?? "another account"}, but this connect link is for ${state.expect.name ?? "another account"}. Nothing was connected.`,
    );
  const token = await sealConnect(deps.ports.kms, {
    platform: "slack",
    user,
    now,
    provenFor: caller.actor.id,
    ...(state.expect ? { nonce: state.expect.nonce } : {}),
  });
  const connected = await deps.registryCall("connect-chat-identity", caller, { token });
  return connected.body as ChatIdentityRow;
}
