import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/unsent";
import { isRowId } from "@ofrecord/schemas/uuid";
import { sql } from "drizzle-orm";
import { keepIntakeUploads } from "../documents/files.ts";
import { notFound } from "../errors.ts";
import { EVENTS_CHANNEL, type EventNotification } from "../events.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";

/**
 * Unsent words (wave 4; docs/api-surface.md, Collaboration; DECISIONS.md, unsent words on the
 * server): a person's own comment, reply, reason, or asks not yet sent, a Process's intake form
 * not yet started (wave 7), or an editor's unsaved draft of a Process's, Form's, or Policy's next
 * version (wave 7, AU-11), one row per place, kept for
 * them alone by row-level security, read on a case or Record they can read, never written to the
 * record or the event stream, and purged by the worker 30 days after it last changed.
 */

type Subject = {
  case_id?: string | undefined;
  record_id?: string | undefined;
  process_id?: string | undefined;
  form_id?: string | undefined;
  policy_id?: string | undefined;
  object_id?: string | undefined;
};

interface UnsentRow {
  case_id: string | null;
  record_id: string | null;
  process_id: string | null;
  form_id: string | null;
  policy_id: string | null;
  object_id: string | null;
  place: string;
  body: string;
  updated_at: Date | null;
}

const shaped = (r: UnsentRow) => ({
  ...r,
  updated_at: r.updated_at ? r.updated_at.toISOString() : null,
});

/** Each subject's table, its column on an unsent row, and how it is said when not found. */
const subjects = {
  case_id: { table: sql`cases`, column: sql`case_id`, missing: "That case was not found." },
  record_id: { table: sql`records`, column: sql`record_id`, missing: "That record was not found." },
  process_id: {
    table: sql`processes`,
    column: sql`process_id`,
    missing: "That process was not found.",
  },
  form_id: { table: sql`forms`, column: sql`form_id`, missing: "That form was not found." },
  policy_id: {
    table: sql`policies`,
    column: sql`policy_id`,
    missing: "That policy was not found.",
  },
  object_id: { table: sql`objects`, column: sql`object_id`, missing: "That object was not found." },
} as const;
type SubjectKey = keyof typeof subjects;

/** The one subject the input names, and its id. */
function named(input: Subject): { key: SubjectKey; id: string } {
  const key = (Object.keys(subjects) as SubjectKey[]).find((k) => input[k] !== undefined);
  if (!key) throw new Error("A checked input names one subject.");
  return { key, id: input[key] as string };
}

/**
 * The case, Record, Process, Form, or Policy named, with its Project, read as the caller: one they
 * cannot read is not found.
 */
async function subjectOf(ctx: OperationContext, input: Subject) {
  const { key, id } = named(input);
  const found = await one<{ id: string; project_id: string | null }>(
    ctx.tx,
    sql`SELECT id, project_id FROM ${subjects[key].table} WHERE id = ${id}`,
  );
  if (!found) throw notFound(subjects[key].missing);
  return found;
}

const where = (input: Subject) => {
  const { key, id } = named(input);
  return sql`${subjects[key].column} = ${id}`;
};

const COLUMNS = sql`case_id, record_id, process_id, form_id, policy_id, object_id, place, body, updated_at`;

const listUnsentTexts = implement(contracts.listUnsentTexts, {
  scope: "handler",
  async handler(ctx, input) {
    await subjectOf(ctx, input);
    const found = await rows<UnsentRow>(
      ctx.tx,
      sql`SELECT ${COLUMNS} FROM unsent_texts
           WHERE actor_id = ${ctx.actor.id} AND ${where(input)} AND body <> '' ORDER BY place`,
    );
    return { items: found.map(shaped) };
  },
});

