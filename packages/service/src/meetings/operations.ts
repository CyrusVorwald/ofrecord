import { uuidv7 } from "@ofrecord/db/ids";
import { evaluateGate, type GateMatch as Matched } from "@ofrecord/engine";
import {
  type ConsentEventKind,
  type ProcessMeetingSettings,
  StoredProcessDefinition,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/meetings";
import { sql } from "drizzle-orm";
import { type AuditKind, audit } from "../audit/log.ts";
import { invalid, notFound, refused, ServiceError } from "../errors.ts";
import { createNotices, noticeKey } from "../notifications/index.ts";
import { integerKey, type KeysetSort, pagedRowsBy } from "../pagination.ts";
import { caseIn } from "../projects.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { jsonb, lockTx } from "../sql.ts";
import { redactSegment, storedLinesOf } from "./segments.ts";
import {
  captureUnavailable,
  type MeetingSettingsSet,
  meetingDefaults,
  meetingSettingsOf,
  settingsInForce,
} from "./settings.ts";

/**
 * Meetings, their capture, and its consent (ADR 0018; docs/api-surface.md, Workspace and
 * meetings). Every write is soft: a Meeting decides nothing and takes no Case lock. Each layer of
 * notice and consent is a `meeting_consent_events` row and an audit entry, written together.
 */
export interface MeetingRow {
  id: string;
  project_id: string;
  title: string;
  starts_at: Date;
  ends_at: Date | null;
  source: "ofrecord" | "teams" | "upload";
  platform_state: "waiting" | "fetched" | "blocked_by_policy" | "not_transcribed" | null;
  capture_state: "scheduled" | "starting" | "capturing" | "paused" | "ended";
  capture_actor_id: string | null;
  capture_degraded_at: Date | null;
}

interface AttendeeRow {
  id: string;
  actor_id: string | null;
  name: string;
  email: string | null;
  kind: "member" | "external_participant" | "outside";
  attended: boolean;
}

type Ctx = OperationContext;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

const meetingColumns = sql`id, project_id, title, starts_at, ends_at, source, platform_state, capture_state,
  capture_actor_id, capture_degraded_at`;

/** The Meeting as the caller reads it, every Case it is about readable; locked when `lock`. */
export async function meetingOf(ctx: Ctx, projectId: string, meetingId: string, lock = false) {
  const [row] = await rows<MeetingRow>(
    ctx.tx,
    sql`SELECT ${meetingColumns}
          FROM meetings WHERE id = ${meetingId} AND project_id = ${projectId} AND archived_at IS NULL
          ${lock ? sql`FOR UPDATE` : sql``}`,
  );
  if (!row) throw notFound("That meeting was not found.");
  return row;
}

const attendeesOf = (ctx: Ctx, meetingId: string) =>
  rows<AttendeeRow>(
    ctx.tx,
    sql`SELECT id, actor_id, name, email, kind, attended FROM meeting_attendees
         WHERE meeting_id = ${meetingId} ORDER BY created_at, id`,
  );

/** The Cases a Meeting is about, with each one's Process slug and meeting settings. */
async function casesOf(ctx: Pick<Ctx, "tx">, meetingId: string) {
  const found = await rows<{ case_id: string; slug: string; name: string; definition: unknown }>(
    ctx.tx,
    sql`SELECT mc.case_id, p.slug, p.name, pv.definition FROM meeting_cases mc
          JOIN cases c ON c.id = mc.case_id
          JOIN process_versions pv ON pv.id = c.process_version_id
          JOIN processes p ON p.id = pv.process_id
         WHERE mc.meeting_id = ${meetingId} ORDER BY mc.position, mc.case_id`,
  );
  return found.map((c) => ({
    caseId: c.case_id,
    process: c.slug,
    processName: c.name,
    meetings: StoredProcessDefinition.parse(c.definition).meetings as
      | ProcessMeetingSettings
      | undefined,
  }));
}

type SettingsRead = Pick<Ctx, "tx" | "session" | "defaults" | "ports">;

/** The settings in force under `set` over Cases `cases`, every one's Process counting. */
const inForceOver = (
  ctx: SettingsRead,
  set: MeetingSettingsSet,
  cases: Awaited<ReturnType<typeof casesOf>>,
) =>
  settingsInForce(
    set,
    meetingDefaults(ctx.defaults, ctx.ports),
    cases.map((c) => c.meetings),
  );

/**
 * What is in force for a Meeting, over every Case it is about, the strictest Process winning
 * (service E-5), and those Cases.
 */
async function inForceForMeeting(ctx: SettingsRead, meetingId: string) {
  const cases = await casesOf(ctx, meetingId);
  const set = await meetingSettingsOf(ctx.tx, ctx.session.organizationId);
  return { inForce: inForceOver(ctx, set, cases), cases };
}

/**
 * The Meetings among `meetingIds` whose AI is off (ADR 0018, section 6): the Organization's setting,
 * or that of any Process of a Case the Meeting is about, since a Process only tightens. Their
 * transcripts reach no model: the assistant does not read them, no brief is made from them, and no
 * minutes are drafted of them (wave 6 fix phase, SA-1).
 */
export async function meetingsWithAiOff(
  ctx: SettingsRead,
  meetingIds: readonly string[],
): Promise<Set<string>> {
  const off = new Set<string>();
  const set = await meetingSettingsOf(ctx.tx, ctx.session.organizationId);
  for (const id of new Set(meetingIds))
    if (inForceOver(ctx, set, await casesOf(ctx, id)).ai === "off") off.add(id);
  return off;
}

/** Why a Meeting cannot be captured now, in the product's words; null when it can (`captureUnavailable`). */
export async function captureOffFor(ctx: SettingsRead, meetingId: string): Promise<string | null> {
  const { inForce } = await inForceForMeeting(ctx, meetingId);
  return captureUnavailable(inForce, ctx.ports, ctx.defaults)?.message ?? null;
}

/**
 * Pauses every running capture of the Organization that its settings no longer allow, as the
 * administrator who changed them, each recorded and its relay told (static review SA-6): turning
 * capture off stops a capture already running, not only the next one.
 */
export async function pauseWhereCaptureOff(ctx: Ctx): Promise<number> {
  const running = await rows<MeetingRow>(
    ctx.tx,
    sql`SELECT ${meetingColumns} FROM meetings
         WHERE capture_state IN ('starting', 'capturing') AND archived_at IS NULL FOR UPDATE`,
  );
  let paused = 0;
  for (const row of running) {
    if ((await captureOffFor(ctx, row.id)) === null) continue;
    await pause(ctx, row, "paused");
    paused += 1;
  }
  return paused;
}

/** The words a Meeting with AI off answers a model's use of it with. */
export const MEETING_AI_OFF =
  "AI is off for this meeting, so the assistant does not read its transcript.";

/** The Meeting as `get-meeting` answers it. */
export async function shown(ctx: Ctx, row: MeetingRow) {
  const { inForce, cases } = await inForceForMeeting(ctx, row.id);
  const attendees = await attendeesOf(ctx, row.id);
  const events = await rows<{
    id: string;
    kind: ConsentEventKind;
    attendee_id: string | null;
    actor_id: string;
    rule_ids: { id: string; version: number }[];
    segment_id: string | null;
    detail: Record<string, unknown>;
    occurred_at: Date;
  }>(
    ctx.tx,
    sql`SELECT id, kind, attendee_id, actor_id, rule_ids, segment_id, detail, occurred_at
          FROM meeting_consent_events WHERE meeting_id = ${row.id} ORDER BY occurred_at, id`,
  );
  return {
    id: row.id,
    project_id: row.project_id,
    title: row.title,
    starts_at: row.starts_at.toISOString(),
    ends_at: iso(row.ends_at),
    source: row.source,
    platform_state: row.platform_state,
    capture_state: row.capture_state,
    capture_actor_id: row.capture_actor_id,
    capture_degraded_since: iso(row.capture_degraded_at),
    case_ids: cases.map((c) => c.caseId),
    attendees,
    consent_events: events.map((e) => ({ ...e, occurred_at: e.occurred_at.toISOString() })),
    settings: {
      capture: inForce.capture,
      ai: inForce.ai,
      acknowledgement: inForce.acknowledgement,
      notice_text: inForce.notice_text,
    },
    capture_unavailable: captureUnavailable(inForce, ctx.ports, ctx.defaults)?.message ?? null,
  };
}

/** Records one layer of notice or consent: its row, its audit entry, and the Meeting's event. */
async function consent(
  ctx: Ctx,
  row: MeetingRow,
  kind: ConsentEventKind,
  extra: {
    attendeeId?: string | undefined;
    rules?: Matched[];
    segmentId?: string | undefined;
    detail?: Record<string, unknown>;
  } = {},
) {
  const ruleIds = (extra.rules ?? []).map((m) => m.rule);
  const detail = extra.detail ?? {};
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO meeting_consent_events
          (id, organization_id, project_id, meeting_id, kind, attendee_id, actor_id, rule_ids,
           segment_id, detail, occurred_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${row.project_id}, ${row.id}, ${kind},
          ${extra.attendeeId ?? null}, ${ctx.actor.id}, ${jsonb(ruleIds)}, ${extra.segmentId ?? null},
          ${jsonb(detail)}, ${ctx.now}, ${ctx.actor.id})`,
  );
  await audit(ctx.tx, scopeOf(ctx), {
    kind: `meeting.${kind}` as AuditKind,
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "meeting",
    subjectId: row.id,
    detail: { consent_event_id: id, rule_ids: ruleIds, ...detail },
  });
  changed(ctx, row, { consent: kind });
}

export const changed = (ctx: Ctx, row: MeetingRow, payload: Record<string, unknown>) =>
  ctx.emit([{ type: "meeting.changed", subjectId: row.id, projectId: row.project_id, payload }]);

async function setState(ctx: Ctx, row: MeetingRow, state: MeetingRow["capture_state"]) {
  await ctx.tx.execute(
    sql`UPDATE meetings SET capture_state = ${state},
          ends_at = ${state === "ended" ? sql`coalesce(ends_at, greatest(starts_at, ${ctx.now}))` : sql`ends_at`}
        WHERE id = ${row.id}`,
  );
  row.capture_state = state;
}

/** The caller's own attendee row as a Member, or a refusal. */
export async function ownAttendance(ctx: Ctx, meetingId: string) {
  const [mine] = await rows<AttendeeRow>(
    ctx.tx,
    sql`SELECT id, actor_id, name, email, kind, attended FROM meeting_attendees
         WHERE meeting_id = ${meetingId} AND actor_id = ${ctx.actor.id} AND kind = 'member'`,
  );
  if (!mine)
    throw refused({
      code: "not-attendee",
      message: "Only a member who attends this meeting can do this.",
    });
  return mine;
}

const notRunning = (message: string) => refused({ code: "capture-not-running", message });

// ---------------------------------------------------------------------------------------------
// create-meeting

export type AttendeeInput = { actor_id: string } | { name: string; email?: string | undefined };

/** Who an invited attendee is: a Member or External Participant by id or address, or someone outside. */
export async function attendeeOf(ctx: Ctx, given: AttendeeInput) {
  const [known] = await rows<{ id: string; kind: string; name: string; email: string | null }>(
    ctx.tx,
    "actor_id" in given
      ? sql`SELECT a.id, a.kind, a.display_name AS name, coalesce(m.email, e.email) AS email
              FROM actors a LEFT JOIN members m ON m.actor_id = a.id
              LEFT JOIN external_participants e ON e.actor_id = a.id
             WHERE a.id = ${given.actor_id} AND a.disabled_at IS NULL`
      : sql`SELECT a.id, a.kind, a.display_name AS name, m.email FROM members m
              JOIN actors a ON a.id = m.actor_id
             WHERE lower(m.email) = lower(${given.email ?? ""}) AND m.status = 'active'`,
  );
  if (known && (known.kind === "member" || known.kind === "external_participant"))
    return { actorId: known.id, name: known.name, email: known.email, kind: known.kind };
  if ("actor_id" in given) throw invalid("That person cannot attend a meeting.");
  return { actorId: null, name: given.name, email: given.email ?? null, kind: "outside" as const };
}

const createMeeting = implement(contracts.createMeeting, {
  scope: "project",
  async handler(ctx, input) {
    await caseIn(ctx.tx, input);
    const startsAt = new Date(input.starts_at);
    const endsAt = input.ends_at ? new Date(input.ends_at) : null;
    if (endsAt && endsAt < startsAt) throw invalid("A meeting ends after it starts.");
    const id = uuidv7();
    const base = sql`${ctx.session.organizationId}, ${input.project_id}`;
    await ctx.tx.execute(
      sql`INSERT INTO meetings (id, organization_id, project_id, title, starts_at, ends_at, source, created_at, created_by_actor_id)
          VALUES (${id}, ${base}, ${input.title}, ${startsAt}, ${endsAt}, 'ofrecord', ${ctx.now}, ${ctx.actor.id})`,
    );
    await ctx.tx.execute(
      sql`INSERT INTO meeting_cases (id, organization_id, project_id, meeting_id, case_id, created_by_actor_id)
          VALUES (${uuidv7()}, ${base}, ${id}, ${input.case_id}, ${ctx.actor.id})`,
    );
    const invited = [{ actor_id: ctx.actor.id }, ...(input.attendees ?? [])];
    const seen = new Set<string>();
    for (const given of invited) {
      const a = await attendeeOf(ctx, given);
      const key = a.actorId ?? `${a.email ?? ""}:${a.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      await ctx.tx.execute(
        sql`INSERT INTO meeting_attendees (id, organization_id, project_id, meeting_id, actor_id, name, email, kind, created_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${base}, ${id}, ${a.actorId}, ${a.name}, ${a.email}, ${a.kind}, ${ctx.now}, ${ctx.actor.id})`,
      );
    }
    const row = await meetingOf(ctx, input.project_id, id);
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "meeting.created",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "meeting",
      subjectId: id,
      detail: { case_id: input.case_id, attendees: seen.size },
    });
    changed(ctx, row, { created: true });
    // Invitations are OfRecord's own meetings, paused with capture (DECISIONS.md).
    if (input.send_invitation === true && !ctx.defaults.native_meetings)
      throw invalid("Invitations from OfRecord are paused. Invite people from your own calendar.");
    if (input.send_invitation !== false && ctx.defaults.native_meetings)
      await invite(ctx, row, input.case_id);
    return shown(ctx, row);
  },
});

