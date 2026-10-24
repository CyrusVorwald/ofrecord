import { caseLabel, evaluate, linkPreview } from "@ofrecord/engine";
import type {
  ChatAccess,
  ChatCard,
  ChatInbound,
  ChatPlatform,
  ChatUnfurl,
  ChatUser,
} from "@ofrecord/ports";
import { isRowId } from "@ofrecord/schemas/uuid";
import { sql } from "drizzle-orm";
import { loadCase } from "../cases/load-state.ts";
import { isServiceError } from "../errors.ts";
import { systemActorOf } from "../permissions.ts";
import { one, rows, withSession } from "../session/index.ts";
import { sealConnect } from "./identities.ts";
import type { ChatDeps } from "./view.ts";
import { accessFor } from "./workspaces.ts";

/**
 * A pasted case link's preview in Teams or Slack (wave 7, CMP-7), as Slack's apps answer
 * `link_shared` and Teams' messaging extensions answer a pasted link: the case's Process and
 * number, its active stage, and the engine's sentence of whom it waits on, said without a reader,
 * since everyone in the conversation sees it; never its title, facts, or anything typed. Only for
 * an address of this deployment's own case page, only when the account that pasted it is a live
 * chat identity of a Member of the case's Organization, and only when that Member can read the
 * case, which their own session decides, as it does every read. An account not connected is
 * offered Connect, privately, by the platform's own prompt.
 */

