import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/webhooks";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { invalid, notFound, notPermitted } from "../errors.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
import { sealCallbackUrl, shownUrl } from "./callback-url.ts";
import { createDelivery } from "./deliveries.ts";
import { addressRefusal } from "./destination.ts";
import { callbackBody } from "./dispatch.ts";
import { requireApprovedHost } from "./hosts.ts";
import { endWaits, forgetIfDone } from "./waits.ts";

/**
 * A system waiting on a Case (ADR 0014, section 3; the Attio lesson, whose waiting step's URL was an
 * unauthenticated capability that never expired and outlived the app): an App names a callback on
 * `start-case`; OfRecord posts the Case's interim states and, once, its end there, each signed with
 * the Installation's signing secret, and then forgets the URL. The callback belongs to that one
 * Case and that one Installation, and ends at the Case's end, at its expiry, when cancelled, when its
 * receiver answers 410, or when the App is uninstalled. Nothing OfRecord issues for it works as a
 * bare URL: to act on the Case the App calls with its own token.
 */
const MAX_DAYS = 365;

/**
 * Where and until when, checked: an App only (403 for anyone else, static review B16), an address
 * the deployment and the App's approved hosts let it send to, an expiry ahead and within a year.
 */
export async function checkCallback(
  ctx: OperationContext,
  callback: { url: string; expires_at?: string | undefined },
): Promise<Date> {
  if (!ctx.app) throw notPermitted("Only an app can wait on a case.");
  const refused = addressRefusal(callback.url, ctx.defaults.webhook_destinations);
  if (refused) throw invalid(refused, [{ path: ["callback", "url"], message: refused }]);
  await requireApprovedHost(ctx.tx, ctx.app.installationId, callback.url, ["callback", "url"]);
  const latest = new Date(ctx.now.getTime() + MAX_DAYS * 86_400_000);
  if (callback.expires_at === undefined) return latest;
  const at = new Date(callback.expires_at);
  if (at.getTime() <= ctx.now.getTime() || at.getTime() > latest.getTime())
    throw invalid("Choose an expiry within the next year.", [
      { path: ["callback", "expires_at"], message: "Choose an expiry within the next year." },
    ]);
  return at;
}

/** Records a new Case's callback; answers its id. It hears only what happens after the Case started. */
export async function createCallback(
  ctx: OperationContext,
  input: { caseId: string; projectId: string; url: string; expiresAt: Date },
): Promise<{ id: string; expires_at: string }> {
  const id = uuidv7();
  const installationId = ctx.app?.installationId as string;
  const sealed = await sealCallbackUrl(ctx.ports.kms, id, input.url);
  // Its cursor starts after the start's own events, which commit with this transaction.
  await ctx.tx.execute(
    sql`INSERT INTO case_callbacks (id, organization_id, project_id, case_id, installation_id, url, url_sealed, expires_at, cursor,
          created_at, updated_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${input.projectId}, ${input.caseId}, ${installationId}, ${shownUrl(input.url)},
          ${sealed}, ${input.expiresAt}, 0, ${ctx.now}, ${ctx.now}, ${ctx.actor.id})`,
  );
  return { id, expires_at: input.expiresAt.toISOString() };
}

interface CallbackDbRow {
  id: string;
  case_id: string;
  project_id: string;
  installation_id: string;
  url: string;
  expires_at: Date;
  ended_at: Date | null;
  end_reason: "case_ended" | "cancelled" | "expired" | "receiver_ended" | "uninstalled" | null;
  actor_id: string;
  api_version: string;
}

const asRow = (r: CallbackDbRow) => ({
  id: r.id,
  case_id: r.case_id,
  installation_id: r.installation_id,
  url: r.url,
  expires_at: r.expires_at.toISOString(),
  ended_at: r.ended_at?.toISOString() ?? null,
  end_reason: r.end_reason,
});

const read = (ctx: OperationContext, id: string) =>
  one<CallbackDbRow>(
    ctx.tx,
    sql`SELECT c.id, c.case_id, c.project_id, c.installation_id, c.url, c.expires_at, c.ended_at, c.end_reason,
               i.actor_id, i.api_version
          FROM case_callbacks c JOIN installations i ON i.id = c.installation_id WHERE c.id = ${id}`,
  );

const cancelCaseCallback = implement(contracts.cancelCaseCallback, {
  scope: "handler",
  async handler(ctx, input) {
    const found = await read(ctx, input.case_callback_id);
    // The App that named it, or someone who manages the Case's Project.
    const ownApp = found?.actor_id === ctx.actor.id;
    if (
      !found ||
      !(
        ctx.permissions.owns(found.actor_id) ||
        ctx.permissions.holds("project.manage", found.project_id)
      )
    )
      throw notFound("That callback was not found.");
    if (found.ended_at) return asRow(found);
    // A wait that ended meanwhile, as at the Case's end, is answered as it stands, with no message.
    const ended = await endWaits(ctx.tx, sql`id = ${found.id}`, "cancelled", ctx.now);
    if (ended.length === 0) return asRow((await read(ctx, found.id)) as CallbackDbRow);
    // A person's cancel tells the waiting system once; the App cancelling its own wait knows, and
    // its address is forgotten at once.
    if (!ownApp)
      await createDelivery(
        ctx.tx,
        scopeOf(ctx),
        { caseCallbackId: found.id },
        {
          eventId: null,
          body: callbackBody(found, {
            id: uuidv7(),
            type: "case_callback.cancelled",
            at: ctx.now.toISOString(),
            eventType: null,
            reason: "cancelled",
          }),
        },
      );
    // The message just queued keeps the address until it settles.
    await forgetIfDone(ctx.tx, found.id);
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "case_callback.cancelled",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "case",
      subjectId: found.case_id,
      detail: { case_callback_id: found.id, installation_id: found.installation_id },
    });
    return asRow((await read(ctx, found.id)) as CallbackDbRow);
  },
});

export const callbackOperations = [cancelCaseCallback];
