import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "./ids.ts";
import { serverPoolLimits } from "./index.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import {
  actingAs,
  applySession,
  insertStatement,
  type Queryable,
  type Session,
} from "./testing/session.ts";

/**
 * Legal holds in the database (wave 6, slice F; ADR 0018, section 8): the one hold check over each
 * kind of material and each scope, and the owner's functions and triggers every deletion path goes
 * through, each refusing, skipping, or keeping what a hold covers.
 */
describe.skipIf(!databaseUrl())("legal holds", () => {
  let client: Client;
  let fx: Fixture;
  const as = (session: Session) => actingAs(client, session);
  const admin = () => as(fx.A.admin);
  const system = () => as(fx.A.system);
  const project = () => fx.A.projects[0] as Fixture["A"]["projects"][0];
  const base = () => ({
    organization_id: fx.A.id,
    project_id: project().id,
    created_by_actor_id: fx.A.adminActorId,
  });
  const ok = async (state: Promise<string | null>) => expect(await state).toBeNull();

  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
    // The fixture's own holds no longer protect anything: released over 30 days ago.
    await admin().query(
      "UPDATE legal_holds SET released_at = now() - interval '31 days', released_by_actor_id = $1 WHERE released_at IS NULL",
      [fx.A.adminActorId],
    );
  });
  afterAll(async () => {
    await client?.end();
  });

  const held = async (kind: string, id: string) =>
    (await admin().one<{ h: boolean }>("SELECT material_held($1, $2) AS h", [kind, id])).h;

  /** Places a hold as A's Admin, a records officer; answers its id. */
  async function hold(scope: {
    case_ids?: string[];
    meeting_ids?: string[];
    custodian_actor_ids?: string[];
    whole_organization?: boolean;
    search_terms?: string;
    starts_on?: string;
    ends_on?: string;
    released_at?: string;
  }) {
    const id = uuidv7();
    const { released_at, ...rest } = scope;
    await ok(
      admin().insert("legal_holds", {
        id,
        name: "Hold",
        kind: "litigation",
        reason: "A notice of claim.",
        ...rest,
        organization_id: fx.A.id,
        created_by_actor_id: fx.A.adminActorId,
      }),
    );
    if (released_at)
      await admin().query(
        `UPDATE legal_holds SET released_at = ${released_at}, released_by_actor_id = $2 WHERE id = $1`,
        [id, fx.A.adminActorId],
      );
    return id;
  }
  const release = (id: string) =>
    admin().query(
      "UPDATE legal_holds SET released_at = now() - interval '31 days', released_by_actor_id = $2 WHERE id = $1",
      [id, fx.A.adminActorId],
    );

  /** A Teams Meeting the Admin attends, on `caseId` or none, with `texts` as its transcript. */
  async function meeting(options: { caseId?: string; startsAt?: string; texts?: string[] } = {}) {
    const id = uuidv7();
    await ok(
      admin().insert("meetings", {
        id,
        title: "Risk review",
        starts_at: options.startsAt ?? new Date().toISOString(),
        source: "teams",
        platform_state: "fetched",
        ...base(),
      }),
    );
    if (options.caseId)
      await ok(
        admin().insert("meeting_cases", {
          id: uuidv7(),
          meeting_id: id,
          case_id: options.caseId,
          ...base(),
        }),
      );
    await ok(
      admin().insert("meeting_attendees", {
        id: uuidv7(),
        meeting_id: id,
        actor_id: fx.A.adminActorId,
        name: "Admin",
        kind: "member",
        ...base(),
      }),
    );
    const segments: string[] = [];
    for (const [i, text] of (
      options.texts ?? ["Welcome.", "The second quote is late."]
    ).entries()) {
      const segment = uuidv7();
      await ok(
        system().insert("transcript_segments", {
          id: segment,
          meeting_id: id,
          sequence: i + 1,
          starts_ms: i * 1000,
          ends_ms: i * 1000 + 900,
          text,
          speaker_label: "Admin",
          speaker_source: "platform",
          adapter: "platform",
          model_name: "teams",
          model_version: "webvtt",
          ...base(),
          created_by_actor_id: fx.A.systemActorId,
        }),
      );
      segments.push(segment);
    }
    return { id, segments };
  }

  /** Another case of the Project, linked to `meetingId` as well when given, so the two share it. */
  let otherNumber = 900;
  async function sharingCase(meetingId?: string) {
    const id = uuidv7();
    otherNumber += 1;
    await ok(
      admin().insert("cases", {
        id,
        process_id: project().processId,
        process_version_id: project().processVersionId,
        record_id: project().recordId,
        number: otherNumber,
        title: `Case ${otherNumber}`,
        started_at: new Date(),
        ...base(),
      }),
    );
    if (meetingId)
      await ok(
        admin().insert("meeting_cases", {
          id: uuidv7(),
          meeting_id: meetingId,
          case_id: id,
          ...base(),
        }),
      );
    return id;
  }

  /** Links `itemId` to `caseId` as well, by `actorId`, so the two Cases share it. */
  const linkContext = (itemId: string, caseId: string, actorId: string) =>
    ok(
      admin().insert("context_links", {
        id: uuidv7(),
        context_item_id: itemId,
        case_id: caseId,
        linked_by: "person",
        linked_by_actor_id: actorId,
        linked_at: new Date().toISOString(),
        ...base(),
      }),
    );

  /** One of the context items the fixture links to `caseId`. */
  const contextOf = async (caseId: string) =>
    (
      await admin().one<{ id: string }>(
        "SELECT context_item_id AS id FROM context_links WHERE case_id = $1 ORDER BY id LIMIT 1",
        [caseId],
      )
    ).id;

  async function notes(meetingId: string, text = "asked about the second quote") {
    const id = uuidv7();
    await ok(
      admin().insert("personal_notes", {
        id,
        meeting_id: meetingId,
        owner_actor_id: fx.A.adminActorId,
        content: JSON.stringify({ type: "doc", text }),
        client_at: new Date().toISOString(),
        ...base(),
      }),
    );
    return id;
  }

  /**
   * Where an unsent row is kept: a case's reply, a Record's, a Process's intake, a form's version,
   * an Object's New record.
   */
  const placeOf = (
    id: string,
    options: { processId?: string; formId?: string; objectId?: string },
  ) =>
    options.processId
      ? "intake"
      : options.formId
        ? "version"
        : options.objectId
          ? "new"
          : `reply:${id}`;

  async function unsent(
    options: {
      caseId?: string;
      recordId?: string;
      processId?: string;
      formId?: string;
      objectId?: string;
      old?: boolean;
    } = {},
  ) {
    const id = uuidv7();
    const other = options.recordId ?? options.processId ?? options.formId ?? options.objectId;
    await ok(
      admin().insert("unsent_texts", {
        id,
        actor_id: fx.A.adminActorId,
        // The fixture's form is the organization's, of no project.
        project_id: options.formId ? null : project().id,
        case_id: other ? null : (options.caseId ?? project().caseId),
        record_id: options.recordId ?? null,
        process_id: options.processId ?? null,
        form_id: options.formId ?? null,
        object_id: options.objectId ?? null,
        place: placeOf(id, options),
        body: "Typed and not sent.",
        client_at: new Date(),
        ...(options.old
          ? { updated_at: new Date(Date.now() - 31 * 86_400_000).toISOString() }
          : {}),
        organization_id: fx.A.id,
        created_by_actor_id: fx.A.adminActorId,
      }),
    );
    return id;
  }

  /** What the records functions see: the earlier words kept for `subjectId`. */
  const copies = (subjectId: string) =>
    actingAs(client, fx.A.admin, "ofrecord_records").tx(
      async (c) =>
        (
          await c.query<{ content: unknown }>(
            "SELECT content FROM held_copies WHERE subject_id = $1 ORDER BY created_at, id",
            [subjectId],
          )
        ).rows.map((r) => r.content),
      { commit: false },
    );

  /**
   * True once the pending `work` of the backend `pid` waits on an advisory lock; false if it ends
   * first or never waits within 10 s. It polls on the file's `client`, and answers only once that
   * poll has stopped: a poll left running after the answer sent queries into later tests while
   * theirs ran (the quality sweep's db flake). Run while the lock is held, then await `work` once
   * it is let go, so no client is left mid-query; a failed `work` answers false here and throws
   * there.
   */
  const backend = async (c: Client) =>
    (await c.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid ?? 0;
  async function waitsOnLock(pid: number, work: Promise<unknown>) {
    let ended = false;
    const end = () => {
      ended = true;
    };
    work.then(end, end);
    const deadline = Date.now() + 10_000;
    while (!ended && Date.now() < deadline) {
      const { rows: waiting } = await client.query(
        "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock' AND wait_event = 'advisory'",
        [pid],
      );
      if (waiting.length) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }

  describe("the one hold check", () => {
    it("is not fooled by temporary tables named as its own (static review DB-1)", async () => {
      const m = await meeting();
      await client.query("BEGIN");
      try {
        // As if the application role could make temporary tables, which it cannot.
        await client.query(
          `DO $$ BEGIN EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO ofrecord_app', current_database()); END $$`,
        );
        await client.query("SET LOCAL ROLE ofrecord_app");
        await applySession(client, fx.A.admin);
        await client.query(
          "CREATE TEMP TABLE legal_holds (id uuid, organization_id uuid, released_at timestamptz, protection_ended_at timestamptz, whole_organization bool, case_ids uuid[], meeting_ids uuid[], custodian_actor_ids uuid[], starts_on date, ends_on date)",
        );
        await client.query(
          "INSERT INTO pg_temp.legal_holds VALUES (gen_random_uuid(), $1, NULL, NULL, true, '{}', '{}', '{}', NULL, NULL)",
          [fx.A.id],
        );
        const { rows } = await client.query<{ h: boolean }>(
          "SELECT material_held('meeting', $1) AS h",
          [m.id],
        );
        expect(rows[0]?.h).toBe(false);
      } finally {
        await client.query("ROLLBACK");
      }
    });

    it("covers a Meeting's transcript and notes by the Meeting, and no other Meeting's", async () => {
      const m = await meeting();
      const other = await meeting();
      const n = await notes(m.id);
      const h = await hold({ meeting_ids: [m.id] });
      expect(await held("transcript_segment", m.segments[0] as string)).toBe(true);
      expect(await held("personal_notes", n)).toBe(true);
      expect(await held("meeting", m.id)).toBe(true);
      expect(await held("transcript_segment", other.segments[0] as string)).toBe(false);
      await release(h);
      expect(await held("transcript_segment", m.segments[0] as string)).toBe(false);
    });

    it("covers by Case: its Meetings, its unsent words, its context, and its pages", async () => {
      const caseId = project().caseId;
      const m = await meeting({ caseId });
      const u = await unsent({ caseId });
      const h = await hold({ case_ids: [caseId] });
      expect(await held("transcript_segment", m.segments[0] as string)).toBe(true);
      expect(await held("unsent_text", u)).toBe(true);
      const [item] = await admin().rows<{ id: string }>(
        "SELECT context_item_id AS id FROM context_links WHERE case_id = $1 LIMIT 1",
        [caseId],
      );
      expect(await held("context_item", item?.id as string)).toBe(true);
      expect(await held("page_revision", project().pageRevisionId)).toBe(true);
      await release(h);
      expect(await held("unsent_text", u)).toBe(false);
    });

    it("covers a custodian's own material, and no one else's", async () => {
      const m = await meeting();
      const n = await notes(m.id);
      const h = await hold({ custodian_actor_ids: [fx.A.adminActorId] });
      expect(await held("personal_notes", n)).toBe(true);
      expect(await held("transcript_segment", m.segments[0] as string)).toBe(true);
      await release(h);
      const someone = await hold({ custodian_actor_ids: [fx.A.systemActorId] });
      expect(await held("personal_notes", n)).toBe(false);
      await release(someone);
    });

    it("covers only material dated within the hold's days, either end open", async () => {
      const m = await meeting({ startsAt: "2026-03-15T12:00:00Z" });
      const before = await hold({ meeting_ids: [m.id], ends_on: "2026-03-14" });
      expect(await held("meeting", m.id)).toBe(false);
      await release(before);
      const within = await hold({
        meeting_ids: [m.id],
        starts_on: "2026-03-15",
        ends_on: "2026-03-15",
      });
      expect(await held("meeting", m.id)).toBe(true);
      await release(within);
      const after = await hold({ meeting_ids: [m.id], starts_on: "2026-03-16" });
      expect(await held("meeting", m.id)).toBe(false);
      await release(after);
    });

    it("covers everything of the Organization, every person's notes too, for a whole-organization hold", async () => {
      const m = await meeting();
      const n = await notes(m.id);
      const u = await unsent({ recordId: project().recordId });
      const h = await hold({ whole_organization: true });
      expect(await held("personal_notes", n)).toBe(true);
      expect(await held("unsent_text", u)).toBe(true);
      expect(await held("transcript_segment", m.segments[0] as string)).toBe(true);
      await release(h);
      expect(await held("personal_notes", n)).toBe(false);
    });

    // Quality sweep (db T-7): this claim stood as a comment with no assertion.
    it("leaves another Organization's material unheld under a whole-organization hold", async () => {
      // B's own holds are lifted for the test and put back after, as the fixture placed them.
      const { rows: open } = await as(fx.B.admin).query<{ id: string }>(
        "UPDATE legal_holds SET released_at = now() - interval '31 days', released_by_actor_id = $1 WHERE released_at IS NULL RETURNING id",
        [fx.B.adminActorId],
      );
      const restoreB = () =>
        as(fx.B.admin).query(
          "UPDATE legal_holds SET released_at = NULL, released_by_actor_id = NULL WHERE id = ANY($1)",
          [open.map((r) => r.id)],
        );
      const ofB = (table: string) => {
        const row = fx.rows.find((r) => r.table === table && r.organizationId === fx.B.id);
        if (!row) throw new Error(`no fixture row of B for ${table}`);
        return row.id;
      };
      const material = [
        ["personal_notes", ofB("personal_notes")],
        ["transcript_segment", ofB("transcript_segments")],
        ["meeting", ofB("meetings")],
      ] as const;
      const heldForB = async () => {
        const out: boolean[] = [];
        for (const [kind, id] of material)
          out.push(
            (
              await as(fx.B.admin).one<{ h: boolean }>("SELECT material_held($1, $2) AS h", [
                kind,
                id,
              ])
            ).h,
          );
        return out;
      };
      try {
        expect(await heldForB()).toEqual([false, false, false]);
        const h = await hold({ whole_organization: true });
        try {
          expect(await heldForB()).toEqual([false, false, false]);
        } finally {
          await release(h);
        }
      } finally {
        await restoreB();
      }
    });

    it("protects no more once its 30 days are ended early, and again once reactivated", async () => {
      const m = await meeting();
      const h = await hold({ meeting_ids: [m.id], released_at: "now() - interval '1 day'" });
      expect(await held("meeting", m.id)).toBe(true);
      await ok(
        admin().updater("legal_holds", h)(
          "protection_ended_at = now(), protection_ended_by_actor_id = $2",
          [fx.A.adminActorId],
        ),
      );
      expect(await held("meeting", m.id)).toBe(false);
      await ok(
        admin().updater(
          "legal_holds",
          h,
        )(
          "released_at = NULL, released_by_actor_id = NULL, protection_ended_at = NULL, protection_ended_by_actor_id = NULL",
        ),
      );
      expect(await held("meeting", m.id)).toBe(true);
      await release(h);
    });

    it("refuses a whole-organization hold that names anything else, and an early end before release", async () => {
      expect(
        await admin().insert("legal_holds", {
          id: uuidv7(),
          name: "Hold",
          kind: "litigation",
          reason: "A notice.",
          whole_organization: true,
          case_ids: [project().caseId],
          organization_id: fx.A.id,
          created_by_actor_id: fx.A.adminActorId,
        }),
      ).toBe("23514");
      const h = await hold({ case_ids: [project().caseId] });
      expect(
        await admin().updater("legal_holds", h)(
          "protection_ended_at = now(), protection_ended_by_actor_id = $2",
          [fx.A.adminActorId],
        ),
      ).toBe("23514");
      await release(h);
    });

    it("still protects for 30 days after release, then no longer", async () => {
      const recent = await meeting();
      await hold({ meeting_ids: [recent.id], released_at: "now() - interval '10 days'" });
      expect(await held("meeting", recent.id)).toBe(true);
      const past = await meeting();
      await hold({ meeting_ids: [past.id], released_at: "now() - interval '31 days'" });
      expect(await held("meeting", past.id)).toBe(false);
    });
  });

  describe("disposal", () => {
    const dispose = (s: ReturnType<typeof as>, meetingId: string) =>
      s.one<{ d: string | null }>(
        "SELECT dispose_transcript($1, $2, 'intermediary_transcript', 'GRS 5.2, item 020') AS d",
        [uuidv7(), meetingId],
      );
    const segmentCount = async (meetingId: string) =>
      (await system().rows("SELECT 1 FROM transcript_segments WHERE meeting_id = $1", [meetingId]))
        .length;

    it("is the System's alone", async () => {
      const m = await meeting();
      expect(
        await admin().state("SELECT dispose_transcript($1, $2, 'intermediary_transcript', 'x')", [
          uuidv7(),
          m.id,
        ]),
      ).toBe("42501");
    });

    it("removes an unadded transcript and records each segment's id and hash, never its words", async () => {
      const m = await meeting({ texts: ["Welcome."] });
      const { d } = await dispose(system(), m.id);
      expect(d).not.toBeNull();
      expect(await segmentCount(m.id)).toBe(0);
      const [row] = await admin().rows<{ subject_ids: string[]; hashes: string[]; count: number }>(
        "SELECT subject_ids, hashes, count FROM disposals WHERE id = $1",
        [d],
      );
      expect(row).toMatchObject({ subject_ids: m.segments, count: 1 });
      const [hash] = await admin().rows<{ h: string }>(
        "SELECT encode(sha256(convert_to('Welcome.', 'UTF8')), 'hex') AS h",
      );
      expect(row?.hashes).toEqual([hash?.h]);
    });

    it("removes nothing a hold covers, and records nothing", async () => {
      const m = await meeting();
      const h = await hold({ meeting_ids: [m.id] });
      expect((await dispose(system(), m.id)).d).toBeNull();
      expect(await segmentCount(m.id)).toBe(2);
      await release(h);
    });

    it("keeps a transcript something cites: it was relied on", async () => {
      const m = await meeting();
      await ok(
        admin().insert("text_references", {
          id: uuidv7(),
          case_id: project().caseId,
          source_kind: "page_revision",
          source_id: project().pageRevisionId,
          block_id: "b1",
          source_start: 0,
          source_end: 4,
          target_kind: "transcript_segment",
          target_id: m.segments[1],
          quote_hash: "0".repeat(64),
          ...base(),
        }),
      );
      expect((await dispose(system(), m.id)).d).toBeNull();
      expect(await segmentCount(m.id)).toBe(2);
    });

    // Quality sweep (service B-7): which Meetings the job judges, so it opens nothing for the rest.
    it("names the meetings with an uncited transcript or deleted notes, for the System alone", async () => {
      const uncited = await meeting();
      const cited = await meeting();
      await ok(
        admin().insert("text_references", {
          id: uuidv7(),
          case_id: project().caseId,
          source_kind: "page_revision",
          source_id: project().pageRevisionId,
          block_id: "b1",
          source_start: 0,
          source_end: 4,
          target_kind: "transcript_segment",
          target_id: cited.segments[0],
          quote_hash: "0".repeat(64),
          ...base(),
        }),
      );
      const emptied = await meeting();
      await dispose(system(), emptied.id);
      const deleted = await meeting({ texts: [] });
      await ok(admin().updater("personal_notes", await notes(deleted.id))("deleted_at = now()"));
      const kept = await meeting({ texts: [] });
      await notes(kept.id);
      const due = (
        await system().rows<{ id: string }>("SELECT meetings_due_for_disposal() AS id")
      ).map((r) => r.id);
      expect(due).toEqual(expect.arrayContaining([uncited.id, deleted.id]));
      for (const id of [cited.id, emptied.id, kept.id]) expect(due).not.toContain(id);
      expect(await admin().state("SELECT meetings_due_for_disposal()")).toBe("42501");
    });

    it("removes notes their writer deleted, each unless held", async () => {
      const m = await meeting();
      const n = await notes(m.id);
      await ok(admin().updater("personal_notes", n)("deleted_at = now()"));
      const run = () =>
        system().one<{ d: string | null }>(
          "SELECT dispose_deleted_notes($1, $2, now() + interval '1 day', 'personal_notes', '36 CFR 1222.20(b)') AS d",
          [uuidv7(), m.id],
        );
      const h = await hold({ custodian_actor_ids: [fx.A.adminActorId] });
      expect((await run()).d).toBeNull();
      await release(h);
      expect((await run()).d).not.toBeNull();
      expect(await admin().rows("SELECT 1 FROM personal_notes WHERE id = $1", [n])).toEqual([]);
    });
  });

  describe("a person's delete and a redaction", () => {
    it("refuses to delete notes a hold covers, and deletes them once it is gone", async () => {
      const m = await meeting();
      const n = await notes(m.id);
      const h = await hold({ meeting_ids: [m.id] });
      expect(await admin().updater("personal_notes", n)("deleted_at = now()")).toBe("OFRHD");
      await release(h);
      expect(await admin().updater("personal_notes", n)("deleted_at = now()")).toBeNull();
    });

    it("refuses a redaction a hold covers, and redacts once it is gone", async () => {
      const m = await meeting();
      const segment = m.segments[0] as string;
      const redact = () => admin().state("SELECT redact_transcript_segment($1)", [segment]);
      const h = await hold({ meeting_ids: [m.id] });
      expect(await redact()).toBe("OFRHD");
      await release(h);
      expect(await redact()).toBeNull();
      const [row] = await system().rows<{ text: string; redacted: boolean }>(
        "SELECT text, redacted_at IS NOT NULL AS redacted FROM transcript_segments WHERE id = $1",
        [segment],
      );
      expect(row).toEqual({ text: "", redacted: true });
    });

    it("lets ofrecord_app neither update nor delete a segment itself", async () => {
      const m = await meeting();
      const segment = m.segments[0] as string;
      expect(
        await admin().state("UPDATE transcript_segments SET text = '' WHERE id = $1", [segment]),
      ).toBe("42501");
      expect(await admin().state("DELETE FROM transcript_segments WHERE id = $1", [segment])).toBe(
        "42501",
      );
    });
  });

  describe("purges and changed words", () => {
    it("skips a held unsent text in the 30-day purge and still purges the rest", async () => {
      const keep = await unsent({ caseId: project().caseId, old: true });
      const gone = await unsent({ recordId: project().recordId, old: true });
      const narrow = await hold({ case_ids: [project().caseId] });
      // An unbound worker's purge cannot judge a hold, so it passes every row over (fail closed).
      const unbound = await as({ worker: true }).query(
        "DELETE FROM unsent_texts WHERE id = ANY($1::uuid[]) AND updated_at < now() - interval '30 days'",
        [[keep, gone]],
      );
      expect(unbound.rowCount).toBe(0);
      // The purge runs per Organization, as its System Actor.
      const worker = as({ ...fx.A.system, worker: true });
      const purged = await worker.query(
        "DELETE FROM unsent_texts WHERE id = ANY($1::uuid[]) AND updated_at < now() - interval '30 days'",
        [[keep, gone]],
      );
      expect(purged.rowCount).toBe(1);
      expect(
        await admin().rows("SELECT id FROM unsent_texts WHERE id = ANY($1::uuid[])", [
          [keep, gone],
        ]),
      ).toEqual([{ id: keep }]);
      await release(narrow);
      const after = await worker.query("DELETE FROM unsent_texts WHERE id = $1", [keep]);
      expect(after.rowCount).toBe(1);
    });

    // Quality sweep (db C-1, T:T-7 case 2): the worker reads every Organization's stale rows.
    it("leaves another Organization's held unsent text to its own purge", async () => {
      const b = fx.B.projects[0] as Fixture["B"]["projects"][0];
      const ofB = as(fx.B.admin);
      const id = uuidv7();
      await ok(
        ofB.insert("unsent_texts", {
          id,
          actor_id: fx.B.adminActorId,
          project_id: b.id,
          case_id: b.caseId,
          place: `reply:${id}`,
          body: "Typed in B and not sent.",
          updated_at: new Date(Date.now() - 31 * 86_400_000).toISOString(),
          organization_id: fx.B.id,
          created_by_actor_id: fx.B.adminActorId,
          client_at: new Date(),
        }),
      );
      const h = uuidv7();
      await ok(
        ofB.insert("legal_holds", {
          id: h,
          name: "Hold",
          kind: "litigation",
          reason: "A notice of claim.",
          case_ids: [b.caseId],
          organization_id: fx.B.id,
          created_by_actor_id: fx.B.adminActorId,
        }),
      );
      try {
        const purged = await as({ ...fx.A.system, worker: true }).query(
          "DELETE FROM unsent_texts WHERE id = $1 AND updated_at < now() - interval '30 days'",
          [id],
        );
        expect(purged.rowCount).toBe(0);
        expect(await ofB.rows("SELECT id FROM unsent_texts WHERE id = $1", [id])).toEqual([{ id }]);
        // Under the records role, A's session never judges B's material: it is refused, not unheld.
        expect(await as(fx.A.admin).state("SELECT material_held('unsent_text', $1)", [id])).toBe(
          "42501",
        );
      } finally {
        await ofB.query(
          "UPDATE legal_holds SET released_at = now() - interval '31 days', released_by_actor_id = $2 WHERE id = $1",
          [h, fx.B.adminActorId],
        );
      }
    });

    // Quality sweep (db C-3): the purge judged the hold without the records lock, so a hold being
    // placed was not waited for.
    it("waits for a hold being placed before it purges, then passes the held row over", async () => {
      const u = await unsent({ caseId: project().caseId, old: true });
      const placing = new Client({ connectionString: databaseUrl() });
      const purging = new Client({ connectionString: databaseUrl() });
      await placing.connect();
      await purging.connect();
      const h = uuidv7();
      try {
        const pid = await backend(purging);
        let purge: Promise<number | null> = Promise.resolve(null);
        const waited = await actingAs(placing, fx.A.admin).tx(async (c) => {
          await c.query("SELECT records_lock_placement($1)", [fx.A.id]);
          const { text, values } = insertStatement("legal_holds", {
            id: h,
            name: "Hold",
            kind: "litigation",
            reason: "A notice of claim.",
            case_ids: [project().caseId],
            organization_id: fx.A.id,
            created_by_actor_id: fx.A.adminActorId,
          });
          await c.query(text, values);
          purge = actingAs(purging, { ...fx.A.system, worker: true })
            .query(
              "DELETE FROM unsent_texts WHERE id = $1 AND updated_at < now() - interval '30 days'",
              [u],
            )
            .then((r) => r.rowCount);
          return waitsOnLock(pid, purge);
        });
        // The purge is awaited before anything is judged, so a failure leaves no client mid-query
        // (PR 2's diff review, N6).
        const purged = await purge;
        expect({ waited, purged }).toEqual({ waited: true, purged: 0 });
      } finally {
        await placing.end();
        await purging.end();
        await release(h);
      }
    });

    // PR 2's diff review, S1: keeping earlier words took the one records lock shared, so an
    // autosave waited for every removal under way, not only for a hold being placed.
    it("lets an edit run beside a removal or redaction under way, and waits only for a hold being placed", async () => {
      const m = await meeting();
      const n = await notes(m.id, "first words");
      const holding = new Client({ connectionString: databaseUrl() });
      const editing = new Client({ connectionString: databaseUrl() });
      await holding.connect();
      await editing.connect();
      try {
        const pid = await backend(editing);
        const edit = (text: string) =>
          actingAs(editing, fx.A.admin)
            .query("UPDATE personal_notes SET content = $2::jsonb WHERE id = $1", [
              n,
              JSON.stringify({ type: "doc", text }),
            ])
            .then((r) => r.rowCount);
        /** Whether an edit waits while `lock` is held, and what it then changed. */
        const beside = async (lock: string) => {
          let saved: Promise<number | null> = Promise.resolve(null);
          const waited = await actingAs(holding, fx.A.admin).tx(async (c) => {
            await c.query(`SELECT ${lock}($1)`, [fx.A.id]);
            saved = edit(`words beside ${lock}`);
            return waitsOnLock(pid, saved);
          });
          return { waited, saved: await saved };
        };
        // What disposal, redaction, and a person's delete of notes take until they commit.
        expect(await beside("records_lock")).toEqual({ waited: false, saved: 1 });
        // What placing a hold, and changing where one stands, take.
        expect(await beside("records_lock_placement")).toEqual({ waited: true, saved: 1 });
      } finally {
        await holding.end();
        await editing.end();
      }
    });

    it("keeps a held note's earlier words when most of them are removed, unread by anyone", async () => {
      const m = await meeting();
      const n = await notes(m.id, "asked about the second quote, and the new finance lead");
      const h = await hold({ meeting_ids: [m.id] });
      const save = (text: string) =>
        admin().updater("personal_notes", n)("content = $2::jsonb", [
          JSON.stringify({ type: "doc", text }),
        ]);
      await ok(save("asked about the second quote, and the new finance lead."));
      expect(await copies(n)).toEqual([]);
      await ok(save(""));
      expect(await copies(n)).toEqual([
        { type: "doc", text: "asked about the second quote, and the new finance lead." },
      ]);
      expect(await admin().rows("SELECT 1 FROM held_copies WHERE subject_id = $1", [n])).toEqual(
        [],
      );
      await release(h);
    });

    it("keeps a held context item's words before its app changes them", async () => {
      const [item] = await admin().rows<{ id: string; body: string }>(
        "SELECT ci.id, ci.body FROM context_items ci JOIN context_links cl ON cl.context_item_id = ci.id WHERE cl.case_id = $1 LIMIT 1",
        [project().caseId],
      );
      const h = await hold({ case_ids: [project().caseId] });
      await ok(admin().updater("context_items", item?.id as string)("body = 'Shorter.'"));
      expect(await copies(item?.id as string)).toEqual([
        expect.objectContaining({ body: item?.body }),
      ]);
      await release(h);
    });
  });

  // Quality sweep (db C-15): one generator for the ids the database mints.
  describe("uuidv7()", () => {
    const v7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    it("mints a version 7 id, from the database's clock, that rises", async () => {
      const first = await admin().one<{ id: string; ms: string }>(
        "SELECT uuidv7()::text AS id, (extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS ms",
      );
      await new Promise((r) => setTimeout(r, 5));
      const second = await admin().one<{ id: string }>("SELECT uuidv7()::text AS id");
      expect(first.id).toMatch(v7);
      expect(second.id).toMatch(v7);
      expect(second.id > first.id).toBe(true);
      const minted = Number.parseInt(first.id.replace(/-/g, "").slice(0, 12), 16);
      expect(Math.abs(minted - Number(first.ms))).toBeLessThan(1000);
    });

    it("gives a held copy a version 7 id", async () => {
      const m = await meeting();
      const n = await notes(m.id, "words a hold keeps, and more of them");
      const h = await hold({ meeting_ids: [m.id] });
      await ok(
        admin().updater("personal_notes", n)("content = $2::jsonb", [
          JSON.stringify({ type: "doc", text: "" }),
        ]),
      );
      const ids = await actingAs(client, fx.A.admin, "ofrecord_records").tx(
        async (c) =>
          (
            await c.query<{ id: string }>(
              "SELECT id::text FROM held_copies WHERE subject_id = $1",
              [n],
            )
          ).rows.map((r) => r.id),
        { commit: false },
      );
      expect(ids).toHaveLength(1);
      expect(ids[0]).toMatch(v7);
      await release(h);
    });
  });

  describe("a held intake form", () => {
    it("keeps its process and project with its earlier words, and lists them under the hold", async () => {
      const u = await unsent({ processId: project().processId });
      const h = await hold({ custodian_actor_ids: [fx.A.adminActorId] });
      // A started case clears the writer's intake.
      await ok(admin().updater("unsent_texts", u)("body = ''"));
      const kept = { process_id: project().processId, project_id: project().id };
      expect(await copies(u)).toEqual([
        expect.objectContaining({ place: "intake", ...kept, body: "Typed and not sent." }),
      ]);
      await client.query("BEGIN");
      try {
        await client.query("SET LOCAL ROLE ofrecord_records");
        await applySession(client, fx.A.admin);
        const { rows } = await client.query<{ content: unknown }>(
          "SELECT content FROM held_items($1) WHERE id = $2",
          [h, u],
        );
        expect(rows).toEqual([{ content: expect.objectContaining({ place: "intake", ...kept }) }]);
      } finally {
        await client.query("ROLLBACK");
      }
      await release(h);
    });
  });

  describe("a held New record (OR-9)", () => {
    it("keeps which Object it was a record of with its earlier words, and lists them under the hold", async () => {
      const u = await unsent({ objectId: project().objectId });
      const h = await hold({ custodian_actor_ids: [fx.A.adminActorId] });
      // Making the record clears the writer's New record.
      await ok(admin().updater("unsent_texts", u)("body = ''"));
      const kept = { object_id: project().objectId, project_id: project().id };
      expect(await copies(u)).toEqual([
        expect.objectContaining({ place: "new", ...kept, body: "Typed and not sent." }),
      ]);
      await client.query("BEGIN");
      try {
        await client.query("SET LOCAL ROLE ofrecord_records");
        await applySession(client, fx.A.admin);
        const { rows } = await client.query<{ content: unknown }>(
          "SELECT content FROM held_items($1) WHERE id = $2",
          [h, u],
        );
        expect(rows).toEqual([{ content: expect.objectContaining({ place: "new", ...kept }) }]);
      } finally {
        await client.query("ROLLBACK");
      }
      await release(h);
    });
  });

  describe("a held editor's draft (AU-11)", () => {
    it("keeps which form it was a draft of with its earlier words, and tells another only who keeps one", async () => {
      const u = await unsent({ formId: fx.A.formId });
      const h = await hold({ custodian_actor_ids: [fx.A.adminActorId] });
      // Saving the version clears the writer's draft.
      await ok(admin().updater("unsent_texts", u)("body = ''"));
      expect(await copies(u)).toEqual([
        expect.objectContaining({ place: "version", form_id: fx.A.formId, project_id: null }),
      ]);
      await release(h);
      // Typed again, another person is told only who keeps a draft of the form and when.
      await ok(admin().updater("unsent_texts", u)("body = 'Typed again.'"));
      const authors = await system().rows<Record<string, unknown>>(
        "SELECT * FROM version_draft_authors(NULL, $1, NULL)",
        [fx.A.formId],
      );
      expect(authors).toEqual([{ actor_id: fx.A.adminActorId, updated_at: expect.any(Date) }]);
      // The writer's own is not among the others', and a case's words are no draft of anything.
      expect(
        await admin().rows("SELECT * FROM version_draft_authors(NULL, $1, NULL)", [fx.A.formId]),
      ).toEqual([]);
      expect(await system().rows("SELECT * FROM version_draft_authors(NULL, NULL, NULL)")).toEqual(
        [],
      );
    });
  });

  // Owner decision 3 (2026-10-31): the record lists every hold that may reach the Case's material.
  describe("a case's retention record", () => {
    const applies = async (caseId: string) =>
      Object.fromEntries(
        (
          await admin().one<{ r: { holds: { id: string; applies: string }[] } }>(
            "SELECT case_retention($1, now() + interval '1 day') AS r",
            [caseId],
          )
        ).r.holds.map((h) => [h.id, h.applies]),
      );

    // Owner, 2026-11-01 (the gap PR 2 found): a hold on another Case reaches a Meeting both share.
    it("lists a hold on another case that shares one of its meetings, as reaching a shared meeting", async () => {
      const caseId = project().caseId;
      const shared = await meeting({ caseId });
      const other = await sharingCase(shared.id);
      const h = await hold({ case_ids: [other] });
      expect(await held("transcript_segment", shared.segments[0] as string)).toBe(true);
      // Told apart from a hold that names the Meeting (PR 2's diff review, N4).
      expect((await applies(caseId))[h]).toBe("shared_meeting");
      await release(h);
    });

    // PR 2's diff review, M1: the hold check gives a context item every Case it is linked to and
    // every linker, so a hold on a Case sharing the item, or on its linker there, reaches it.
    it("lists a hold on another case that shares one of its context items, and on that link's linker", async () => {
      const caseId = project().caseId;
      const item = await contextOf(caseId);
      const other = await sharingCase();
      // The External Participant took part in this Case in no other way.
      await linkContext(item, other, fx.A.participantActorId);
      const onOther = await hold({ case_ids: [other] });
      const onLinker = await hold({ custodian_actor_ids: [fx.A.participantActorId] });
      expect(await held("context_item", item)).toBe(true);
      const marks = await applies(caseId);
      expect({ other: marks[onOther], linker: marks[onLinker] }).toEqual({
        other: "shared_context",
        linker: "custodian",
      });
      await release(onOther);
      await release(onLinker);
    });

    it("lists each hold that may reach the case's material, marked with how it applies", async () => {
      const caseId = project().caseId;
      // The Admin attends a Meeting of the case, so took part in it.
      const m = await meeting({ caseId });
      const placed = {
        case: await hold({ case_ids: [caseId] }),
        meeting: await hold({ meeting_ids: [m.id] }),
        organization: await hold({ whole_organization: true }),
        words: await hold({ search_terms: "pallet" }),
        custodian: await hold({ custodian_actor_ids: [fx.A.adminActorId] }),
      };
      const elsewhere = await hold({ custodian_actor_ids: [fx.A.checkActorId] });
      const marks = await applies(caseId);
      expect(marks).toMatchObject(
        Object.fromEntries(Object.entries(placed).map(([how, id]) => [id, how])),
      );
      expect(marks[elsewhere]).toBeUndefined();
      for (const id of [...Object.values(placed), elsewhere]) await release(id);
    });

    // PR 2's diff review, M1: the record is a third statement of the hold rule, so it is held to the
    // first. A hold is listed exactly when it names the Case or some item of the Case's material
    // (its Meetings, their segments and notes, its unsent words, its context, its pages' revisions)
    // has facets it meets, words and days aside, which change with every edit.
    it("lists exactly the holds whose scope meets the facets of some item of the case's material", async () => {
      const caseId = project().caseId;
      const linked = await meeting({ caseId, texts: ["The pallet order."] });
      await notes(linked.id, "pallet notes");
      await ok(
        admin().insert("meeting_attendees", {
          id: uuidv7(),
          meeting_id: linked.id,
          actor_id: fx.A.checkActorId,
          name: "Check",
          kind: "member",
          ...base(),
        }),
      );
      await unsent({ caseId });
      // Another Case that shares the Meeting, one that shares a context item, linked there by a
      // person who took part in this Case in no other way, and a Meeting of neither.
      const sharingMeeting = await sharingCase(linked.id);
      const sharingContext = await sharingCase();
      await linkContext(await contextOf(caseId), sharingContext, fx.A.participantActorId);
      const unrelated = await meeting({ texts: ["Elsewhere."] });
      const scopes = [
        { whole_organization: true },
        { search_terms: "pallet" },
        { case_ids: [caseId] },
        { case_ids: [sharingMeeting] },
        { case_ids: [sharingContext] },
        { case_ids: [await sharingCase()] },
        { meeting_ids: [linked.id] },
        { meeting_ids: [unrelated.id] },
        { custodian_actor_ids: [fx.A.adminActorId] },
        { custodian_actor_ids: [fx.A.checkActorId] },
        { custodian_actor_ids: [fx.A.participantActorId] },
        { custodian_actor_ids: [fx.A.systemActorId] },
        { case_ids: [sharingContext], search_terms: "pallet", ends_on: "2000-01-01" },
      ];
      for (const scope of scopes) {
        const h = await hold(scope);
        const listed = (await applies(caseId))[h] !== undefined;
        const reaches = await actingAs(client, fx.A.admin, "ofrecord_records").tx(
          async (c) =>
            (
              await c.query<{ reaches: boolean }>(
                `WITH met AS (SELECT meeting_id AS id FROM meeting_cases WHERE case_id = $2),
                 items AS (
                   SELECT 'meeting' AS kind, id FROM met
                   UNION ALL SELECT 'transcript_segment', s.id FROM transcript_segments s WHERE s.meeting_id IN (SELECT id FROM met)
                   UNION ALL SELECT 'personal_notes', n.id FROM personal_notes n WHERE n.meeting_id IN (SELECT id FROM met)
                   UNION ALL SELECT 'unsent_text', u.id FROM unsent_texts u WHERE u.case_id = $2
                   UNION ALL SELECT 'context_item', cl.context_item_id FROM context_links cl WHERE cl.case_id = $2
                   UNION ALL SELECT 'page_revision', r.id FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.case_id = $2)
                 SELECT EXISTS (
                   SELECT 1 FROM legal_holds h, items i, material_facets(i.kind, i.id) f
                    WHERE h.id = $1
                      AND ($2 = ANY(h.case_ids) OR hold_spans_organization(h) OR h.case_ids && f.case_ids
                           OR h.meeting_ids && f.meeting_ids OR h.custodian_actor_ids && f.people)) AS reaches`,
                [h, caseId],
              )
            ).rows[0]?.reaches,
          { commit: false },
        );
        expect({ scope, listed }).toEqual({ scope, listed: reaches });
        await release(h);
      }
    });
  });

  describe("the export under a hold", () => {
    const read = (s: ReturnType<typeof as>, holdId: string, exportId = uuidv7()) =>
      s.tx(async (c: Queryable) => {
        const { rows } = await c.query<{
          kind: string;
          id: string;
          content: { content?: unknown };
        }>("SELECT kind, id, content FROM read_held_material($1, $2)", [holdId, exportId]);
        const { rows: exports } = await c.query<{ items: { id: string }[] }>(
          "SELECT items FROM hold_exports WHERE id = $1",
          [exportId],
        );
        return { rows, exports };
      });

    it("reads private notes for a records officer, and records every item first", async () => {
      const m = await meeting();
      const n = await notes(m.id, "private words");
      const h = await hold({ meeting_ids: [m.id] });
      const { rows, exports } = await read(admin(), h);
      expect(rows.map((r) => r.kind).sort()).toEqual([
        "personal_notes",
        "transcript_segment",
        "transcript_segment",
      ]);
      expect(rows.find((r) => r.id === n)?.content.content).toEqual({
        type: "doc",
        text: "private words",
      });
      expect(exports[0]?.items.map((i) => i.id).sort()).toEqual(rows.map((r) => r.id).sort());
      await release(h);
    });

    // Quality sweep (db C-2, T:T-7 case 3): held_items lacked the hold check's words-only scope.
    it("exports what a hold by words alone covers, anywhere in the Organization", async () => {
      const m = await meeting({ texts: ["Welcome.", "The pallet invoice is late."] });
      const h = await hold({ search_terms: "pallet" });
      const { rows } = await read(admin(), h);
      const ids = rows.map((r) => r.id);
      expect(ids).toContain(m.segments[1]);
      expect(ids).not.toContain(m.segments[0]);
      await release(h);
    });

    // Quality sweep (db C-19): held_items judges the one hold over its candidates in one statement,
    // and must cover exactly what the hold check covers, item by item.
    it("lists exactly what the one hold check covers, item by item, for every kind of scope", async () => {
      const caseId = project().caseId;
      const dated = await meeting({
        caseId,
        startsAt: "2026-03-15T12:00:00Z",
        texts: ["The pallet order."],
      });
      await notes(dated.id, "pallet notes");
      // Another person attended, so a hold on them covers the transcript, never the Admin's notes.
      await ok(
        admin().insert("meeting_attendees", {
          id: uuidv7(),
          meeting_id: dated.id,
          actor_id: fx.A.checkActorId,
          name: "Check",
          kind: "member",
          ...base(),
        }),
      );
      await unsent({ caseId });
      // A Case that shares the Meeting, and only the Meeting.
      const sharing = await sharingCase(dated.id);
      const scopes = [
        { whole_organization: true },
        { case_ids: [caseId] },
        { case_ids: [sharing] },
        { meeting_ids: [dated.id] },
        { custodian_actor_ids: [fx.A.checkActorId] },
        { custodian_actor_ids: [fx.A.adminActorId] },
        { search_terms: "pallet" },
        { case_ids: [caseId], search_terms: "pallet" },
        // The Meeting's day decides, never when its segments were written.
        { meeting_ids: [dated.id], starts_on: "2026-03-16" },
        { meeting_ids: [dated.id], starts_on: "2026-03-15", ends_on: "2026-03-15" },
        { whole_organization: true, ends_on: "2026-03-14" },
      ];
      for (const scope of scopes) {
        const h = await hold(scope);
        const [listed, covered] = await actingAs(client, fx.A.admin, "ofrecord_records").tx(
          async (c) => {
            const items = async (text: string) =>
              (await c.query<{ kind: string; id: string }>(text, [h])).rows.map(
                (r) => `${r.kind} ${r.id}`,
              );
            return [
              await items(
                "SELECT kind, id FROM held_items($1) WHERE kind <> 'held_copy' ORDER BY kind, id",
              ),
              await items(
                `SELECT kind, id FROM (
                   SELECT 'transcript_segment' AS kind, id FROM transcript_segments
                   UNION ALL SELECT 'personal_notes', id FROM personal_notes
                   UNION ALL SELECT 'unsent_text', id FROM unsent_texts
                   UNION ALL SELECT 'context_item', id FROM context_items
                   UNION ALL SELECT 'page_revision', id FROM page_revisions) u
                  WHERE $1 = ANY(hold_ids_covering(kind, id)) ORDER BY kind, id`,
              ),
            ];
          },
          { commit: false },
        );
        expect({ scope, listed }).toEqual({ scope, listed: covered });
        await release(h);
      }
    });

    // Quality sweep (db C-19): held_items judges each candidate with the full hold check, so the
    // largest export, a whole organization's year of transcripts, must still end within a statement.
    it("exports a whole organization's 20,000 transcript segments within the server's statement timeout", {
      timeout: 180_000,
    }, async () => {
      const m = await meeting({ texts: [] });
      await system().query(
        `INSERT INTO transcript_segments (id, meeting_id, sequence, starts_ms, ends_ms, text, speaker_label,
             speaker_source, adapter, model_name, model_version, organization_id, project_id, created_by_actor_id)
           SELECT uuidv7(), $1, n, n * 1000, n * 1000 + 900, 'Segment ' || n || ' of the year.', 'Admin',
                  'platform', 'platform', 'teams', 'webvtt', $2, $3, $4
             FROM generate_series(1, 20000) n`,
        [m.id, fx.A.id, project().id, fx.A.systemActorId],
      );
      const h = await hold({ whole_organization: true });
      try {
        const segments = await admin().tx(async (c) => {
          await c.query(`SET LOCAL statement_timeout = ${serverPoolLimits.statementTimeoutMs}`);
          const { rows } = await c.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM read_held_material($1, $2) WHERE kind = 'transcript_segment' AND (content->>'meeting_id')::uuid = $3",
            [h, uuidv7(), m.id],
          );
          return rows[0]?.n;
        });
        expect(segments).toBe(20000);
      } finally {
        await release(h);
      }
    });

    it("refuses someone who is not a records officer, and a released hold", async () => {
      const m = await meeting();
      const h = await hold({ meeting_ids: [m.id] });
      expect(
        await as(fx.B.limited.session).state("SELECT * FROM read_held_material($1, $2)", [
          h,
          uuidv7(),
        ]),
      ).toBe("42501");
      await release(h);
      expect(await admin().state("SELECT * FROM read_held_material($1, $2)", [h, uuidv7()])).toBe(
        "OFRHR",
      );
    });
  });
});