/**
 * The invitation with its notice line (ADR 0018, section 6, layer 1): a notice to each Member
 * invited, the caller aside, and one `notice_sent` event naming who was sent it and who the caller
 * must tell, since OfRecord emails only the people it knows. The notice is the one in force now.
 */
async function invite(ctx: Ctx, row: MeetingRow, caseId: string) {
  const others = (await attendeesOf(ctx, row.id)).filter((a) => a.actor_id !== ctx.actor.id);
  if (others.length === 0) return;
  const notice = (await inForceForMeeting(ctx, row.id)).inForce.notice_text;
  const sent = others.filter((a) => a.kind === "member" && a.actor_id);
  await createNotices(
    ctx.tx,
    scopeOf(ctx),
    sent.map((a) => ({
      kind: "meeting_invited" as const,
      key: noticeKey.of("meeting_invited", row.id, a.actor_id as string),
      actorId: a.actor_id as string,
      projectId: row.project_id,
      caseId,
      assignmentId: null,
      detail: { meeting_id: row.id, by_actor_id: ctx.actor.id, notice_text: notice },
    })),
  );
  await consent(ctx, row, "notice_sent", {
    detail: {
      sent_to: sent.map((a) => a.id),
      tell_yourself: others.filter((a) => !sent.includes(a)).map((a) => a.id),
      notice_text: notice,
    },
  });
}