/** What a place reads as with nothing kept there. */
const emptyAt = (input: Subject & { place: string }): UnsentRow => ({
  case_id: input.case_id ?? null,
  record_id: input.record_id ?? null,
  process_id: input.process_id ?? null,
  form_id: input.form_id ?? null,
  policy_id: input.policy_id ?? null,
  object_id: input.object_id ?? null,
  place: input.place,
  body: "",
  updated_at: null,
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
  scope: "own",
  async handler(ctx, input) {
    const subject = await subjectOf(ctx, input);
    const me = ctx.actor.id;
    const empty = emptyAt(input);
    const body = input.body.trim() === "" ? "" : input.body;
    const at = input.client_at ?? null;
    const before = await draftBefore(ctx, input);
    const kept = await one<UnsentRow>(
      ctx.tx,
      sql`INSERT INTO unsent_texts (id, organization_id, actor_id, project_id, case_id, record_id, process_id, form_id, policy_id, object_id, place, body, client_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${me}, ${subject.project_id}, ${input.case_id ?? null}, ${input.record_id ?? null}, ${input.process_id ?? null}, ${input.form_id ?? null}, ${input.policy_id ?? null}, ${input.object_id ?? null}, ${input.place}, ${body}, COALESCE(${at}::timestamptz, now()), ${me})
          ON CONFLICT ON CONSTRAINT unsent_texts_place_unique DO UPDATE SET body = EXCLUDED.body, client_at = EXCLUDED.client_at
            WHERE unsent_texts.client_at <= EXCLUDED.client_at
          RETURNING ${COLUMNS}`,
    );
    if (kept) {
      // The writer's other devices read the place again; the notice carries no words.
      const notice: EventNotification = {
        organization_id: ctx.session.organizationId,
        unsent: {
          actor_id: me,
          case_id: kept.case_id,
          record_id: kept.record_id,
          process_id: kept.process_id,
          form_id: kept.form_id,
          policy_id: kept.policy_id,
          object_id: kept.object_id,
          place: kept.place,
        },
      };
      await ctx.tx.execute(sql`SELECT pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify(notice)})`);
      if (input.place === VERSION && draftNews(before, kept.body, ctx.now))
        await tellDefiners(ctx, input, subject.project_id);
      // A new case's form keeps its files 24 hours from its last save (wave 7).
      if (input.place === "intake") await keepIntakeUploads(ctx, keptFileIds(kept.body));
      return keptOrEmpty(kept, empty);
    }
    // Older than the change kept: that one stands.
    const newer = await one<UnsentRow>(
      ctx.tx,
      sql`SELECT ${COLUMNS} FROM unsent_texts
           WHERE actor_id = ${me} AND ${where(input)} AND place = ${input.place}`,
    );
    return keptOrEmpty(newer, empty);
  },
});

/**
 * Who else keeps an unsaved draft of a definition's next version, and when each last changed it,
 * to a reader who may save its versions where it lives (AU-11): read through a function the
 * records role owns, since row security keeps every unsent row its writer's, and it answers no
 * words.
 */
const listVersionDrafts = implement(contracts.listVersionDrafts, {
  scope: "handler",
  async handler(ctx, input) {
    const subject = await subjectOf(ctx, input);
    ctx.permissions.requireOn(subject.project_id, "definitions");
    const found = await rows<{ actor_id: string; updated_at: Date }>(
      ctx.tx,
      sql`SELECT actor_id, updated_at FROM version_draft_authors(${input.process_id ?? null}::uuid, ${input.form_id ?? null}::uuid, ${input.policy_id ?? null}::uuid)`,
    );
    return {
      items: found.map((r) => ({ actor_id: r.actor_id, updated_at: r.updated_at.toISOString() })),
    };
  },
});

/**
 * The uploads a new case's kept form names (wave 7): its body is the form's own JSON, `files` each
 * with its `file_id`; anything else names none.
 */
function keptFileIds(body: string): string[] {
  try {
    const kept: unknown = JSON.parse(body);
    const files = (kept as { files?: unknown } | null)?.files;
    if (!Array.isArray(files)) return [];
    return files.flatMap((f: unknown) => {
      const id = (f as { file_id?: unknown } | null)?.file_id;
      return typeof id === "string" && isRowId(id) ? [id] : [];
    });
  } catch {
    return [];
  }
}