/** A case's page as the web app addresses it: `/projects/<slug>/cases/<case id>`, anything after. */
const CASE_PATH = /^\/projects\/([a-z0-9-]{1,100})\/cases\/([0-9a-f-]{36})(?:[/?#]|$)/;

/** The case pages among `urls`, on this deployment's own origin, each once, in order. */
export function caseRefsOf(
  urls: readonly string[],
  publicUrl: string,
): { url: string; slug: string; caseId: string }[] {
  const origin = new URL(publicUrl).origin;
  const seen = new Set<string>();
  return urls.flatMap((url) => {
    if (!URL.canParse(url)) return [];
    const at = new URL(url);
    const found = at.origin === origin ? CASE_PATH.exec(at.pathname) : null;
    if (!found || !isRowId(found[2] ?? "") || seen.has(url)) return [];
    seen.add(url);
    return [{ url, slug: found[1] as string, caseId: found[2] as string }];
  });
}

type Link = Extract<ChatInbound, { kind: "link" }>;

/** Who pasted it, as each Organization that knows the account knows them. */
interface Known {
  organizationId: string;
  actorId: string;
}

/** Slack: the one Organization that added the tenant's workspace, and its Member with this account. */
async function slackAccount(deps: ChatDeps, user: ChatUser) {
  const workspace = await withSession(
    deps.db,
    { chatPlatform: "slack", chatTenantId: user.tenantId },
    (tx) =>
      one<{ organization_id: string }>(
        tx,
        sql`SELECT organization_id FROM chat_workspaces WHERE platform = 'slack' AND tenant_id = ${user.tenantId} AND revoked_at IS NULL`,
      ),
  );
  if (!workspace) return undefined;
  const organizationId = workspace.organization_id;
  const system = await withSession(deps.db, { organizationId }, (tx) =>
    systemActorOf(tx, organizationId),
  );
  if (!system) return undefined;
  return withSession(deps.db, { organizationId, actorId: system.id }, async (tx) => {
    const found = await one<{ actor_id: string }>(
      tx,
      sql`SELECT actor_id FROM chat_identities
           WHERE platform = 'slack' AND tenant_id = ${user.tenantId} AND user_id = ${user.userId} AND revoked_at IS NULL`,
    );
    const workspaceAccess = await accessFor(tx, deps.ports.kms, "slack", user.tenantId);
    return {
      known: found ? [{ organizationId, actorId: found.actor_id }] : [],
      ...(workspaceAccess?.access ? { access: workspaceAccess.access } : {}),
    };
  });
}

/** Teams: every Organization whose Member holds this account, live; the app is the deployment's own. */
async function teamsAccount(deps: ChatDeps, user: ChatUser) {
  const found = await withSession(
    deps.db,
    { chatPlatform: "teams", chatTenantId: user.tenantId, chatUserId: user.userId },
    (tx) =>
      rows<{ organization_id: string; actor_id: string }>(
        tx,
        sql`SELECT organization_id, actor_id FROM chat_identities
             WHERE platform = 'teams' AND tenant_id = ${user.tenantId} AND user_id = ${user.userId} AND revoked_at IS NULL
             ORDER BY created_at, id`,
      ),
  );
  return { known: found.map((r) => ({ organizationId: r.organization_id, actorId: r.actor_id })) };
}

/**
 * The preview of one case as the Member who pasted it reads it, or none when they cannot: the case
 * row and its state read under their own session, then evaluated with no reader, so the sentence
 * names people and never says "you".
 */
async function previewAs(
  deps: ChatDeps,
  who: Known,
  ref: { url: string; slug: string; caseId: string },
): Promise<ChatCard | undefined> {
  const now = deps.clock.now();
  try {
    return await withSession(deps.db, who, async (tx) => {
      const head = await one<{ number: number; process_name: string; slug: string }>(
        tx,
        sql`SELECT c.number, p.name AS process_name, pr.slug FROM cases c
              JOIN processes p ON p.id = c.process_id JOIN projects pr ON pr.id = c.project_id
             WHERE c.id = ${ref.caseId}`,
      );
      if (!head || head.slug !== ref.slug) return undefined;
      const loaded = await loadCase({ tx, now }, { caseId: ref.caseId });
      const evaluation = evaluate(loaded.state, now);
      const active = evaluation.stages.filter((st) => st.status === "active").map((st) => st.name);
      const where = evaluation.ended
        ? linkPreview.ended(evaluation.ended.state)
        : evaluation.headline;
      const stages = evaluation.ended ? null : linkPreview.stages(active);
      return {
        summary: linkPreview.summary(head.process_name, head.number, [stages, where]),
        eyebrow: head.process_name,
        title: caseLabel(head.number),
        blocks: [stages, where]
          .filter((l): l is string => l !== null)
          .map((text) => ({ kind: "text" as const, text })),
        actions: [{ kind: "open" as const, label: "Open in OfRecord", url: ref.url }],
      };
    });
  } catch (error) {
    // A case the Member cannot read is no preview; anything else is the server's.
    if (isServiceError(error) && error.status === 404) return undefined;
    throw error;
  }
}

/**
 * What a pasted link is answered with, and the workspace's access to answer it with (Slack), or
 * nothing to say: no case page of this deployment in it, an account no Organization knows on a
 * platform where it is offered nothing, or no case the person can read.
 */
export async function unfurlLink(
  deps: ChatDeps,
  platform: ChatPlatform,
  link: Link,
): Promise<{ answer: ChatUnfurl; access?: ChatAccess } | undefined> {
  const refs = caseRefsOf(link.urls, deps.publicUrl);
  if (!refs.length) return undefined;
  const account =
    platform === "slack"
      ? await slackAccount(deps, link.user)
      : await teamsAccount(deps, link.user);
  // A Slack workspace no Organization added has no token to answer with.
  if (!account || (platform === "slack" && !("access" in account))) return undefined;
  const access = "access" in account ? { access: account.access as ChatAccess } : {};
  if (!account.known.length) {
    const sealed = await sealConnect(deps.ports.kms, {
      platform,
      user: link.user,
      now: deps.clock.now(),
    });
    const url = new URL(`/chat/connect/${sealed}`, new URL(deps.publicUrl).origin).toString();
    return { answer: { connect: { url, text: linkPreview.connect(platform) } }, ...access };
  }
  const previews: { url: string; card: ChatCard }[] = [];
  for (const ref of refs)
    for (const who of account.known) {
      const card = await previewAs(deps, who, ref);
      if (!card) continue;
      previews.push({ url: ref.url, card });
      break;
    }
  return previews.length ? { answer: { previews }, ...access } : undefined;
}