const getMeeting = implement(contracts.getMeeting, {
  scope: "project",
  handler: async (ctx, input) =>
    shown(ctx, await meetingOf(ctx, input.project_id, input.meeting_id)),
});

interface SegmentRow {
  id: string;
  sequence: number;
  starts_ms: number;
  ends_ms: number;
  text: string;
  channel: number | null;
  speaker_label: string | null;
  speaker_source: "channel" | "platform" | "confirmed";
  speaker_actor_id: string | null;
  adapter: string;
  model_name: string;
  model_version: string;
  redacted_at: Date | null;
  excluded_attendee_id: string | null;
}

const segmentColumns = sql`id, sequence, starts_ms, ends_ms, text, channel, speaker_label, speaker_source,
  speaker_actor_id, adapter, model_name, model_version, redacted_at, excluded_attendee_id`;

const shownSegment = ({
  redacted_at,
  excluded_attendee_id,
  adapter,
  model_name,
  model_version,
  ...s
}: SegmentRow) => ({
  ...s,
  model: { adapter, name: model_name, version: model_version },
  redacted: redacted_at !== null,
  excluded: excluded_attendee_id !== null,
});

/** A transcript in the order it was said: `sequence`, unique within a meeting. */
const transcriptOrder: KeysetSort = {
  name: "transcript-segments",
  direction: "asc",
  keys: [integerKey(sql`sequence`)],
};

