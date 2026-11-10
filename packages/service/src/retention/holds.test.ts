import { sessionSettings } from "@ofrecord/db/session";
import { databaseUrl } from "@ofrecord/db/testing";
import type { ContextCandidate } from "@ofrecord/ports";
import { COMMENT_MAX } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordContext } from "../context/store.ts";
import { sha256Hex } from "../hash.ts";
import type { JobKind } from "../jobs/kind.ts";
import { createWorker } from "../jobs/worker.ts";
import { rows, withSession } from "../session/index.ts";
import { packageFiles } from "../testing/audit-scenario.ts";
import {
  asOwner,
  createHarness,
  type Harness,
  hasDatabase,
  isNotPermitted,
  type Person,
  readOneByOne,
  refusedWith,
} from "../testing/harness.ts";
import { disposeMaterial } from "./disposal.ts";

/**
 * Legal holds and the disposal job through the service (wave 6, slice F; ADR 0018, section 8):
 * only a records officer places, releases, and exports a hold, each audited; the export reads a
 * custodian's private notes and keeps a record of every item; and each deletion path a hold
 * reaches leaves what it covers: the disposal job, the unsent purge, a writer's overwrite, and the
 * Case mailbox's merge. The database's own tests (packages/db/src/holds.test.ts) cover each scope.
 * A released hold protects 30 days more by the database's clock, which a test cannot move, so each
 * test holds a case or meeting of its own.
 */
const DAY = 86_400_000;

type Hold = {
  id: string;
  name: string;
  reason: string;
  state: string;
  cases: { id: string; label: string; readable: boolean }[];
  custodians: { id: string; label: string }[];
  released_at: string | null;
  protection_ended_at: string | null;
  deletion_resumes_at: string | null;
  exports: { id: string; counts: Record<string, number> }[];
  search_terms: string | null;
};
type Exported = {
  export: { id: string; file_id: string };
  counts: Record<string, number>;
  download_url: string;
};
type Meeting = { id: string };

const VTT = `WEBVTT

00:00:01.000 --> 00:00:04.000
<v Rowan Reviewer>The second quote is late.</v>
`;

