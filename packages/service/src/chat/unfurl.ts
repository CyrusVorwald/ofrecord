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
import type { RegistryDeps } from "../registry/definition.ts";
import { one, rows, withSession } from "../session/index.ts";
import { sealConnect } from "./identities.ts";
import { accessFor } from "./workspaces.ts";

/**
 * A pasted case link's preview in Teams or Slack (wave 7, CMP-7; review B1), as Slack's apps answer
 * `link_shared` and Teams' messaging extensions answer a pasted link. Everyone in the conversation
 * reads a preview, so by default it says only what an email subject may: the case's process and
 * number, and Open in OfRecord. Where the case stands and whom it waits on show only once the
 * person who posted it chose to show them, privately asked, as GitHub's Slack app asks before it
 * shows a private repository's detail; that preview is dated, since Slack never redraws it. Where
 * the platform cannot say the conversation is the workspace's own people alone, nothing more is
 * offered. Previews only an address of this deployment's own case page, only for an account that
 * is a live chat identity of a Member of the case's Organization, and only when that Member can
 * read the case, which their own session decides. An account not connected is offered Connect,
 * privately, by the platform's own prompt.
 */

/** A case's page as the web app addresses it: `/projects/<slug>/cases/<case id>`, anything after. */
const CASE_PATH = /^\/projects\/([a-z0-9-]{1,100})\/cases\/([0-9a-f-]{36})(?:[/?#]|$)/;

type Ref = { url: string; slug: string; caseId: string };
type Evaluation = ReturnType<typeof evaluate>;

/** The case pages among `urls`, on this deployment's own origin, each once, in order. */
export function caseRefsOf(urls: readonly string[], publicUrl: string): Ref[] {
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
type Pressed = Extract<ChatInbound, { kind: "action" }>;

/** Who pasted it, as each Organization that knows the account knows them. */
interface Known {
  organizationId: string;
  actorId: string;
}

/** The account's Member in one Organization, and that Organization's Slack token, read as its System. */
async function memberIn(
  deps: RegistryDeps,
  platform: ChatPlatform,
  organizationId: string,
  user: ChatUser,
) {
  const system = await withSession(deps.db, { organizationId }, (tx) =>
    systemActorOf(tx, organizationId),
  );
  if (!system) return undefined;
  return withSession(deps.db, { organizationId, actorId: system.id }, async (tx) => {
    const found = await one<{ actor_id: string }>(
      tx,
      sql`SELECT actor_id FROM chat_identities
           WHERE platform = ${platform} AND tenant_id = ${user.tenantId} AND user_id = ${user.userId} AND revoked_at IS NULL`,
    );
    const workspace = await accessFor(tx, deps.ports.kms, platform, user.tenantId);
    return {
      known: found ? [{ organizationId, actorId: found.actor_id }] : [],
      ...(workspace?.access ? { access: workspace.access } : {}),
    };
  });
}

/**
 * Slack: the one Organization that added the tenant's workspace, found before any session by a
 * function that answers its id alone (review N2), and its Member with this account.
 */
async function slackAccount(deps: RegistryDeps, user: ChatUser) {
  const found = await withSession(deps.db, {}, (tx) =>
    one<{ id: string | null }>(
      tx,
      sql`SELECT chat_workspace_organization('slack', ${user.tenantId}) AS id`,
    ),
  );
  return found?.id ? memberIn(deps, "slack", found.id, user) : undefined;
}

/** Teams: every Organization whose Member holds this account, live; the app is the deployment's own. */
async function teamsAccount(deps: RegistryDeps, user: ChatUser) {
  const found = await withSession(deps.db, {}, (tx) =>
    rows<{ organization_id: string; actor_id: string }>(
      tx,
      sql`SELECT organization_id, actor_id FROM chat_account_members('teams', ${user.tenantId}, ${user.userId})`,
    ),
  );
  return { known: found.map((r) => ({ organizationId: r.organization_id, actorId: r.actor_id })) };
}

/** A case as the Member reads it, or none when they cannot: their own session decides. */
async function readAs(
  deps: RegistryDeps,
  who: Known,
  ref: Ref,
): Promise<{ number: number; process: string; evaluation: Evaluation } | undefined> {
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
      return {
        number: head.number,
        process: head.process_name,
        evaluation: evaluate(loaded.state, now),
      };
    });
  } catch (error) {
    if (isServiceError(error) && error.status === 404) return undefined;
    throw error;
  }
}

const open = (url: string) => ({ kind: "open" as const, label: "Open in OfRecord", url });

/** What anyone in the conversation may read: the case's process and number, and Open in OfRecord. */
const minimalCard = (read: { number: number; process: string }, url: string): ChatCard => ({
  summary: linkPreview.summary(read.process, read.number, []),
  eyebrow: read.process,
  title: caseLabel(read.number),
  blocks: [],
  actions: [open(url)],
});

/**
 * Where the case stands, said to no one (the headline with no reader), dated: what its poster chose
 * to show. Never its title, its facts, or anything typed.
 */