const listTranscriptSegments = implement(contracts.listTranscriptSegments, {
  scope: "project",
  async handler(ctx, input) {
    await meetingOf(ctx, input.project_id, input.meeting_id);
    const { items, next_cursor } = await pagedRowsBy<SegmentRow>(
      ctx.tx,
      input,
      transcriptOrder,
      ({ after, tail, keys }) =>
        sql`SELECT ${segmentColumns}${keys} FROM transcript_segments
             WHERE meeting_id = ${input.meeting_id} AND ${after} ${tail}`,
    );
    return { items: items.map(shownSegment), next_cursor };
  },
});

// ---------------------------------------------------------------------------------------------
// start-capture and resume-capture: the gate, then the token

/** Where the capture stands for the caller: a reconnect, a fresh start or resume, or a refusal. */
function captureStep(row: MeetingRow, actorId: string, mode: "start" | "resume") {
  const mine = row.capture_actor_id === actorId;
  const live = row.capture_state === "starting" || row.capture_state === "capturing";
  if (mode === "start" && live && mine) return "reconnect";
  if (mode === "start" && row.capture_state === "scheduled") return "gate";
  if (mode === "resume" && row.capture_state === "paused" && mine) return "gate";
  if (row.capture_state === "ended") throw notRunning("This meeting's capture has ended.");
  if (!mine && row.capture_state !== "scheduled")
    throw refused({
      code: "capture-running",
      message: "Someone else is capturing this meeting; only they can start or resume it.",
    });
  throw notRunning(
    mode === "resume"
      ? "This meeting's capture is not paused."
      : "Resume this meeting's capture instead.",
  );
}