describe.skipIf(!hasDatabase())("legal holds and disposal", () => {
  let h: Harness;
  let projectId: string;
  let caseId: string;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    projectId = h.organization.projectId;
    caseId = (await h.submittedPurchase()).id;
  });
  afterAll(() => h?.close());
  const place = (input: Record<string, unknown>, person: Person = "admin") =>
    h.run<Hold>("place-legal-hold", person, {
      name: "Ferncliff claim",
      kind: "litigation",
      reason: "A notice of claim on 3 May.",
      ...input,
    });
  const release = (id: string) => h.run<Hold>("release-legal-hold", "admin", { legal_hold_id: id });
  const exportOf = (id: string, person: Person = "admin") =>
    h.run<Exported>("export-held-material", person, { legal_hold_id: id });

  /** A meeting on the case the reviewer attends, with an uploaded transcript. */
  async function meeting(title: string): Promise<Meeting> {
    const m = await h.run<Meeting>("create-meeting", "requester", {
      project_id: projectId,
      case_id: caseId,
      title,
      starts_at: h.clock.now().toISOString(),
      attendees: [{ actor_id: h.people.reviewer.id }],
      send_invitation: false,
    });
    await h.run("upload-transcript", "reviewer", {
      project_id: projectId,
      meeting_id: m.id,
      format: "webvtt",
      body: VTT,
    });
    return m;
  }
  const notes = (m: Meeting, text: string) =>
    h.run("save-personal-notes", "requester", {
      project_id: projectId,
      meeting_id: m.id,
      content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
      client_at: h.clock.now().toISOString(),
    });
  const segmentsOf = (m: Meeting) =>
    h
      .run<{ items: unknown[] }>("list-transcript-segments", "reviewer", {
        project_id: projectId,
        meeting_id: m.id,
      })
      .then((r) => r.items.length);
  /** Reads an export's ZIP back from storage. */
  async function zipOf(e: Exported) {
    const files = await packageFiles(h, e.export.file_id);
    const read = JSON.parse(new TextDecoder().decode(files.get("manifest.json"))) as {
      items: { kind: string; id: string; sha256: string }[];
    };
    return { ...read, entry: (path: string) => files.get(path) };
  }

  const newCase = async () => (await h.submittedPurchase()).id;

  it("lets only a records officer place, list, release, and export a hold", async () => {
    const own = await newCase();
    await expect(place({ case_ids: [own] }, "requester")).rejects.toSatisfy(isNotPermitted);
    await expect(h.run("list-legal-holds", "requester", {})).rejects.toSatisfy(isNotPermitted);
    const hold = await place({ case_ids: [own] });
    await expect(exportOf(hold.id, "requester")).rejects.toSatisfy(isNotPermitted);
    await release(hold.id);
  });

  it("stores a reason as long as a comment's (quality A-9)", async () => {
    const reason = "x".repeat(COMMENT_MAX);
    const hold = await place({ case_ids: [await newCase()], reason });
    expect(hold.reason).toBe(reason);
    await release(hold.id);
  });

  it("offers what a hold can name in every project the officer reads, newest first, in one read", async () => {
    type Choices = {
      cases: { id: string; project_id: string; number: number; title: string }[];
      meetings: { id: string; project_id: string; title: string; starts_at: string }[];
    };
    await expect(h.run("list-hold-choices", "requester", {})).rejects.toSatisfy(isNotPermitted);
    const own = await newCase();
    const held = await meeting("Hold choices visit");
    const elsewhere = (
      await h.run<{ id: string }>("create-project", "admin", { name: "Elsewhere" })
    ).id;
    const enabled = await h.enable("purchase-request", elsewhere);
    const there = await h.run<{ case: { id: string } }>("start-case", "admin", {
      project_id: elsewhere,
      process_id: enabled.process.id,
      intake_values: {
        amount: { amount: "10", currency: "USD" },
        item: "Fabrikam",
        vendor: "Fabrikam",
        reason: "Because",
      },
    });
    const choices = await h.run<Choices>("list-hold-choices", "admin", {});
    const here = choices.cases.filter((c) => c.project_id === projectId);
    expect(here[0]).toMatchObject({ id: own, title: expect.any(String) });
    expect(here.map((c) => c.number)).toEqual([...here.map((c) => c.number)].sort((a, b) => b - a));
    expect(choices.cases).toContainEqual(
      expect.objectContaining({ id: there.case.id, project_id: elsewhere, number: 1 }),
    );
    expect(choices.meetings).toContainEqual(
      expect.objectContaining({ id: held.id, project_id: projectId, title: "Hold choices visit" }),
    );
  });

  it("names what it holds as the officer reads it, and refuses what they cannot see", async () => {
    await expect(place({ case_ids: ["0190a000-0000-7000-8000-00000000dead"] })).rejects.toThrow(
      "Some of what this hold names was not found.",
    );
    const own = await newCase();
    const hold = await place({ case_ids: [own], custodian_actor_ids: [h.people.approver.id] });
    expect(hold).toMatchObject({
      state: "in_force",
      cases: [{ id: own, label: expect.stringMatching(/^Case \d+$/), readable: true }],
      custodians: [{ id: h.people.approver.id, label: expect.any(String) }],
      deletion_resumes_at: null,
    });
    expect(await h.auditDetails("legal_hold.placed", hold.id)).toEqual([
      expect.objectContaining({ kind: "litigation", case_ids: [own] }),
    ]);
    const released = await release(hold.id);
    expect(released.state).toBe("released");
    expect(
      Date.parse(released.deletion_resumes_at ?? "") - Date.parse(released.released_at ?? ""),
    ).toBe(30 * DAY);
    // Released once: a second release changes nothing and records nothing.
    expect((await release(hold.id)).released_at).toBe(released.released_at);
    expect(await h.auditDetails("legal_hold.released", hold.id)).toHaveLength(1);
  });

  it("exports a custodian's private notes for the officer alone, recording every item first", async () => {
    const m = await meeting("Risk review");
    await notes(m, "private: ask about the finance lead");
    const hold = await place({ meeting_ids: [m.id] });
    const exported = await exportOf(hold.id);
    expect(exported.counts).toMatchObject({ personal_notes: 1, transcript_segment: 1 });
    const manifest = await zipOf(exported);
    expect(manifest.items.map((i) => i.kind).sort()).toEqual([
      "personal_notes",
      "transcript_segment",
    ]);
    // Each item's file hashes to its manifest line, so a recipient can verify the export (B-1).
    for (const item of manifest.items) {
      const file = manifest.entry(`items/${item.kind}/${item.id}.json`);
      expect(file, item.kind).not.toBeNull();
      expect(sha256Hex(file as Uint8Array), item.kind).toBe(item.sha256);
    }
    expect(await h.auditDetails("legal_hold.exported", hold.id)).toEqual([
      expect.objectContaining({ export_id: exported.export.id, counts: exported.counts }),
    ]);
    const listed = (await h.run<{ items: Hold[] }>("list-legal-holds", "admin", {})).items.find(
      (x) => x.id === hold.id,
    );
    expect(listed?.exports.map((x) => x.id)).toEqual([exported.export.id]);
    await release(hold.id);
    await expect(exportOf(hold.id)).rejects.toSatisfy(refusedWith("hold-released"));
  });

  it("reserves an export's place before storing it, so bytes a dying request stored are swept, never orphaned", async () => {
    const m = await meeting("Orphan check");
    const hold = await place({ meeting_ids: [m.id] });
    const storage = h.ports.storage;
    const put = storage.put.bind(storage);
    const before = new Set(storage.objects.keys());
    // The request stores the ZIP, then its transaction is lost before it commits.
    storage.put = async (...args: Parameters<typeof put>) => {
      await put(...args);
      throw new Error("The process died.");
    };
    try {
      await expect(exportOf(hold.id)).rejects.toThrow();
    } finally {
      storage.put = put;
    }
    const left = [...storage.objects.keys()].filter((k) => !before.has(k));
    expect(left).toHaveLength(1);
    const key = left[0] ?? "";
    const [reservation] = await h.sql("system", (tx) =>
      rows<{ confirmed_at: Date | null }>(
        tx,
        sql`SELECT confirmed_at FROM pending_uploads WHERE storage_key = ${key}`,
      ),
    );
    expect(reservation).toEqual({ confirmed_at: null });
    // Once the reservation lapses, the sweep deletes the bytes.
    await asOwner(
      h,
      ["pending_uploads"],
      sql.raw(`ALTER TABLE pending_uploads DISABLE TRIGGER USER;
        UPDATE pending_uploads SET expires_at = now() - interval '1 minute' WHERE storage_key = '${key}';
        ALTER TABLE pending_uploads ENABLE TRIGGER USER`),
    );
    await h.worker.maintenance();
    expect(storage.objects.has(key)).toBe(false);
    await release(hold.id);
  });

  it("keeps a held writer's notes' earlier words when a save removes most of them", async () => {
    const m = await meeting("Budget call");
    await notes(m, "asked about the second quote and the new finance lead, and the audit finding");
    const hold = await place({ meeting_ids: [m.id] });
    h.clock.advance(1000);
    await notes(m, "");
    const exported = await exportOf(hold.id);
    expect(exported.counts.held_copy).toBe(1);
    await release(hold.id);
  });

  it("keeps a held context item's words when the Case mailbox's merge changes them", async () => {
    const own = await newCase();
    const candidate = (text: string): ContextCandidate => ({
      kind: "mail_thread",
      externalId: "<held@mail.example>",
      url: "https://outlook.example/mail/id/held",
      title: "Certificate",
      text,
      author: { name: "Dana Pike", address: "dana@cedarpike.example" },
      occurredAt: new Date(h.clock.now()),
      outside: true,
    });
    const write = (text: string) =>
      h.inContext("admin", (ctx) =>
        recordContext(
          ctx,
          {
            projectId,
            caseIds: [own],
            source: "outlook",
            kinds: ["mail_thread"],
            connector: "outlook",
            account: "cases@example.com",
            link: { by: "rule", rule: "Sent to the case mailbox" },
            visibility: "case",
          },
          [candidate(text)],
        ),
      );
    await write("Attached is our certificate.");
    const hold = await place({ case_ids: [own] });
    await write("Replaced.");
    const exported = await exportOf(hold.id);
    expect(exported.counts.held_copy).toBeGreaterThanOrEqual(1);
    await release(hold.id);
  });

  it("passes a held unsent text over in the maintenance purge, and purges the rest", async () => {
    const held = await newCase();
    const free = await newCase();
    const old = new Date(Date.now() - 31 * DAY);
    const insert = (on: string) =>
      h.sql("requester", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`INSERT INTO unsent_texts (id, organization_id, actor_id, project_id, case_id, place, body, client_at, updated_at, created_by_actor_id)
              VALUES (gen_random_uuid(), ${h.organization.organizationId}, ${h.people.requester.id}, ${projectId}, ${on},
                'comment', 'Typed and not sent.', ${old}, ${old}, ${h.people.requester.id}) RETURNING id`,
        ),
      );
    const [kept] = await insert(held);
    const [gone] = await insert(free);
    await place({ case_ids: [held] });
    await h.worker.maintenance();
    const left = await h.sql("requester", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM unsent_texts WHERE id IN (${kept?.id}, ${gone?.id})`,
      ),
    );
    expect(left).toEqual([{ id: kept?.id }]);
  });

  const held = (kind: string, id: string) =>
    h
      .sql("requester", (tx) =>
        rows<{ held: boolean }>(tx, sql`SELECT material_held(${kind}, ${id}) AS held`),
      )
      .then((r) => r[0]?.held);
  const notesId = (m: Meeting) =>
    h
      .sql("requester", (tx) =>
        rows<{ id: string }>(tx, sql`SELECT id FROM personal_notes WHERE meeting_id = ${m.id}`),
      )
      .then((r) => r[0]?.id as string);

  it("holds the whole organization, every person's private notes too, audited as such", async () => {
    const m = await meeting("Board review");
    await notes(m, "private: the vote count");
    const hold = await place({ whole_organization: true });
    expect(hold).toMatchObject({ whole_organization: true, cases: [], custodians: [] });
    expect(await h.auditDetails("legal_hold.placed", hold.id)).toEqual([
      expect.objectContaining({ whole_organization: true }),
    ]);
    expect(await held("personal_notes", await notesId(m))).toBe(true);
    expect((await exportOf(hold.id)).counts.personal_notes).toBeGreaterThanOrEqual(1);
    await release(hold.id);
    await h.run("end-hold-protection", "admin", { legal_hold_id: hold.id });
  });

  it("holds by words as a standing query: what matches now and what matches later, nothing else", async () => {
    const hold = await place({ search_terms: "zebra crossing" });
    expect(hold).toMatchObject({ search_terms: "zebra crossing", whole_organization: false });
    const m = await meeting("Plain call");
    await notes(m, "the zebra crossing on Main Street");
    // Notes written after the hold was placed match its words, and are held.
    expect(await held("personal_notes", await notesId(m))).toBe(true);
    // The transcript's lines have none of the words, so the hold does not cover them.
    const [line] = await h.sql("reviewer", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM transcript_segments WHERE meeting_id = ${m.id} LIMIT 1`,
      ),
    );
    expect(await held("transcript_segment", line?.id as string)).toBe(false);
    // Words and a case together hold only what is on the case and matches.
    const other = await meeting("Other call");
    await notes(other, "a zebra crossing again");
    const both = await place({ search_terms: "zebra", case_ids: [await newCase()] });
    expect(both.search_terms).toBe("zebra");
    await release(hold.id);
    await h.run("end-hold-protection", "admin", { legal_hold_id: hold.id });
    expect(await held("personal_notes", await notesId(other))).toBe(false);
    await release(both.id);
    await h.run("end-hold-protection", "admin", { legal_hold_id: both.id });
  });

  it("reactivates a released hold, audited, and it holds again", async () => {
    const m = await meeting("Follow-up");
    const hold = await place({ meeting_ids: [m.id] });
    await release(hold.id);
    await h.run("end-hold-protection", "admin", { legal_hold_id: hold.id });
    expect(await held("meeting", m.id)).toBe(false);
    await expect(
      h.run("reactivate-legal-hold", "requester", { legal_hold_id: hold.id }),
    ).rejects.toSatisfy(isNotPermitted);
    const again = await h.run<Hold>("reactivate-legal-hold", "admin", { legal_hold_id: hold.id });
    expect(again).toMatchObject({
      state: "in_force",
      released_at: null,
      protection_ended_at: null,
    });
    expect(await held("meeting", m.id)).toBe(true);
    expect(await h.auditDetails("legal_hold.reactivated", hold.id)).toHaveLength(1);
    // In force already: answered as it is, recorded once.
    await h.run("reactivate-legal-hold", "admin", { legal_hold_id: hold.id });
    expect(await h.auditDetails("legal_hold.reactivated", hold.id)).toHaveLength(1);
    await release(hold.id);
    await h.run("end-hold-protection", "admin", { legal_hold_id: hold.id });
  });

  it("ends a released hold's 30 days early for a records officer alone, audited", async () => {
    const m = await meeting("Closing call");
    const hold = await place({ meeting_ids: [m.id] });
    const end = (person: Person) =>
      h.run<Hold>("end-hold-protection", person, { legal_hold_id: hold.id });
    await expect(end("admin")).rejects.toSatisfy(refusedWith("hold-in-force"));
    await release(hold.id);
    expect(await held("meeting", m.id)).toBe(true);
    await expect(end("requester")).rejects.toSatisfy(isNotPermitted);
    const ended = await end("admin");
    expect(ended.protection_ended_at).not.toBeNull();
    expect(ended.deletion_resumes_at).toBe(ended.protection_ended_at);
    expect(await held("meeting", m.id)).toBe(false);
    expect(await end("admin")).toMatchObject({ protection_ended_at: ended.protection_ended_at });
    expect(await h.auditDetails("legal_hold.protection_ended", hold.id)).toHaveLength(1);
  });

  it("dates a release by the database's clock, which judges the hold, whatever the server's says (F11)", async () => {
    const m = await meeting("Clock check");
    const hold = await place({ meeting_ids: [m.id] });
    const was = h.clock.now();
    // The server's clock 40 days behind the database's, as the dev clock control can set it.
    h.clock.set(new Date(was.getTime() - 40 * DAY));
    try {
      const released = await release(hold.id);
      const [db] = await h.sql("admin", (tx) => rows<{ now: Date }>(tx, sql`SELECT now() AS now`));
      const resumes = new Date(released.deletion_resumes_at as string).getTime();
      // Thirty days from the database's now, as the hold check counts them, and still protecting.
      expect(Math.abs(resumes - (db?.now.getTime() ?? 0) - 30 * DAY)).toBeLessThan(60_000);
      expect(released.state).toBe("released");
      expect(await held("meeting", m.id)).toBe(true);
    } finally {
      h.clock.set(was);
    }
    await h.run("end-hold-protection", "admin", { legal_hold_id: hold.id });
  });

  it("lists holds without sending a query on its transaction's client while another runs (F2), one row a page", async () => {
    const m = await meeting("Queue check");
    const hold = await place({ meeting_ids: [m.id] });
    const second = await place({ meeting_ids: [m.id] });
    const listed = await h.run<{ items: Hold[] }>("list-legal-holds", "admin", {});
    expect(listed.items.some((x) => x.id === hold.id)).toBe(true);
    // Newest first, one row a page (quality schemas A-16).
    const read = await readOneByOne<Hold>(h, "list-legal-holds", "admin");
    expect(read.pages).toBeGreaterThan(1);
    expect(read.byOne).toEqual(read.whole);
    expect(read.whole.slice(0, 2).map((x) => x.id)).toEqual([second.id, hold.id]);
    await release(second.id);
    await h.run("end-hold-protection", "admin", { legal_hold_id: second.id });
    // The setup file fails any test that sent one (packages/db/src/testing/one-query.ts).
    await release(hold.id);
    await h.run("end-hold-protection", "admin", { legal_hold_id: hold.id });
  });

  describe("the disposal job", () => {
    // Only this Organization's disposal job: a month on, the hourly summary chain is 744 slots
    // behind, none of it these tests' subject. Each test here leaves that chain further behind, so a
    // later test in this file that calls `h.drain()` first sets the clock back or drains its own kinds.
    const disposer = () =>
      createWorker({
        ...h.deps,
        id: "disposer",
        kinds: { [disposeMaterial.name]: disposeMaterial },
        organizations: [h.organization.organizationId],
      });

    it("removes an unadded transcript 30 days after its meeting, recording ids and hashes, and nothing held", async () => {
      const free = await meeting("Kickoff");
      const held = await meeting("Site visit");
      const hold = await place({ meeting_ids: [held.id] });
      h.clock.advance(31 * DAY);
      await h.worker.maintenance();
      await h.drain(disposer());
      expect(await segmentsOf(free)).toBe(0);
      expect(await segmentsOf(held)).toBe(1);
      const [disposed] = await h.auditDetails<{
        retention_class: string;
        count: number;
        citation: string;
      }>("retention.disposed", free.id);
      expect(disposed).toMatchObject({
        retention_class: "intermediary_transcript",
        count: 1,
        citation: "GRS 5.2, item 020 (intermediary records)",
      });
      expect(await h.auditDetails("retention.disposed", held.id)).toEqual([]);
      // Once a day: maintenance later the same day queues nothing more.
      await h.worker.maintenance();
      await h.drain(disposer());
      expect(await h.auditDetails("retention.disposed", free.id)).toHaveLength(1);
      await release(hold.id);
    });

    it("removes each meeting's in a transaction of its own, so one that fails keeps no other back (F12)", async () => {
      const first = await meeting("Planning");
      h.clock.advance(60_000);
      const stuck = await meeting("Budget review");
      h.clock.advance(31 * DAY);
      // Another session holds the second meeting's segments past the lock timeout.
      const blocker = new Client({ connectionString: databaseUrl() });
      await blocker.connect();
      try {
        // It idles in its transaction on purpose, longer than the clone's limit for a runaway on a slow runner.
        await blocker.query("SET idle_in_transaction_session_timeout = 0");
        await blocker.query("BEGIN");
        await blocker.query("SET LOCAL ROLE ofrecord_records");
        const settings = sessionSettings({
          actorId: h.people.admin.id,
          organizationId: h.organization.organizationId,
        });
        for (const [name, value] of settings)
          await blocker.query("SELECT set_config($1, $2, true)", [name, value]);
        await blocker.query("SELECT id FROM transcript_segments WHERE meeting_id = $1 FOR UPDATE", [
          stuck.id,
        ]);
        await h.worker.maintenance();
        await h.drain(disposer());
        expect(await segmentsOf(first)).toBe(0);
        expect(await segmentsOf(stuck)).toBe(1);
      } finally {
        await blocker.query("ROLLBACK").catch(() => undefined);
        await blocker.end();
      }
    });

    // Quality sweep (service B-7): the job opened a transaction for every Meeting ever held.
    it("opens a transaction only for a meeting with something to remove", async () => {
      const idle: Meeting[] = [];
      for (const title of ["Standup", "Retro", "Office hours"])
        idle.push(
          await h.run<Meeting>("create-meeting", "requester", {
            project_id: projectId,
            case_id: caseId,
            title,
            starts_at: h.clock.now().toISOString(),
            attendees: [{ actor_id: h.people.reviewer.id }],
            send_invitation: false,
          }),
        );
      const due = await meeting("Vendor call");
      h.clock.advance(31 * DAY);
      let opened = 0;
      const { perform } = disposeMaterial;
      if (!perform) throw new Error("The disposal job opens its own transactions.");
      // The job as it is, counting the transactions it opens.
      const counted: JobKind = {
        ...disposeMaterial,
        handler: undefined,
        perform: (job, worker) =>
          perform(job, {
            ...worker,
            transaction: (fn, channel) => {
              opened += 1;
              return worker.transaction(fn, channel);
            },
          }),
      };
      await h.worker.maintenance();
      await h.drain(
        createWorker({
          ...h.deps,
          id: "disposer",
          kinds: { [disposeMaterial.name]: counted },
          organizations: [h.organization.organizationId],
        }),
      );
      expect(await segmentsOf(due)).toBe(0);
      // The Admin reads every meeting of the organization.
      const [all] = await h.inContext("admin", (ctx) =>
        rows<{ n: number }>(ctx.tx, sql`SELECT count(*)::int AS n FROM meetings`),
      );
      // One to list the due meetings, then one each, never one for a meeting with nothing to remove.
      expect(opened).toBeGreaterThan(1);
      expect(opened - 1).toBeLessThanOrEqual((all?.n ?? 0) - idle.length);
    });

    it("prints the case's holds and removed transcripts in its Audit package", async () => {
      const bundle = await h.inContext("admin", (ctx) =>
        ctx.tx.execute(sql`SELECT case_retention(${caseId}, now() + interval '400 days') AS r`),
      );
      const r = (bundle.rows[0] as { r: { holds: unknown[]; disposals: unknown[] } }).r;
      expect(r.holds.length).toBeGreaterThan(0);
      expect(r.disposals.length).toBeGreaterThan(0);
    });
  });

  it("marks an organization set up by a .gov or .mil administrator as a government body", async () => {
    const created = await h.service.createOrganization({
      name: "County records",
      slug: `county-${crypto.randomUUID().slice(0, 8)}`,
      admin: { email: "clerk@county.gov", displayName: "Casey Clerk" },
    });
    const [row] = await withSession(h.db, { worker: true }, (tx) =>
      rows<{ government_entity: boolean }>(
        tx,
        sql`SELECT government_entity FROM organization_settings WHERE organization_id = ${created.organizationId}`,
      ),
    );
    expect(row?.government_entity).toBe(true);
  });
});
