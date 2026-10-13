import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/unsent";
import { sql } from "drizzle-orm";
import { notFound } from "../errors.ts";
import { EVENTS_CHANNEL, type EventNotification } from "../events.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";

/**
 * Unsent words (wave 4; docs/api-surface.md, Collaboration; DECISIONS.md, unsent words on the
 * server): a person's own comment, reply, reason, or asks not yet sent, one row per place, kept for
 * them alone by row-level security, read on a case or Record they can read, never written to the
 * record or the event stream, and purged by the worker 30 days after it last changed.
 */

type Subject = { case_id?: string | undefined; record_id?: string | undefined };

interface UnsentRow {
  case_id: string | null;
  record_id: string | null;
  place: string;
  body: string;
  updated_at: Date | null;
}

const shaped = (r: UnsentRow) => ({
  ...r,
  updated_at: r.updated_at ? r.updated_at.toISOString() : null,
});

/** The case or Record named, with its Project, read as the caller: one they cannot read is not found. */
async function subjectOf(ctx: OperationContext, input: Subject) {
  const found = await one<{ id: string; project_id: string | null }>(
    ctx.tx,
    input.case_id
      ? sql`SELECT id, project_id FROM cases WHERE id = ${input.case_id}`
      : sql`SELECT id, project_id FROM records WHERE id = ${input.record_id}`,
  );
  if (!found)
    throw notFound(input.case_id ? "That case was not found." : "That record was not found.");
  return found;
}

const where = (input: Subject) =>
  input.case_id ? sql`case_id = ${input.case_id}` : sql`record_id = ${input.record_id}`;

const listUnsentTexts = implement(contracts.listUnsentTexts, {
  scope: "handler",
  async handler(ctx, input) {
    await subjectOf(ctx, input);
    const found = await rows<UnsentRow>(
      ctx.tx,
      sql`SELECT case_id, record_id, place, body, updated_at FROM unsent_texts
           WHERE actor_id = ${ctx.actor.id} AND ${where(input)} AND body <> '' ORDER BY place`,
    );
    return { items: found.map(shaped) };
  },
});

/** A row whose words were sent or cleared reads as nothing kept. */
const keptOrEmpty = (r: UnsentRow | undefined, empty: UnsentRow) =>
  r && r.body !== "" ? shaped(r) : shaped(empty);

/**
 * Keeps the body at its place, or clears it when blank, unless a newer change is kept there: each
 * save carries when its writer's device made it (`client_at`), and one older than the row's changes
 * nothing, as Slack's draft conflict keeps the newer side. A clear keeps the row with an empty body,
 * so a save sent before it that lands after it is still refused. The answer is what is kept now.
 */
const saveUnsentText = implement(contracts.saveUnsentText, {
  scope: "handler",
  async handler(ctx, input) {
    const subject = await subjectOf(ctx, input);
    const me = ctx.actor.id;
    const empty = {
      case_id: input.case_id ?? null,
      record_id: input.record_id ?? null,
      place: input.place,
      body: "",
      updated_at: null,
    };
    const body = input.body.trim() === "" ? "" : input.body;
    const at = input.client_at ?? null;
    const kept = await one<UnsentRow>(
      ctx.tx,
      sql`INSERT INTO unsent_texts (id, organization_id, actor_id, project_id, case_id, record_id, place, body, client_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${me}, ${subject.project_id}, ${input.case_id ?? null}, ${input.record_id ?? null}, ${input.place}, ${body}, COALESCE(${at}::timestamptz, now()), ${me})
          ON CONFLICT ON CONSTRAINT unsent_texts_place_unique DO UPDATE SET body = EXCLUDED.body, client_at = EXCLUDED.client_at
            WHERE unsent_texts.client_at <= EXCLUDED.client_at
          RETURNING case_id, record_id, place, body, updated_at`,
    );
    if (kept) {
      // The writer's other devices read the place again; the notice carries no words.
      const notice: EventNotification = {
        organization_id: ctx.session.organizationId,
        unsent: {
          actor_id: me,
          case_id: kept.case_id,
          record_id: kept.record_id,
          place: kept.place,
        },
      };
      await ctx.tx.execute(sql`SELECT pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify(notice)})`);
      return keptOrEmpty(kept, empty);
    }
    // Older than the change kept: that one stands.
    const newer = await one<UnsentRow>(
      ctx.tx,
      sql`SELECT case_id, record_id, place, body, updated_at FROM unsent_texts
           WHERE actor_id = ${me} AND ${where(input)} AND place = ${input.place}`,
    );
    return keptOrEmpty(newer, empty);
  },
});

export const unsentOperations = [listUnsentTexts, saveUnsentText];