function detailedCard(
  read: { number: number; process: string; evaluation: Evaluation },
  url: string,
  at: Date,
): ChatCard {
  const { evaluation } = read;
  const active = evaluation.stages.filter((st) => st.status === "active").map((st) => st.name);
  const where = evaluation.ended ? linkPreview.ended(evaluation.ended.state) : evaluation.headline;
  const stages = evaluation.ended ? null : linkPreview.stages(active);
  const lines = [stages, where].filter((l): l is string => l !== null);
  return {
    summary: linkPreview.summary(read.process, read.number, lines),
    eyebrow: read.process,
    title: caseLabel(read.number),
    blocks: [
      ...lines.map((text) => ({ kind: "text" as const, text })),
      { kind: "text" as const, text: linkPreview.asOf(at), muted: true },
    ],
    actions: [open(url)],
  };
}

/** The private question to the poster: Show, or Not now, each carrying where the link was posted. */
function offerCard(
  read: { number: number },
  ref: Ref,
  who: Known,
  link: Link,
  posted: NonNullable<Link["posted"]>,
): ChatCard {
  const data = (show: "1" | "0") => ({
    k: "preview",
    show,
    by: link.user.userId,
    org: who.organizationId,
    case: ref.caseId,
    slug: ref.slug,
    url: ref.url,
    ch: posted.conversationId,
    ts: posted.messageId,
  });
  return {
    summary: linkPreview.offer(read.number),
    title: caseLabel(read.number),
    blocks: [{ kind: "text", text: linkPreview.offer(read.number) }],
    actions: [
      { kind: "choose", label: linkPreview.show, data: data("1"), primary: true },
      { kind: "choose", label: linkPreview.notNow, data: data("0") },
    ],
  };
}

/**
 * What a pasted link is answered with, and the workspace's access to answer it with (Slack), or
 * nothing to say: no case page of this deployment in it, an account no Organization knows on a
 * platform where it is offered nothing, or no case the person can read. Each preview is minimal;
 * where the link was posted in a conversation of the workspace's own people, its poster is asked
 * privately whether to show more of the first case.
 */
export async function unfurlLink(
  deps: RegistryDeps,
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
  const { previews, offer } = await previewsFor(deps, refs, account.known, link);
  if (!previews.length) return undefined;
  return { answer: { previews, ...(offer ? { offer } : {}) }, ...access };
}

/** Each case the account's Member reads, minimal, and the question about the first where it was posted. */
async function previewsFor(
  deps: RegistryDeps,
  refs: Ref[],
  known: Known[],
  link: Link,
): Promise<{ previews: { url: string; card: ChatCard }[]; offer?: ChatCard }> {
  const { posted } = link;
  const previews: { url: string; card: ChatCard }[] = [];
  let offer: ChatCard | undefined;
  for (const ref of refs) {
    const found = await firstReader(deps, known, ref);
    if (!found) continue;
    previews.push({ url: ref.url, card: minimalCard(found.read, ref.url) });
    if (!offer && posted) offer = offerCard(found.read, ref, found.who, link, posted);
  }
  return { previews, ...(offer ? { offer } : {}) };
}

/** The first of the account's Members who reads the case, with what they read. */
async function firstReader(deps: RegistryDeps, known: Known[], ref: Ref) {
  for (const who of known) {
    const read = await readAs(deps, who, ref);
    if (read) return { who, read };
  }
  return undefined;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The private message replaced once its poster answered. */
const said = (line: string): ChatCard => ({ summary: line, title: line, blocks: [], actions: [] });

/**
 * The poster's answer to "Show where Case 12 stands to everyone here?" (review B1): Not now leaves
 * the minimal preview; Show reads the case again as the person who pressed, who must be the live
 * account of a Member of the Organization the question named and still read the case, and sends
 * the dated detail by `chat.unfurl` to the message the link was posted in, never anywhere else.
 * Answers what the private message then says, or undefined for a press that is not this question.
 */
export async function choosePreview(
  deps: RegistryDeps,
  platform: ChatPlatform,
  pressed: Pressed,
): Promise<ChatCard | undefined> {
  const d = pressed.data;
  if (text(d.k) !== "preview") return undefined;
  const ref = { url: text(d.url), slug: text(d.slug), caseId: text(d.case) };
  const organizationId = text(d.org);
  const posted = { channel: text(d.ch), ts: text(d.ts) };
  const valid =
    text(d.by) === pressed.user.userId &&
    isRowId(organizationId) &&
    caseRefsOf([ref.url], deps.publicUrl)[0]?.caseId === ref.caseId &&
    posted.channel === pressed.conversation.conversationId &&
    posted.ts !== "";
  if (!valid) return said(linkPreview.unavailable);
  const member = await memberIn(deps, platform, organizationId, pressed.user);
  const who = member?.known[0];
  const read = who && (await readAs(deps, who, ref));
  if (!read) return said(linkPreview.unavailable);
  if (text(d.show) !== "1") return said(linkPreview.notShown(read.number));
  const port = deps.ports.chat?.[platform];
  const unfurl = port?.unfurl?.bind(port);
  if (!unfurl) return said(linkPreview.notShown(read.number));
  const link: Link = {
    kind: "link",
    urls: [ref.url],
    user: pressed.user,
    at: { channel: posted.channel, ts: posted.ts },
  };
  const failed: string[] = [];
  await unfurl(
    link,
    { previews: [{ url: ref.url, card: detailedCard(read, ref.url, deps.clock.now()) }] },
    member?.access,
  ).reply?.((reason) => failed.push(reason));
  return said(failed.length ? linkPreview.notShown(read.number) : linkPreview.shown(read.number));
}