/** The gate's question, when a rule asks one the caller has not answered. */
function gateAnswer(
  ctx: Ctx,
  row: MeetingRow,
  matched: ReturnType<typeof evaluateGate>,
  confirmed: boolean,
) {
  if (matched.verdict === "block") {
    const findings = matched.matched.filter((m) => m.action === "block");
    const error = refused({
      code: "capture-blocked",
      message: `Capture is blocked. ${findings.map((m) => m.finding).join(" ")}`,
    });
    // The refusal rolls the transaction back; its audit entry is written after, on its own.
    error.afterRollback = (run) =>
      run({ organizationId: ctx.session.organizationId, actorId: ctx.actor.id }, (tx) =>
        audit(tx, scopeOf(ctx), {
          kind: "meeting.capture_refused",
          actorId: ctx.actor.id,
          channel: ctx.channel,
          subjectKind: "meeting",
          subjectId: row.id,
          detail: { rule_ids: findings.map((m) => m.rule) },
        }).then(() => undefined),
      );
    throw error;
  }
  if (matched.verdict === "allow" || confirmed) return null;
  return {
    status: "ask" as const,
    action: matched.verdict,
    rules: matched.matched.map((m) => m.rule),
    findings: matched.matched.map((m) => m.finding),
  };
}

function tokenFor(ctx: Ctx, row: MeetingRow, notice: string) {
  if (!ctx.capture)
    throw new ServiceError("unavailable", "Capture is unavailable in this deployment.");
  const { token, expiresAt } = ctx.capture.issue({
    meetingId: row.id,
    projectId: row.project_id,
    caller: { session: ctx.session, actor: ctx.actor, channel: ctx.channel },
  });
  const takes =
    ctx.ports.transcription?.describe().takes === "text" ? ("text" as const) : ("audio" as const);
  return {
    status: "starting" as const,
    token,
    expires_at: expiresAt.toISOString(),
    socket: `/api/v1/meetings/${row.id}/capture`,
    notice_text: notice,
    takes,
  };
}

