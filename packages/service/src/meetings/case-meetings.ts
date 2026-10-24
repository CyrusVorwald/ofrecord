import { createHash } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { teamsJoinLink } from "@ofrecord/engine";
import { isPortError, type PlatformMeeting } from "@ofrecord/ports";
import * as contracts from "@ofrecord/schemas/contracts/meetings";
import { type SQL, sql } from "drizzle-orm";
import { briefAfterTranscript } from "../assistant/brief-job.ts";
import { audit } from "../audit/log.ts";
import { caseIn } from "../cases/rows.ts";
import { invalid, refused, ServiceError } from "../errors.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import {
  attendeeOf,
  changed,
  type MeetingRow,
  meetingOf,
  ownAttendance,
  shown,
} from "./operations.ts";
import { appendSegments } from "./segments.ts";
import { meetingDefaults, meetingSettingsOf, settingsInForce } from "./settings.ts";
import { followTeamsMeeting } from "./teams.ts";
import { transcriptSegments } from "./transcript-file.ts";

/**
 * A case's meetings (wave 6, slice C; ADR 0018, sections 1 and 2; docs/api-surface.md, Workspace
 * and meetings): the list, a Teams meeting linked by its join link, a transcript uploaded from a
 * file, Your notes, and a platform's own summary. Every write is soft and takes no Case lock. A
 * transcript of any source is written through `appendSegments` alone.
 */
type Ctx = OperationContext;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

interface Listed {
  id: string;
  title: string;
  starts_at: Date;
  ends_at: Date | null;
  source: MeetingRow["source"];
  platform_state: MeetingRow["platform_state"];
  capture_state: MeetingRow["capture_state"];
  attendees: number;
  has_transcript: boolean;
  created_by_actor_id: string;
}

/** Meetings as a list shows them, those `where` keeps of what the caller reads, in `order`. */
async function meetingRows(ctx: Ctx, where: SQL, order: SQL) {
  const items = await rows<Listed>(
    ctx.tx,
    sql`SELECT m.id, m.title, m.starts_at, m.ends_at, m.source, m.platform_state, m.capture_state,
               m.created_by_actor_id,
               (SELECT count(*)::int FROM meeting_attendees a WHERE a.meeting_id = m.id) AS attendees,
               EXISTS (SELECT 1 FROM transcript_segments s WHERE s.meeting_id = m.id) AS has_transcript
          FROM meetings m
         WHERE ${where} AND m.archived_at IS NULL
         ORDER BY ${order}`,
  );
  return {
    items: items.map((m) => ({
      ...m,
      starts_at: m.starts_at.toISOString(),
      ends_at: m.ends_at ? m.ends_at.toISOString() : null,
    })),
  };
}

const listMeetings = implement(contracts.listMeetings, {
  scope: "project",
  async handler(ctx, input) {
    await caseIn(ctx.tx, input);
    return meetingRows(
      ctx,
      sql`EXISTS (SELECT 1 FROM meeting_cases mc WHERE mc.meeting_id = m.id AND mc.case_id = ${input.case_id})`,
      sql`(m.starts_at >= ${ctx.now}) DESC,
          CASE WHEN m.starts_at >= ${ctx.now} THEN m.starts_at END ASC,
          m.starts_at DESC, m.id`,
    );
  },
});

/** Every word of `q` in the title, any case; none matches all. */
const titleHolds = (q: string | undefined) => {
  const words = (q ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 10);
  return words.length === 0
    ? sql`true`
    : sql.join(
        words.map((w) => sql`strpos(lower(m.title), ${w.toLowerCase()}) > 0`),
        sql` AND `,
      );
};

const listProjectMeetings = implement(contracts.listProjectMeetings, {
  scope: "project",
  async handler(ctx, input) {
    const found = await meetingRows(
      ctx,
      sql`m.project_id = ${input.project_id} AND ${titleHolds(input.q)}`,
      sql`m.starts_at DESC, m.id LIMIT 200`,
    );
    return found;
  },
});