export const unsentOperations = [listUnsentTexts, saveUnsentText, listVersionDrafts];

/** The place an editor's draft of a definition's next version is kept at. */
const VERSION = "version";

/**
 * The caller's draft of a version as it stood before a save, which says whether a definer is told
 * of it: a draft started or ended, or kept on a minute later. None for any other place.
 */
const draftBefore = (ctx: OperationContext, input: Subject & { place: string }) =>
  input.place === VERSION
    ? one<{ body: string; updated_at: Date }>(
        ctx.tx,
        sql`SELECT body, updated_at FROM unsent_texts
             WHERE actor_id = ${ctx.actor.id} AND ${where(input)} AND place = ${VERSION}`,
      )
    : Promise.resolve(undefined);

/**
 * Whether a save of a version draft is news to a definer: the draft started or ended, or was
 * kept on more than a minute after it was last told, so typing every second tells no one each time.
 */
function draftNews(
  before: { body: string; updated_at: Date } | undefined,
  body: string,
  now: Date,
): boolean {
  const had = !!before && before.body !== "";
  if (had !== (body !== "")) return true;
  return had && now.getTime() - (before?.updated_at.getTime() ?? 0) > 60_000;
}

/**
 * Tells the streams of those who may save the definition's versions that a draft of it changed:
 * the definition and the writer, never the words (AU-11). Sent on commit, stored nowhere.
 */
async function tellDefiners(
  ctx: OperationContext,
  definition: Subject,
  projectId: string | null,
): Promise<void> {
  const { key, id } = named(definition);
  const kind = key === "process_id" ? "process" : key === "form_id" ? "form" : "policy";
  const notice: EventNotification = {
    organization_id: ctx.session.organizationId,
    version_draft: { actor_id: ctx.actor.id, project_id: projectId, kind, definition_id: id },
  };
  await ctx.tx.execute(sql`SELECT pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify(notice)})`);
}

/**
 * Clears the caller's draft of a definition's next version once they saved that version, in the
 * save's own transaction, as a start clears an intake: emptied, stamped now, so a save typed before
 * it that lands after it is refused.
 */
export async function clearVersionDraft(
  ctx: OperationContext,
  definition: { process_id: string } | { form_id: string } | { policy_id: string },
): Promise<void> {
  // Stamped past the latest change kept, so a save in flight from a device whose clock runs ahead
  // cannot land after it and bring the draft back.
  const cleared = await rows<{ project_id: string | null }>(
    ctx.tx,
    sql`UPDATE unsent_texts SET body = '', client_at = greatest(now(), client_at + interval '1 millisecond')
         WHERE actor_id = ${ctx.actor.id} AND ${where(definition)} AND place = 'version' AND body <> ''
         RETURNING project_id`,
  );
  if (cleared[0]) await tellDefiners(ctx, definition, cleared[0].project_id);
}

/**
 * Clears the caller's intake form on a Process once it started a case from it, in the start's own
 * transaction, as a sent comment clears its words: the row stays with an empty body, stamped now,
 * so a save typed before the start that lands after it is refused.
 */
export async function clearIntake(ctx: OperationContext, processId: string): Promise<void> {
  await ctx.tx.execute(
    sql`UPDATE unsent_texts SET body = '', client_at = now()
         WHERE actor_id = ${ctx.actor.id} AND process_id = ${processId} AND place = 'intake' AND body <> ''`,
  );
}

/**
 * Clears the caller's New record on an Object once they made a record of it, in the create's own
 * transaction (wave 7, OR-9), as `clearIntake` does for a started case.
 */
export async function clearNewRecord(ctx: OperationContext, objectId: string): Promise<void> {
  await ctx.tx.execute(
    sql`UPDATE unsent_texts SET body = '', client_at = now()
         WHERE actor_id = ${ctx.actor.id} AND object_id = ${objectId} AND place = 'new' AND body <> ''`,
  );
}
