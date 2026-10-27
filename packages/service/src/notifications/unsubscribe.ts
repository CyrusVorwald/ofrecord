import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { type HeldNoticeKind, heldNoticeKinds } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { ServiceDeps } from "../registry/definition.ts";
import { rows, type Tx, withSession } from "../session/index.ts";
import { DEFAULT_MODES } from "./preferences.ts";

/**
 * One-click unsubscribe (wave 7, ET-7; RFC 8058, as Gmail and Yahoo ask of mail people may not
 * want): the daily summary, a mention, and a View's match carry `List-Unsubscribe` with a link that
 * turns that kind off for its Member, and nothing that asks for a decision ever does. The link's
 * token is sealed with the deployment's key, naming the Organization, the Member, and what it stops,
 * so it needs no table and cannot be made for another person. Following the link with `GET` changes
 * nothing (a mail scanner opens links); the `POST` the mail client sends, or the page's button, does.
 */

/** The kinds of notice that carry the link, and what each stops: the summary stops every held kind it gathers. */
const unsubscribable = ["digest", "mentioned", "view_matched"] as const;
type Unsubscribable = (typeof unsubscribable)[number];

const isUnsubscribable = (kind: string): kind is Unsubscribable =>
  (unsubscribable as readonly string[]).includes(kind);

const Sealed = z.object({ o: z.string(), a: z.string(), k: z.enum(unsubscribable) });
const CONTEXT = { purpose: "email-unsubscribe" };

/** The `List-Unsubscribe` headers of a Member's notice of `kind`, or none for any other kind. */
export async function unsubscribeHeaders(
  deps: Pick<ServiceDeps, "ports" | "publicUrl">,
  to: { organizationId: string; actorId: string; kind: string },
): Promise<Record<string, string>> {
  if (!isUnsubscribable(to.kind)) return {};
  const sealed = await deps.ports.kms.encrypt({
    plaintext: new TextEncoder().encode(
      JSON.stringify({ o: to.organizationId, a: to.actorId, k: to.kind }),
    ),
    context: CONTEXT,
  });
  const url = `${new URL(deps.publicUrl).origin}/email/unsubscribe/${Buffer.from(sealed).toString("base64url")}`;
  return {
    "List-Unsubscribe": `<${url}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/**
 * A token's shape: base64url of a sealed name of three ids and a kind, so anything else is refused
 * before the key service is asked (review N4).
 */
const TOKEN = /^[A-Za-z0-9_-]{80,1024}$/;

/** What a token names, or undefined when it is not one this deployment sealed. */
async function opened(deps: Pick<ServiceDeps, "ports">, token: string) {
  if (!TOKEN.test(token)) return undefined;
  try {
    const bytes = await deps.ports.kms.decrypt({
      ciphertext: new Uint8Array(Buffer.from(token, "base64url")),
      context: CONTEXT,
    });
    const parsed = Sealed.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a token is one this deployment sealed, for the page a `GET` answers. */
export const unsubscribeValid = async (deps: Pick<ServiceDeps, "ports">, token: string) =>
  (await opened(deps, token)) !== undefined;

/**
 * Turns off what the token names for its Member, their own soft write as the settings page makes
 * it: a mention or a View's match that kind, the summary every held kind they now get in it.
 * Answers false for a token this deployment did not seal.
 */
export async function unsubscribe(
  deps: Pick<ServiceDeps, "ports" | "db">,
  token: string,
  now: Date,
): Promise<boolean> {
  const named = await opened(deps, token);
  if (!named) return false;
  await withSession(deps.db as Db, { organizationId: named.o, actorId: named.a }, async (tx) => {
    const kinds: readonly HeldNoticeKind[] =
      named.k === "digest" ? await dailyKinds(tx, named.a) : [named.k];
    for (const kind of kinds) {
      await tx.execute(
        sql`INSERT INTO notification_preferences (id, organization_id, actor_id, kind, mode, created_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${named.o}, ${named.a}, ${kind}, 'off', ${now}, ${named.a})
            ON CONFLICT (organization_id, actor_id, kind) DO UPDATE SET mode = EXCLUDED.mode`,
      );
    }
  });
  return true;
}

/** The held kinds a Member gets in the daily summary: those chosen so, and the defaults not chosen otherwise. */
async function dailyKinds(tx: Tx, actorId: string): Promise<HeldNoticeKind[]> {
  const chosen = await rows<{ kind: HeldNoticeKind; mode: string }>(
    tx,
    sql`SELECT kind, mode FROM notification_preferences WHERE actor_id = ${actorId}`,
  );
  const mode = new Map(chosen.map((c) => [c.kind, c.mode]));
  return heldNoticeKinds.filter((k) => (mode.get(k) ?? DEFAULT_MODES[k]) === "daily");
}
