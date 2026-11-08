import { approvalCard } from "@ofrecord/engine";
import type { ChatPlatform } from "@ofrecord/ports";
import { chatPlatformNames } from "@ofrecord/schemas/lists";
import { invalid, notFound } from "../errors.ts";
import type { CallerContext, RegistryDeps } from "../registry/definition.ts";
import { withSession } from "../session/index.ts";
import { connectCode, sealConnect, tokenProblems, unsealConnect } from "./identities.ts";
import { slackAuthorizeUrl } from "./sign-in.ts";
import { liveWorkspace } from "./workspaces.ts";

/**
 * Confirming a Connect link (ADR 0014, section 4, core 2; static review C-2). A link heard in chat
 * names an account but proves nothing about who opens it, so once the signed-in person confirms
 * it, the platform must prove the account is theirs before anything connects:
 * - Slack signs the person in (Sign in with Slack), and the return connects only the very account
 *   the link named, as Slack's own account-linking guidance asks.
 * - Teams has no sign-in OfRecord can ask of every tenant, so OfRecord posts a six-digit code to the
 *   account's own conversation and the page asks for it back, as Bot Framework's account linking
 *   asks for a magic code. The code is sealed only as its hash, in a token proven to this person.
 * A Member whose sign-in is the same Entra tenant and object needs neither (identities.ts).
 */
export type Confirmed =
  | { kind: "slack"; url: string }
  | { kind: "code"; pending: string; platform: ChatPlatform; name: string | null };

/** What a Connect link names, for the page that confirms it: the platform, the account, and the workspace. */
export async function connecting(deps: RegistryDeps, sealed: string, organizationId?: string) {
  const opened = await unsealConnect(deps.ports.kms, sealed, deps.clock.now());
  if (!opened.ok)
    return {
      ok: false as const,
      reason: opened.reason,
      message: tokenProblems(opened.reason === "expired" ? opened.platform : undefined)[
        opened.reason
      ],
    };
  const { token } = opened;
  // The workspace's name, as the Organization added it, which the platform verified at install.
  const workspace =
    token.platform === "slack" && organizationId
      ? await withSession(deps.db, { organizationId }, (tx) =>
          liveWorkspace(tx, {
            platform: "slack",
            tenantIds: [token.tenant_id, ...(token.team_id ? [token.team_id] : [])],
          }),
        )
      : undefined;
  return {
    ok: true as const,
    platform: token.platform,
    name: token.name ?? null,
    tenantId: token.tenant_id,
    workspace: workspace?.name ?? null,
  };
}

/**
 * The confirm on a Connect link's page, by the signed-in caller: for Slack, where to sign in; for
 * Teams, the code posted to the account and the pending token the page keeps to send it back with.
 */
export async function confirmConnect(
  deps: RegistryDeps,
  caller: CallerContext,
  sealed: string,
): Promise<Confirmed> {
  const now = deps.clock.now();
  const opened = await unsealConnect(deps.ports.kms, sealed, now);
  if (!opened.ok)
    throw invalid(
      tokenProblems(opened.reason === "expired" ? opened.platform : undefined)[opened.reason],
    );
  const { token } = opened;
  if (token.platform === "slack")
    return {
      kind: "slack",
      url: await slackAuthorizeUrl(deps, caller, "sign-in", {
        tenant_id: token.tenant_id,
        user_id: token.user_id,
        ...(token.name ? { name: token.name } : {}),
        nonce: token.nonce,
      }),
    };
  const port = deps.ports.chat?.[token.platform];
  if (!port?.inbound)
    throw notFound(`This deployment does not use ${chatPlatformNames[token.platform]}.`);
  if (!token.service_url || !token.conversation_id)
    throw invalid(tokenProblems(token.platform).unproven);
  const user = {
    tenantId: token.tenant_id,
    userId: token.user_id,
    ...(token.app_user_id ? { appUserId: token.app_user_id } : {}),
  };
  const { code, hash } = connectCode();
  const said = approvalCard.connectCode(code, caller.actor.displayName);
  await port.post(
    {
      user,
      conversation: { serviceUrl: token.service_url, conversationId: token.conversation_id },
    },
    {
      summary: said.summary,
      aside: true,
      title: said.title,
      blocks: said.lines.map((text, i) => ({ kind: "text" as const, text, muted: i > 0 })),
      actions: [],
    },
  );
  const pending = await sealConnect(deps.ports.kms, {
    platform: token.platform,
    user: { ...user, ...(token.name ? { name: token.name } : {}) },
    conversation: { serviceUrl: token.service_url, conversationId: token.conversation_id },
    now,
    nonce: token.nonce,
    provenFor: caller.actor.id,
    codeHash: hash,
  });
  return { kind: "code", pending, platform: token.platform, name: token.name ?? null };
}