async function askToCapture(
  ctx: Ctx,
  input: { project_id: string; meeting_id: string; confirmed?: boolean | undefined },
  mode: "start" | "resume",
) {
  const row = await meetingOf(ctx, input.project_id, input.meeting_id, true);
  await ownAttendance(ctx, row.id);
  const step = captureStep(row, ctx.actor.id, mode);
  const { inForce, cases } = await inForceForMeeting(ctx, row.id);
  const unavailable = captureUnavailable(inForce, ctx.ports, ctx.defaults);
  if (unavailable) throw refused(unavailable);
  if (step === "reconnect") return tokenFor(ctx, row, inForce.notice_text);
  const attendees = await attendeesOf(ctx, row.id);
  const verdict = evaluateGate({
    rules: inForce.capture_rules,
    attendees,
    processes: cases.map((c) => ({ slug: c.process, name: c.processName })),
    title: row.title,
  });
  const asked = gateAnswer(ctx, row, verdict, input.confirmed === true);
  if (asked) return asked;
  const detail = { verdict: verdict.verdict, findings: verdict.matched.map((m) => m.finding) };
  if (mode === "start") {
    await ctx.tx.execute(
      sql`UPDATE meetings SET capture_state = 'starting', capture_actor_id = ${ctx.actor.id},
            capture_settings = ${jsonb(inForce)} WHERE id = ${row.id}`,
    );
    row.capture_state = "starting";
    await consent(ctx, row, "gate_answered", { rules: verdict.matched, detail });
  } else {
    await setState(ctx, row, "capturing");
    await consent(ctx, row, "resumed", { rules: verdict.matched, detail });
    ctx.afterCommit(() => ctx.capture?.settle(row.id, "capturing") ?? Promise.resolve());
  }
  return tokenFor(ctx, row, inForce.notice_text);
}

const startCapture = implement(contracts.startCapture, {
  scope: "project",
  handler: (ctx, input) => askToCapture(ctx, input, "start"),
});

const resumeCapture = implement(contracts.resumeCapture, {
  scope: "project",
  handler: (ctx, input) => askToCapture(ctx, input, "resume"),
});

// ---------------------------------------------------------------------------------------------
// pause, stop, and the other layers of consent

/** Pauses a running capture, as Slack lets any attendee stop a huddle's notes. */
async function pause(ctx: Ctx, row: MeetingRow, kind: "paused" | "objected", attendeeId?: string) {
  if (row.capture_state === "starting" || row.capture_state === "capturing")
    await setState(ctx, row, "paused");
  else if (kind === "paused") throw notRunning("This meeting is not being captured.");
  await consent(ctx, row, kind, { attendeeId });
  ctx.afterCommit(() => ctx.capture?.settle(row.id, "paused") ?? Promise.resolve());
}