// ---------------------------------------------------------------------------------------------
// link-meeting

/** The Microsoft tenant whose meetings this Organization may link, or null. */
async function teamsTenantOf(ctx: Ctx): Promise<string | null> {
  const set = await meetingSettingsOf(ctx.tx, ctx.session.organizationId);
  return settingsInForce(set, meetingDefaults(ctx.defaults, ctx.ports), undefined).teams_tenant_id;
}

/** A platform's refusal as the product says it. */
function platformRefusal(error: unknown): never {
  if (isPortError(error, "not_found"))
    throw refused({
      code: "teams-meeting-not-found",
      message: "Teams found no meeting at that link. Copy it again from the invitation.",
    });
  if (isPortError(error, "not_consented"))
    throw refused({
      code: "teams-not-consented",
      message:
        "Your organization's Microsoft tenant has not allowed OfRecord to read this meeting. An administrator grants it once.",
    });
  if (isPortError(error, "blocked_by_policy"))
    throw refused({
      code: "teams-blocked-by-policy",
      message: "Your organization's Teams policy blocks transcripts.",
    });
  throw new ServiceError("unavailable", "Microsoft Teams could not be reached. Try again shortly.");
}

/** Each invited person: a Member or External Participant by address, else someone outside. */
async function linkAttendees(ctx: Ctx, meeting: PlatformMeeting) {
  const seen = new Set<string>([ctx.actor.id]);
  const out: {
    actorId: string | null;
    name: string;
    email: string | null;
    kind: string;
    platformId: string;
  }[] = [];
  for (const p of meeting.participants) {
    const given = p.email ? { name: p.name ?? p.email, email: p.email } : null;
    if (!given) continue;
    const a = await attendeeOf(ctx, given);
    const key = a.actorId ?? `${a.email}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...a, platformId: p.platformId });
  }
  return out;
}

const linkMeeting = implement(contracts.linkMeeting, {
  scope: "project",
  async handler(ctx, input) {
    const port = ctx.ports.meetingPlatforms?.teams;
    if (!port)
      throw refused({
        code: "platform-unavailable",
        message: "This deployment does not read Microsoft Teams.",
      });
    const link = teamsJoinLink(input.join_url);
    if ("problem" in link)
      throw invalid(link.problem, [{ path: ["join_url"], message: link.problem }]);
    const tenant = await teamsTenantOf(ctx);
    if (link.tenantId !== tenant)
      throw refused({
        code: "teams-other-tenant",
        message: tenant
          ? "This meeting belongs to another Microsoft tenant than your organization's."
          : "Your organization has not named its Microsoft tenant yet. An administrator sets it in Settings, Meetings.",
      });
    await caseIn(ctx.tx, input);
    const hash = sha256(link.joinUrl);
    const [already] = await rows<{ id: string }>(
      ctx.tx,
      sql`SELECT m.id FROM meetings m JOIN meeting_cases mc ON mc.meeting_id = m.id
           WHERE mc.case_id = ${input.case_id} AND m.platform_meeting->>'join_url_sha256' = ${hash}
             AND m.archived_at IS NULL`,
    );
    if (already) return shown(ctx, await meetingOf(ctx, input.project_id, already.id));
    const meeting = await port
      .resolve({ tenantId: link.tenantId, organizerId: link.organizerId, joinUrl: link.pasted })
      .catch(platformRefusal);
    const id = await insertLinked(ctx, input, meeting, hash, port.describe().cloud);
    const row = await meetingOf(ctx, input.project_id, id);
    changed(ctx, row, { linked: true });
    await followTeamsMeeting(ctx, row);
    return shown(ctx, row);
  },
});

/** The linked Meeting, its Case, and who was invited, the caller first; its id. */
async function insertLinked(
  ctx: Ctx,
  input: { project_id: string; case_id: string },
  meeting: PlatformMeeting,
  hash: string,
  cloud: string,
): Promise<string> {
  const id = uuidv7();
  const base = sql`${ctx.session.organizationId}, ${input.project_id}`;
  const startsAt = meeting.startsAt ? new Date(meeting.startsAt) : ctx.now;
  const endsAt = meeting.endsAt ? new Date(meeting.endsAt) : null;
  const platform = {
    tenant_id: meeting.tenantId,
    organizer_id: meeting.organizerId,
    online_meeting_id: meeting.meetingId,
    join_url_sha256: hash,
    cloud,
    participants: meeting.participants.map((p) => ({ platform_id: p.platformId, name: p.name })),
  };
  await ctx.tx.execute(
    sql`INSERT INTO meetings (id, organization_id, project_id, title, starts_at, ends_at, source,
          platform_meeting, platform_state, created_at, created_by_actor_id)
        VALUES (${id}, ${base}, ${(meeting.title ?? "Teams meeting").slice(0, 200)}, ${startsAt},
          ${endsAt && endsAt >= startsAt ? endsAt : null}, 'teams', ${jsonb(platform)}, 'waiting',
          ${ctx.now}, ${ctx.actor.id})`,
  );
  await ctx.tx.execute(
    sql`INSERT INTO meeting_cases (id, organization_id, project_id, meeting_id, case_id, created_by_actor_id)
        VALUES (${uuidv7()}, ${base}, ${id}, ${input.case_id}, ${ctx.actor.id})`,
  );
  const me = await attendeeOf(ctx, { actor_id: ctx.actor.id });
  const mine = meeting.participants.find(
    (p) => p.email && me.email && p.email.toLowerCase() === me.email.toLowerCase(),
  );
  const invited = [
    { ...me, platformId: mine?.platformId ?? null },
    ...(await linkAttendees(ctx, meeting)),
  ];
  for (const a of invited)
    await ctx.tx.execute(
      sql`INSERT INTO meeting_attendees (id, organization_id, project_id, meeting_id, actor_id, name,
            email, platform_identity, kind, created_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${base}, ${id}, ${a.actorId}, ${a.name}, ${a.email}, ${a.platformId},
            ${a.kind}, ${ctx.now}, ${ctx.actor.id})`,
    );
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "meeting.linked",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "meeting",
    subjectId: id,
    detail: { case_id: input.case_id, platform: "teams", cloud, attendees: invited.length },
  });
  return id;
}

// ---------------------------------------------------------------------------------------------
// upload-transcript

const uploadTranscript = implement(contracts.uploadTranscript, {
  scope: "project",
  async handler(ctx, input) {
    const row = await meetingOf(ctx, input.project_id, input.meeting_id, true);
    await ownAttendance(ctx, row.id);
    const [present] = await rows<{ n: number }>(
      ctx.tx,
      sql`SELECT count(*)::int AS n FROM transcript_segments WHERE meeting_id = ${row.id}`,
    );
    const running = row.capture_state !== "scheduled" && row.capture_state !== "ended";
    if ((present?.n ?? 0) > 0 || running || row.source === "teams")
      throw refused({
        code: "transcript-present",
        message: "This meeting has a transcript already, or is being captured.",
      });
    const port = ctx.ports.transcripts?.("upload");
    if (!port) throw new ServiceError("unavailable", "Uploaded transcripts are unavailable here.");
    const finals = await transcriptSegments(port, input.body).catch((error: unknown) => {
      if (isPortError(error, "invalid_input"))
        throw invalid("This file is not a WebVTT transcript.", [
          { path: ["body"], message: "This file is not a WebVTT transcript." },
        ]);
      throw error;
    });
    if (finals.length === 0)
      throw invalid("This transcript has no words in it.", [
        { path: ["body"], message: "This transcript has no words in it." },
      ]);
    await ctx.tx.execute(
      sql`UPDATE meetings SET source = 'upload', capture_state = 'ended', capture_actor_id = ${ctx.actor.id},
            ends_at = coalesce(ends_at, greatest(starts_at, ${ctx.now}))
          WHERE id = ${row.id}`,
    );
    const written = await appendSegments(
      ctx,
      { meetingId: row.id, projectId: row.project_id, adapter: "platform" },
      finals,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "meeting.transcript_uploaded",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "meeting",
      subjectId: row.id,
      detail: { segments: written.length, body_sha256: sha256(input.body) },
    });
    // The uploader's brief of the case, made without asking past the threshold (ADR 0018, section 4).
    await briefAfterTranscript(ctx, row.id, ctx.actor.id);
    changed(ctx, row, { transcript: "upload" });
    return shown(ctx, await meetingOf(ctx, input.project_id, row.id));
  },
});

// ---------------------------------------------------------------------------------------------
// Your notes

interface NotesRow {
  content: Record<string, unknown>;
  client_at: Date;
  updated_at: Date;
}

const notesShown = (n: NotesRow | undefined) => ({
  content: n?.content ?? null,
  client_at: n ? n.client_at.toISOString() : null,
  updated_at: n ? n.updated_at.toISOString() : null,
});

const notesOf = async (ctx: Ctx, meetingId: string) =>
  (
    await rows<NotesRow>(
      ctx.tx,
      sql`SELECT content, client_at, updated_at FROM personal_notes
           WHERE meeting_id = ${meetingId} AND owner_actor_id = ${ctx.actor.id} AND deleted_at IS NULL`,
    )
  )[0];

const getPersonalNotes = implement(contracts.getPersonalNotes, {
  scope: "project",
  async handler(ctx, input) {
    const row = await meetingOf(ctx, input.project_id, input.meeting_id);
    return notesShown(await notesOf(ctx, row.id));
  },
});

/**
 * Saves the caller's notes, theirs alone by row policy: the newest save from the device wins, and
 * an older one that arrives late is ignored, as Granola orders a note's saves. Not audited: the
 * notes are not a record until added (ADR 0018, section 4).
 */
const savePersonalNotes = implement(contracts.savePersonalNotes, {
  scope: "project",
  async handler(ctx, input) {
    const row = await meetingOf(ctx, input.project_id, input.meeting_id);
    const clientAt = new Date(input.client_at);
    await ctx.tx.execute(
      sql`INSERT INTO personal_notes (id, organization_id, project_id, meeting_id, owner_actor_id,
            content, client_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${row.project_id}, ${row.id},
            ${ctx.actor.id}, ${jsonb(input.content)}, ${clientAt}, ${ctx.actor.id})
          ON CONFLICT (meeting_id, owner_actor_id) DO UPDATE
             SET content = excluded.content, client_at = excluded.client_at
           WHERE personal_notes.client_at < excluded.client_at AND personal_notes.deleted_at IS NULL`,
    );
    return notesShown(await notesOf(ctx, row.id));
  },
});

// ---------------------------------------------------------------------------------------------
// A platform's own summary

const products: Record<string, string> = { teams: "Microsoft Teams" };

const listPlatformSummaries = implement(contracts.listPlatformSummaries, {
  scope: "project",
  async handler(ctx, input) {
    const row = await meetingOf(ctx, input.project_id, input.meeting_id);
    const found = await rows<{
      id: string;
      platform: "teams";
      product: string;
      content: { notes: unknown[]; action_items: unknown[] };
      fetched_at: Date;
    }>(
      ctx.tx,
      sql`SELECT id, platform, product, content, fetched_at FROM platform_summaries
           WHERE meeting_id = ${row.id} ORDER BY fetched_at DESC, id`,
    );
    return {
      items: found.map((s) => ({
        id: s.id,
        platform: s.platform,
        product: s.product || (products[s.platform] ?? s.platform),
        label: `Written by ${s.product}. Not reviewed in OfRecord.`,
        notes: s.content.notes as never,
        action_items: s.content.action_items as never,
        fetched_at: s.fetched_at.toISOString(),
      })),
    };
  },
});

export const caseMeetingOperations = [
  listMeetings,
  listProjectMeetings,
  linkMeeting,
  uploadTranscript,
  getPersonalNotes,
  savePersonalNotes,
  listPlatformSummaries,
];
