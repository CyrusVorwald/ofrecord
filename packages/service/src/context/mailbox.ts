import { casesAddressed, jobFailure } from "@ofrecord/engine";
import type { ContextCandidate } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { defineJobKind } from "../jobs/define.ts";
import { holdersOf } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { microsoftTenantOf } from "./access.ts";
import { fetchAttachments, keepAttachments } from "./attachments.ts";
import { contextItemId, recordContext } from "./store.ts";

/**
 * The Case mailbox (ADR 0014, section 7; docs/deployment-profiles.md, Outlook mail and Teams
 * messages): a shared mailbox in the Organization's Microsoft tenant. Mail forwarded or copied to
 * `<local>+<project>-<number>-<token>@<domain>` lands on that Case, the token the Case's own so
 * the address cannot be guessed (static review SB-4), linked by the rule "Sent to the case
 * mailbox", shown whole to the Case's readers (the sender chose to share it with the Case), its
 * attachments kept as Documents. The System asks Graph every five minutes for what arrived since it
 * last asked, outbound only, so a boundary reads it too; nothing is pushed to OfRecord. Mail that
 * names no Case, or a Case that is not there, is left in the mailbox.
 */
const CASE_MAILBOX_JOB = "read-case-mailbox";
const CASE_MAILBOX_INTERVAL_MS = 5 * 60 * 1000;
/** How far back the first read looks. */
const FIRST_READ_DAYS = 7;
export const CASE_MAILBOX_RULE = "Sent to the case mailbox";

/** The connector that reads a shared mailbox, whatever it is keyed by. */
export const mailboxReader = (ports: OperationContext["ports"]) =>
  Object.values(ports.contextSources ?? {}).find((p) => p.source === "outlook" && p.inbox);

/** The Organization's Case mailbox, or null. */
export async function caseMailboxOf(tx: Tx): Promise<string | null> {
  const [row] = await rows<{ case_mailbox: string | null }>(
    tx,
    sql`SELECT case_mailbox FROM organization_settings`,
  );
  return row?.case_mailbox ?? null;
}

const slotOf = (now: Date) =>
  new Date((Math.floor(now.getTime() / CASE_MAILBOX_INTERVAL_MS) + 1) * CASE_MAILBOX_INTERVAL_MS);

/** Enqueues the next read, at the next five-minute slot; one per slot however often it is asked. */
export async function scheduleCaseMailbox(
  tx: Tx,
  scope: Scope,
  cursor?: { mailbox: string; at: string },
): Promise<void> {
  await readCaseMailbox.enqueue(tx, scope, cursor ? { cursor } : {}, { runAt: slotOf(scope.now) });
}

/** Each Case an item's addresses name, as the System reads them: by its Project's slug and number. */
async function casesOf(ctx: OperationContext, mailbox: string, item: ContextCandidate) {
  const named = casesAddressed(mailbox, item.addressedTo ?? []);
  if (!named.length) return [];
  const found = await rows<{ id: string; project_id: string; slug: string; number: number }>(
    ctx.tx,
    sql`SELECT c.id, c.project_id, p.slug, c.number FROM cases c JOIN projects p ON p.id = c.project_id
         WHERE p.archived_at IS NULL AND (p.slug, c.number, c.mailbox_token) IN (${sql.join(
           named.map((n) => sql`(${n.projectSlug}, ${n.number}, ${n.token})`),
           sql`, `,
         )})`,
  );
  return found;
}

const domainOf = (address: string | null | undefined) =>
  address?.split("@")[1]?.trim().toLowerCase() ?? null;

/**
 * The item as it lands on `caseIds`: merged into the thread its References name only when that
 * thread is already on every one of those Cases and its first sender wrote from the same domain
 * (static review SB-5). Anyone may write any References header, so another mail naming a thread
 * would otherwise join it, and tie its whole text to a Case of the sender's choosing. Refused a
 * merge, it is its own item, keyed by its own Message-ID.
 */