const pauseCapture = implement(contracts.pauseCapture, {
  scope: "project",
  async handler(ctx, input) {
    const row = await meetingOf(ctx, input.project_id, input.meeting_id, true);
    await ownAttendance(ctx, row.id);
    await pause(ctx, row, "paused");
    return shown(ctx, row);
  },
});

const stopCapture = implement(contracts.stopCapture, {
  scope: "project",
  async handler(ctx, input) {
    const row = await meetingOf(ctx, input.project_id, input.meeting_id, true);
    await ownAttendance(ctx, row.id);
    if (row.capture_state === "scheduled" || row.capture_state === "ended")
      throw notRunning("This meeting is not being captured.");
    await setState(ctx, row, "ended");
    await consent(ctx, row, "stopped");
    ctx.afterCommit(() => ctx.capture?.settle(row.id, "ended") ?? Promise.resolve());
    return shown(ctx, row);
  },
});

/** An attendee of this Meeting by id, or a refusal. */
async function attendeeIn(ctx: Ctx, meetingId: string, attendeeId: string | undefined) {
  const [found] = attendeeId
    ? await rows<AttendeeRow>(
        ctx.tx,
        sql`SELECT id, actor_id, name, email, kind, attended FROM meeting_attendees
             WHERE id = ${attendeeId} AND meeting_id = ${meetingId}`,
      )
    : [];
  if (!found) throw invalid("Name an attendee of this meeting.");
  return found;
}

const capturerOnly = (ctx: Ctx, row: MeetingRow) => {
  if (row.capture_actor_id !== ctx.actor.id)
    throw refused({ code: "not-attendee", message: "Only the person capturing can record this." });
};

const live = (row: MeetingRow) =>
  row.capture_state === "starting" || row.capture_state === "capturing";

type ConsentInput = Parameters<(typeof recordConsent)["handler"]>[1];

/**
 * Whether the others in meeting `m` may be kept, as one SQL test over the row `m` (ADR 0018,
 * section 6; service E-4): the notice was spoken and, where the settings in force ask every
 * attendee to acknowledge (`all_explicit`, as Teams' explicit consent does), every Member attendee
 * but the person capturing has. What turns a starting capture to capturing, and what keeps the
 * others' segments, so the two turn at once.
 */
export const othersMayBeKept = sql`(EXISTS (SELECT 1 FROM meeting_consent_events WHERE meeting_id = m.id AND kind = 'notice_spoken')
  AND (coalesce(m.capture_settings->>'acknowledgement', '') <> 'all_explicit'
       OR NOT EXISTS (
         SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = m.id AND a.kind = 'member'
            AND a.actor_id <> m.capture_actor_id
            AND NOT EXISTS (SELECT 1 FROM meeting_consent_events e
                             WHERE e.meeting_id = m.id AND e.kind = 'acknowledged' AND e.attendee_id = a.id))))`;

/** A starting capture turns to capturing once the others may be kept (`othersMayBeKept`). */
async function turnOnIfReady(ctx: Ctx, row: MeetingRow) {
  if (row.capture_state !== "starting") return;
  const [ready] = await rows<{ ready: boolean }>(
    ctx.tx,
    sql`SELECT ${othersMayBeKept} AS ready FROM meetings m WHERE m.id = ${row.id}`,
  );
  if (ready?.ready) await setState(ctx, row, "capturing");
}

/** Each kind of consent a person records, and who may record it (ADR 0018, section 6). */
const layers: Record<
  ConsentInput["kind"],
  (ctx: Ctx, row: MeetingRow, input: ConsentInput) => Promise<void>