async function ownThread(
  ctx: OperationContext,
  projectId: string,
  caseIds: readonly string[],
  source: string,
  item: ContextCandidate,
): Promise<ContextCandidate> {
  const id = contextItemId(ctx.session.organizationId, projectId, source, item.externalId);
  const [held] = await rows<{ author_address: string | null; cases: string[] }>(
    ctx.tx,
    sql`SELECT ci.author_address,
               ARRAY(SELECT cl.case_id::text FROM context_links cl
                      WHERE cl.context_item_id = ci.id AND cl.unlinked_at IS NULL) AS cases
          FROM context_items ci WHERE ci.id = ${id}`,
  );
  if (!held) return item;
  const sameCases = caseIds.every((c) => held.cases.includes(c));
  const sameDomain = domainOf(held.author_address) === domainOf(item.author.address);
  if (sameCases && sameDomain) return item;
  const own = item.parts?.at(-1)?.id ?? `${item.externalId}#${domainOf(item.author.address)}`;
  return { ...item, externalId: own.slice(0, 500) };
}

/** The Cases of each Project an item lands on. */
function byProject(found: { id: string; project_id: string }[]) {
  const projects = new Map<string, string[]>();
  for (const c of found) projects.set(c.project_id, [...(projects.get(c.project_id) ?? []), c.id]);
  return projects;
}

/**
 * Reads the mailbox outside any transaction (the port asks Graph), then writes each item that names
 * a Case in a transaction of its own through the one writer, so one bad item fails alone. The cursor
 * it reached is kept in the next job's payload; a cursor of another mailbox starts again.
 */
export const readCaseMailbox = defineJobKind({
  name: CASE_MAILBOX_JOB,
  payload: z.object({
    cursor: z.object({ mailbox: z.string(), at: z.string() }).optional(),
  }),
  key: (_p, scope) => `${CASE_MAILBOX_JOB}:${slotOf(scope.now).toISOString()}`,
  maxAttempts: 3,
  leaseSeconds: 300,
  async perform(job, worker) {
    const setup = await worker.transaction(async (ctx) => {
      const mailbox = await caseMailboxOf(ctx.tx);
      const port = mailboxReader(ctx.ports);
      const tenantId =
        mailbox && port?.inbox
          ? await microsoftTenantOf(ctx.tx, ctx, ctx.session.organizationId, port)
          : null;
      return { mailbox, port, tenantId, now: ctx.now };
    });
    const { mailbox, port, tenantId } = setup;
    // No mailbox, or none this deployment can read: the chain stops until one is set.
    if (!mailbox || !port?.inbox || !tenantId) return;
    const access = { tenantId, mailbox };
    const cursor = job.payload.cursor?.mailbox === mailbox ? job.payload.cursor.at : null;
    const since = new Date(setup.now.getTime() - FIRST_READ_DAYS * 86_400_000);
    const read = await port.inbox({ access, cursor, since });
    for (const item of read.items) {
      const found = await worker.transaction((ctx) => casesOf(ctx, mailbox, item));
      for (const [projectId, caseIds] of byProject(found)) {
        const files = await fetchAttachments(
          worker.deps,
          (fn) => worker.transaction(fn),
          { port, access, projectId },
          item,
        );
        await worker.transaction(async (ctx) => {
          await recordContext(
            ctx,
            {
              projectId,
              caseIds,
              source: port.source,
              kinds: port.kinds,
              connector: port.source,
              account: mailbox,
              link: { by: "rule", rule: CASE_MAILBOX_RULE },
              visibility: "case",
            },
            [await ownThread(ctx, projectId, caseIds, port.source, item)],
          );
          await keepAttachments(ctx, projectId, port.source, files);
        });
      }
    }
    await worker.transaction(async (ctx) => {
      await scheduleCaseMailbox(ctx.tx, scopeOf(ctx), { mailbox, at: read.cursor });
    });
  },
  /** A run that ran out of attempts still schedules the next, from where the last one reached. */
  async onFailed(ctx, job) {
    await scheduleCaseMailbox(ctx.tx, scopeOf(ctx), job.payload.cursor);
  },
  async failure(ctx) {
    return {
      title: jobFailure.name("Case mailbox"),
      what: "read the case mailbox",
      ownerActorIds: await holdersOf(ctx.tx, "org.manage"),
      projectId: null,
    };
  },
});