> = {
  async notice_spoken(ctx, row, input) {
    capturerOnly(ctx, row);
    if (!live(row)) throw notRunning("This meeting is not being captured.");
    await consent(ctx, row, "notice_spoken", {
      segmentId: await segmentIn(ctx, row, input.segment_id),
    });
    // The capture shows running only once the server has the notice (ADR 0018, section 6).
    await turnOnIfReady(ctx, row);
  },
  async notice_repeated(ctx, row, input) {
    capturerOnly(ctx, row);
    if (!live(row)) throw notRunning("This meeting is not being captured.");
    await consent(ctx, row, "notice_repeated", {
      segmentId: await segmentIn(ctx, row, input.segment_id),
    });
  },
  async acknowledged(ctx, row) {
    const mine = await ownAttendance(ctx, row.id);
    await consent(ctx, row, "acknowledged", { attendeeId: mine.id });
    await turnOnIfReady(ctx, row);
  },
  async notified_by_announcement(ctx, row, input) {
    capturerOnly(ctx, row);
    const attendee = await attendeeIn(ctx, row.id, input.attendee_id);
    await consent(ctx, row, "notified_by_announcement", { attendeeId: attendee.id });
  },
  async objected(ctx, row, input) {
    const attendee = input.attendee_id
      ? await attendeeIn(ctx, row.id, input.attendee_id)
      : await ownAttendance(ctx, row.id);
    // An objection stops capture; never records over it (ADR 0018, section 6, layer 6).
    await pause(ctx, row, "objected", attendee.id);
  },
  async speaker_excluded(ctx, row, input) {
    capturerOnly(ctx, row);
    const attendee = await attendeeIn(ctx, row.id, input.attendee_id);
    // What they said before is removed too, as an uploaded transcript's lines are already stored
    // (wave 6 fix phase, F5); a legal hold over the transcript refuses the whole exclusion.
    const said = await storedLinesOf(ctx, row.id, attendee.id);
    for (const id of said) await redactSegment(ctx, id);
    await consent(ctx, row, "speaker_excluded", {
      attendeeId: attendee.id,
      detail: { removed: said.length },
    });
  },
};

/** The segment where a spoken notice landed, which must be this Meeting's. */
async function segmentIn(ctx: Ctx, row: MeetingRow, segmentId: string | undefined) {
  if (!segmentId) return undefined;
  const [found] = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM transcript_segments WHERE id = ${segmentId} AND meeting_id = ${row.id}`,
  );
  if (!found) throw invalid("That segment is not in this meeting's transcript.");
  return found.id;
}

/** The segment as `list-transcript-segments` answers it. */
async function segmentOf(ctx: Ctx, meetingId: string, segmentId: string) {
  const [s] = await rows<SegmentRow>(
    ctx.tx,
    sql`SELECT ${segmentColumns} FROM transcript_segments WHERE id = ${segmentId} AND meeting_id = ${meetingId}`,
  );
  if (!s) throw notFound("That segment was not found.");
  return shownSegment(s);
}

const redactTranscriptSegment = implement(contracts.redactTranscriptSegment, {
  scope: "project",
  async handler(ctx, input) {
    const row = await meetingOf(ctx, input.project_id, input.meeting_id);
    await segmentOf(ctx, row.id, input.segment_id);
    await lockTx(ctx.tx, "meeting", row.id);
    const sha256 = await redactSegment(ctx, input.segment_id);
    await consent(ctx, row, "redacted", { segmentId: input.segment_id, detail: { sha256 } });
    ctx.emit([
      {
        type: "transcript.changed",
        subjectId: row.id,
        projectId: row.project_id,
        payload: { redacted: input.segment_id },
      },
    ]);
    return segmentOf(ctx, row.id, input.segment_id);
  },
});

const recordConsent = implement(contracts.recordConsent, {
  scope: "project",
  async handler(ctx, input) {
    const row = await meetingOf(ctx, input.project_id, input.meeting_id, true);
    await ownAttendance(ctx, row.id);
    // Serializes consent on one Meeting, so the order of its events is the order they happened.
    await lockTx(ctx.tx, "meeting", row.id);
    await layers[input.kind](ctx, row, input);
    return shown(ctx, row);
  },
});

export const meetingOperations = [
  createMeeting,
  getMeeting,
  listTranscriptSegments,
  startCapture,
  resumeCapture,
  pauseCapture,
  stopCapture,
  recordConsent,
  redactTranscriptSegment,
];
