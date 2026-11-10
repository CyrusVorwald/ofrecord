import { type PlatformEventKind, PortError } from "@ofrecord/ports";
import {
  memoryCalendarFixture,
  memoryContextSearch,
  memoryPlatformFixture,
  memoryPlatformPost,
} from "@ofrecord/ports/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  type Person,
  readOneByOne,
  refusedWith,
} from "../testing/harness.ts";

/**
 * A case's meetings (wave 6, slice C; ADR 0018, sections 2, 4, 6, 7, and 9): a Teams meeting
 * linked and its transcript fetched by the System, an uploaded transcript, Your notes, the
 * invitation's notice, and a person's calendar. Microsoft is the in-memory platform; no tenant.
 */
const TENANT = "00000000-0000-4000-8000-0000000000bb";
const BLOCKED = "7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928";
const ORGANIZER = "1f0c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5";
const REVIEWER_ID = "2a1b0c9d-8e7f-4a6b-9c5d-4e3f2a1b0c9d";
const HOUR = 3_600_000;
/** Invited from the Teams client to the client-made meeting, which Graph lists no attendee of. */
const CLIENT_MADE = "19:meeting_Q2xpZW50TWFkZQ@thread.v2";
const STRANGER = "7a7a7a7a-0000-4000-8000-000000000007";

/**
 * `person`'s Microsoft account connected, as finishConnect stores it, Entra's object id `subject`:
 * what link-meeting proves the organizer or an invitee by (service E-1).
 */
const connectMicrosoft = (h: Harness, person: Person, subject: string, tenant = TENANT) =>
  h.sql(person, (tx) =>
    tx.execute(
      sql`INSERT INTO account_connections (id, organization_id, actor_id, provider, purpose, account,
            token_sealed, scopes, state_nonce, subject, tenant_id, created_by_actor_id)
          VALUES (gen_random_uuid(), ${h.organization.organizationId}, ${h.people[person].id}, 'microsoft',
            'context', ${h.people[person].email}, 'sealed', '{}', gen_random_uuid()::text, ${subject}, ${tenant}, ${h.people[person].id})`,
    ),
  );

/** Ends the person's Microsoft connections, as a disconnect does. */
const endMicrosoft = (h: Harness, person: Person) =>
  h.sql(person, (tx) =>
    tx.execute(
      sql`UPDATE account_connections SET revoked_at = now(), token_sealed = NULL
           WHERE actor_id = ${h.people[person].id} AND revoked_at IS NULL`,
    ),
  );

const joinUrl = (tenant: string, thread: string) =>
  `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(thread).replace(/%[0-9A-F]{2}/g, (e) => e.toLowerCase())}/0?context=${encodeURIComponent(JSON.stringify({ Tid: tenant, Oid: ORGANIZER }))}`;

const VTT = `WEBVTT

00:00:01.000 --> 00:00:04.000
<v Rowan Reviewer>Thanks for joining. This meeting is transcribed.</v>

00:00:05.000 --> 00:00:07.500
<v Ana Ruiz>We will send the second quote.</v>
`;

type Meeting = {
  id: string;
  title: string;
  source: string;
  platform_state: string | null;
  capture_state: string;
  attendees: { id: string; actor_id: string | null; name: string; kind: string }[];
  consent_events: { kind: string; detail: Record<string, unknown> }[];
};
type Segment = {
  text: string;
  speaker_label: string | null;
  speaker_source: string;
  speaker_actor_id: string | null;
  starts_ms: number;
  model: { adapter: string; name: string; version: string };
};

function platformFor(when: () => Date) {
  const at = (h: number) => new Date(when().getTime() + h * HOUR).toISOString();
  const meeting = (
    tenantId: string,
    threadId: string,
    title: string,
    guest?: { platformId: string; name: string; email: string; organizer: boolean },
  ) => ({
    tenantId,
    organizerId: ORGANIZER,
    threadId,
    meeting: {
      title,
      startsAt: at(-2),
      endsAt: at(-1),
      participants: [
        {
          platformId: ORGANIZER,
          name: "Riley Requester",
          email: "requester@example.com",
          organizer: true,
        },
        {
          platformId: REVIEWER_ID,
          name: guest ? "R. Reviewer" : "Rowan Reviewer",
          email: "reviewer@example.com",
          organizer: false,
        },
        guest ?? {
          platformId: "3c3c3c3c-0000-4000-8000-000000000003",
          name: "Ana Ruiz",
          email: "ana@ferncliff.org",
          organizer: false,
        },
      ],
    },
    transcripts: [],
  });
  return memoryPlatformFixture({
    meetings: [
      meeting(TENANT, "19:meeting_UmlzayBSZXZpZXc@thread.v2", "Risk review with Ferncliff"),
      meeting(TENANT, "19:meeting_S2lja29mZldpdGg@thread.v2", "Kickoff"),
      meeting(TENANT, "19:meeting_UmVuZXdTb29u@thread.v2", "Budget check-in"),
      meeting(TENANT, "19:meeting_T25lUmVuZXdhbA@thread.v2", "Renewal check"),
      meeting(BLOCKED, "19:meeting_QmxvY2tlZEJ5@thread.v2", "Monitoring visit"),
      {
        tenantId: TENANT,
        organizerId: ORGANIZER,
        threadId: CLIENT_MADE,
        meeting: {
          title: "Made in the Teams client",
          startsAt: at(-2),
          endsAt: at(-1),
          participants: [
            {
              platformId: ORGANIZER,
              name: "Riley Requester",
              email: "requester@example.com",
              organizer: true,
            },
          ],
        },
        invitees: [REVIEWER_ID],
        transcripts: [],
      },
      // A guest whose label is a Member's name, the Member labelled otherwise (service E-10).
      meeting(TENANT, "19:meeting_R3Vlc3ROYW1lZA@thread.v2", "Namesake", {
        platformId: "4d4d4d4d-0000-4000-8000-000000000004",
        name: "Rowan Reviewer",
        email: "guest@ferncliff.org",
        organizer: false,
      }),
    ],
    blocked: [BLOCKED],
  });
}

describe.skipIf(!hasDatabase())("a case's meetings", () => {
  let h: Harness;
  let platform: ReturnType<typeof platformFor>;
  let calendar: ReturnType<typeof memoryCalendarFixture>;
  let caseId: string;
  let projectId: string;
  beforeAll(async () => {
    let clockNow = () => new Date();
    platform = platformFor(() => clockNow());
    calendar = memoryCalendarFixture("microsoft", "requester@example.com", []);
    h = await createHarness({
      meetingPlatforms: { teams: platform.port },
      calendars: { microsoft: calendar.port },
    });
    clockNow = () => h.clock.now();
    await h.installPurchaseRequest();
    caseId = (await h.submittedPurchase()).id;
    projectId = h.organization.projectId;
    await connectMicrosoft(h, "requester", ORGANIZER);
    await h.claimMicrosoftTenant(TENANT);
  });
  afterAll(async () => {
    await h?.close();
  });

  const inCase = {
    get project_id() {
      return projectId;
    },
    get case_id() {
      return caseId;
    },
  };
  const link = (person: Person, url: string) =>
    h.run<Meeting>("link-meeting", person, {
      project_id: projectId,
      case_id: caseId,
      join_url: url,
    });
  const on = (m: { id: string }) => ({ project_id: projectId, meeting_id: m.id });
  const segments = (person: Person, m: { id: string }) =>
    h.run<{ items: Segment[] }>("list-transcript-segments", person, on(m));

  it("links a Teams meeting in the organization's own tenant alone, once per case, its invited members its attendees", async () => {
    await expect(
      link("requester", joinUrl(BLOCKED, "19:meeting_UmlzayBSZXZpZXc@thread.v2")),
    ).rejects.toThrow("This meeting belongs to another Microsoft tenant");
    await expect(link("requester", "https://teams.microsoft.com/meet/123?p=x")).rejects.toThrow(
      "That is a short Teams link.",
    );
    const m = await link("requester", joinUrl(TENANT, "19:meeting_UmlzayBSZXZpZXc@thread.v2"));
    expect(m).toMatchObject({
      title: "Risk review with Ferncliff",
      source: "teams",
      platform_state: "waiting",
      capture_state: "scheduled",
    });
    expect(m.attendees.map((a) => [a.name, a.kind])).toEqual([
      ["Riley Requester", "member"],
      ["Rowan Reviewer", "member"],
      ["Ana Ruiz", "outside"],
    ]);
    // The same meeting pasted with its escapes in capitals is the meeting already linked.
    const again = await link(
      "reviewer",
      joinUrl(TENANT, "19:meeting_UmlzayBSZXZpZXc@thread.v2").replace(/%[0-9a-f]{2}/g, (e) =>
        e.toUpperCase(),
      ),
    );
    expect(again.id).toBe(m.id);
    await expect(
      link("requester", joinUrl(BLOCKED, "19:meeting_QmxvY2tlZEJ5@thread.v2")),
    ).rejects.toSatisfy(refusedWith("teams-other-tenant"));
    await expect(
      link("requester", joinUrl(TENANT, "19:meeting_Tm9uZUF0QWxs@thread.v2")),
    ).rejects.toSatisfy(refusedWith("teams-meeting-not-found"));
    expect(await h.auditDetails("meeting.linked", m.id)).toEqual([
      expect.objectContaining({ platform: "teams", attendees: 3 }),
    ]);
    // The organizer is proven by their own account: Teams is not asked who was invited.
    expect(platform.calls.filter((c) => c.startsWith("invited"))).toEqual([]);
  });

  it("says Teams' refusals in the product's words, and that a deployment without Teams cannot link", async () => {
    const url = joinUrl(TENANT, "19:meeting_T25lUmVuZXdhbA@thread.v2");
    const resolve = vi.spyOn(platform.port, "resolve");
    onTestFinished(() => resolve.mockRestore());
    resolve.mockRejectedValueOnce(new PortError("not_consented", "Not consented."));
    await expect(link("requester", url)).rejects.toSatisfy(refusedWith("teams-not-consented"));
    resolve.mockRejectedValueOnce(new PortError("blocked_by_policy", "Blocked by policy."));
    await expect(link("requester", url)).rejects.toSatisfy(refusedWith("teams-blocked-by-policy"));
    delete h.deps.ports.meetingPlatforms;
    onTestFinished(() => {
      h.deps.ports.meetingPlatforms = { teams: platform.port };
    });
    await expect(link("requester", url)).rejects.toSatisfy(refusedWith("platform-unavailable"));
  });

  it("asks Teams once the meeting ends, every quarter hour, and writes its transcript as the System, speakers mapped to members", async () => {
    const [m] = (
      await h.run<{ items: Meeting[] }>("list-meetings", "requester", { ...inCase })
    ).items.filter((x) => x.source === "teams");
    if (!m) throw new Error("linked above");
    await h.drain();
    expect(platform.calls.filter((c) => c.startsWith("transcripts"))).toHaveLength(1);
    expect((await h.run<Meeting>("get-meeting", "requester", on(m))).platform_state).toBe(
      "waiting",
    );
    platform.transcribe("19:meeting_UmlzayBSZXZpZXc@thread.v2", VTT);
    h.clock.advance(16 * 60_000);
    await h.drain();
    expect((await h.run<Meeting>("get-meeting", "requester", on(m))).platform_state).toBe(
      "fetched",
    );
    const read = (await segments("requester", m)).items;
    expect(
      read.map((s) => [s.speaker_label, s.speaker_source, s.speaker_actor_id, s.model.name]),
    ).toEqual([
      ["Rowan Reviewer", "platform", h.people.reviewer.id, "teams"],
      ["Ana Ruiz", "platform", null, "teams"],
    ]);
    // A member who did not attend reads none of it (ADR 0018, section 7).
    const outsider = await segments("approver", m).catch((e: unknown) =>
      isNotFound(e) ? null : Promise.reject(e),
    );
    expect(outsider?.items ?? []).toEqual([]);
    expect(
      (await h.run<{ items: unknown[] }>("list-platform-summaries", "requester", on(m))).items,
    ).toEqual([]);
    expect(await h.auditDetails("meeting.transcript_fetched", m.id)).toEqual([
      expect.objectContaining({ segments: 2, speakers_withheld: false }),
    ]);
    // Asked again later, a fetched meeting is left alone.
    h.clock.advance(HOUR);
    await h.drain();
    expect((await segments("requester", m)).items).toHaveLength(2);
  });

  it("credits a speaker by Teams' identity alone, never a guest by a Member's name (service E-10)", async () => {
    const thread = "19:meeting_R3Vlc3ROYW1lZA@thread.v2";
    const m = await link("requester", joinUrl(TENANT, thread));
    platform.transcribe(thread, VTT);
    await h.drain();
    h.clock.advance(16 * 60_000);
    await h.drain();
    const read = (await segments("requester", m)).items;
    expect(read.map((s) => [s.speaker_label, s.speaker_actor_id])).toEqual([
      ["Rowan Reviewer", null],
      ["Ana Ruiz", null],
    ]);
  });

  it("subscribes where the deployment takes notifications, and a forged notification changes nothing", async () => {
    const m = await link("requester", joinUrl(TENANT, "19:meeting_S2lja29mZldpdGg@thread.v2"));
    await h.drain();
    expect(platform.subscriptions.size).toBeGreaterThan(0);
    const post = (body: string, query = "") =>
      h.service.meetingPlatforms.teamsNotification(
        h.organization.organizationId,
        memoryPlatformPost(body, query),
      );
    // The adapter's answer to the platform's challenge is sent as it built it.
    const challenged = await post("", "?challenge=hello%20there");
    expect(challenged.status).toBe(200);
    expect(await challenged.text()).toBe("hello there");
    const [subscription] = [...platform.subscriptions.keys()].slice(-1);
    const forged = JSON.stringify({
      events: [{ subscriptionId: subscription, secret: "guess", kind: "transcript_ready" }],
    });
    expect((await post(forged)).status).toBe(202);
    // A second guess within the hour is refused as the first, and audited no more (service E-2).
    expect((await post(forged)).status).toBe(202);
    expect(await h.auditDetails("meeting.notification_refused", m.id)).toEqual([
      expect.objectContaining({ event: "transcript_ready" }),
    ]);
    expect(
      (
        await h.service.meetingPlatforms.teamsNotification(
          "00000000-0000-4000-8000-000000000999",
          memoryPlatformPost(forged),
        )
      ).status,
    ).toBe(404);
    platform.transcribe("19:meeting_S2lja29mZldpdGg@thread.v2", VTT);
    expect((await post(platform.notification("19:meeting_S2lja29mZldpdGg@thread.v2"))).status).toBe(
      202,
    );
    await h.drain();
    expect((await h.run<Meeting>("get-meeting", "requester", on(m))).platform_state).toBe(
      "fetched",
    );
  });

  it("writes nothing for events that name no subscription, and answers 429 past 100 refused a minute (service E-2)", async () => {
    const refusedRows = () =>
      h.sql("admin", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM audit_events WHERE kind = 'meeting.notification_refused'`,
        ),
      );
    const before = (await refusedRows()).length;
    const post = (body: string) =>
      h.service.meetingPlatforms.teamsNotification(
        h.organization.organizationId,
        memoryPlatformPost(body),
      );
    const made = JSON.stringify({
      events: Array.from({ length: 150 }, (_, i) => ({
        subscriptionId: `made-up-${i}`,
        secret: "guess",
        kind: "transcript_ready",
      })),
    });
    expect((await post(made)).status).toBe(202);
    expect(await refusedRows()).toHaveLength(before);
    expect((await post(made)).status).toBe(429);
    h.clock.advance(61_000);
    expect((await post(JSON.stringify({ events: [] }))).status).toBe(202);
  });

  it("renews a subscription the platform says will lapse, and subscribes again to one it ended", async () => {
    const thread = "19:meeting_UmVuZXdTb29u@thread.v2";
    const m = await link("requester", joinUrl(TENANT, thread));
    await h.drain();
    const [first] = [...platform.subscriptions.entries()].filter(
      ([, s]) => s.meetingId === `meeting:${TENANT}:${thread}`,
    );
    if (!first) throw new Error("The meeting was not subscribed.");
    const [id, held] = first;
    const notify = (kind: PlatformEventKind) =>
      h.service.meetingPlatforms.teamsNotification(
        h.organization.organizationId,
        memoryPlatformPost(platform.notification(thread, kind)),
      );
    const later = new Date(h.clock.now().getTime() + 60_000);
    held.expiresAt = later;
    expect((await notify("renew_soon")).status).toBe(202);
    await h.drain();
    expect(platform.subscriptions.get(id)?.expiresAt.getTime()).toBeGreaterThan(later.getTime());
    expect((await notify("ended")).status).toBe(202);
    platform.subscriptions.delete(id);
    await h.drain();
    // The removed one is ended at once, so the meeting holds one live subscription (service E-3).
    const live = await h.sql("system", (tx) =>
      rows<{ subscription_id: string }>(
        tx,
        sql`SELECT subscription_id FROM platform_subscriptions WHERE meeting_id = ${m.id} AND ended_at IS NULL`,
      ),
    );
    expect(live.map((s) => s.subscription_id)).not.toContain(id);
    expect(live).toHaveLength(1);
    const now = [...platform.subscriptions.values()].filter(
      (s) => s.meetingId === `meeting:${TENANT}:${thread}`,
    );
    expect(now).toHaveLength(1);
    expect((await h.run<Meeting>("get-meeting", "requester", on(m))).platform_state).toBe(
      "waiting",
    );
  });

  it("keeps one renewal per subscription, brought forward by each notice that it will lapse", async () => {
    // Runtime audit R1-11: each notice queued a renewal keyed by its instant, a chain that never merged.
    const thread = "19:meeting_T25lUmVuZXdhbA@thread.v2";
    const m = await link("requester", joinUrl(TENANT, thread));
    await h.drain();
    const notify = () =>
      h.service.meetingPlatforms.teamsNotification(
        h.organization.organizationId,
        memoryPlatformPost(platform.notification(thread, "renew_soon")),
      );
    expect((await notify()).status).toBe(202);
    h.clock.advance(1_000);
    expect((await notify()).status).toBe(202);
    const pending = await h.sql("system", (tx) =>
      rows<{ run_at: Date }>(
        tx,
        sql`SELECT j.run_at FROM jobs j JOIN platform_subscriptions s ON s.id::text = j.payload->>'subscription'
             WHERE s.meeting_id = ${m.id} AND j.kind = 'teams-subscription-renew' AND j.completed_at IS NULL`,
      ),
    );
    expect(pending).toHaveLength(1);
    expect(pending[0]?.run_at.getTime()).toBeLessThanOrEqual(h.clock.now().getTime());
  });

  it("queues one ask of Teams for a run of notices that a transcript is made (service E-3)", async () => {
    const thread = "19:meeting_T25lUmVuZXdhbA@thread.v2";
    // Linked by the renewal case when it ran first; a link already on the case answers it.
    await link("requester", joinUrl(TENANT, thread));
    const notify = () =>
      h.service.meetingPlatforms.teamsNotification(
        h.organization.organizationId,
        memoryPlatformPost(platform.notification(thread, "transcript_ready")),
      );
    for (let n = 0; n < 3; n++) {
      expect((await notify()).status).toBe(202);
      h.clock.advance(1_000);
    }
    const pending = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT j.id FROM jobs j JOIN meetings m ON m.id::text = j.payload->>'meeting_id'
             WHERE m.platform_meeting->>'online_meeting_id' = ${`meeting:${TENANT}:${thread}`}
               AND j.kind = 'teams-transcript' AND j.completed_at IS NULL AND j.run_at <= ${h.clock.now()}`,
      ),
    );
    expect(pending).toHaveLength(1);
  });

  it("uploads a WebVTT transcript as a meeting's, by an attendee, once, each speaker not confirmed", async () => {
    const m = await h.run<Meeting>("create-meeting", "requester", {
      ...inCase,
      title: "Site visit debrief",
      starts_at: h.clock.now().toISOString(),
      attendees: [{ actor_id: h.people.reviewer.id }],
      send_invitation: false,
    });
    const upload = (person: Person, body: string) =>
      h.run<Meeting>("upload-transcript", person, { ...on(m), format: "webvtt", body });
    await expect(upload("approver", VTT)).rejects.toSatisfy(
      (e) => refusedWith("not-attendee")(e) || isNotFound(e),
    );
    await expect(upload("reviewer", "not a transcript")).rejects.toThrow(
      "This file is not a WebVTT transcript.",
    );
    const done = await upload("reviewer", VTT);
    expect(done).toMatchObject({ source: "upload", capture_state: "ended" });
    const read = (await segments("requester", m)).items;
    expect(
      read.map((s) => [s.speaker_label, s.speaker_source, s.model.name, s.model.adapter]),
    ).toEqual([
      ["Rowan Reviewer", "platform", "upload", "platform"],
      ["Ana Ruiz", "platform", "upload", "platform"],
    ]);
    await expect(upload("requester", VTT)).rejects.toSatisfy(refusedWith("transcript-present"));
    expect(await h.auditDetails("meeting.transcript_uploaded", m.id)).toEqual([
      expect.objectContaining({ segments: 2 }),
    ]);
  });

  // Two people may start speaking at once; a transcript with no channels keeps both lines
  // (service E-13, dropped: treating a missing channel as equal would lose one).
  it("stores two uploaded lines that start at the same instant", async () => {
    const m = await h.run<Meeting>("create-meeting", "requester", {
      ...inCase,
      title: "Crosstalk",
      starts_at: h.clock.now().toISOString(),
      attendees: [{ actor_id: h.people.reviewer.id }],
      send_invitation: false,
    });
    const body = `WEBVTT

00:00:01.000 --> 00:00:02.000
<v Rowan Reviewer>Shall we start?</v>

00:00:01.000 --> 00:00:02.500
<v Ana Ruiz>Go ahead.</v>
`;
    await h.run<Meeting>("upload-transcript", "reviewer", { ...on(m), format: "webvtt", body });
    const read = (await segments("requester", m)).items;
    expect(read.map((s) => [s.speaker_label, s.starts_ms])).toEqual([
      ["Rowan Reviewer", 1000],
      ["Ana Ruiz", 1000],
    ]);
  });

  it("keeps Your notes their writer's alone, an older save ignored", async () => {
    const m = await h.run<Meeting>("create-meeting", "requester", {
      ...inCase,
      title: "Notes check",
      starts_at: h.clock.now().toISOString(),
      attendees: [{ actor_id: h.people.reviewer.id }],
      send_invitation: false,
    });
    const doc = (text: string) => ({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    const save = (person: Person, text: string, at: string) =>
      h.run<{ content: unknown }>("save-personal-notes", person, {
        ...on(m),
        content: doc(text),
        client_at: at,
      });
    await save("requester", "second quote?", "2026-10-15T10:00:01Z");
    const late = await save("requester", "older", "2026-10-15T10:00:00Z");
    expect(late.content).toEqual(doc("second quote?"));
    expect(
      (await h.run<{ content: unknown }>("get-personal-notes", "reviewer", on(m))).content,
    ).toBeNull();
    expect(
      (await h.run<{ content: unknown }>("get-personal-notes", "admin", on(m))).content,
    ).toBeNull();
    expect(
      await h.sql("system", (tx) =>
        rows(tx, sql`SELECT id FROM personal_notes WHERE meeting_id = ${m.id}`),
      ),
    ).toEqual([]);
  });

  it("sends the invitation with the notice to each member invited, and names who the caller must tell", async () => {
    const m = await h.run<Meeting>("create-meeting", "requester", {
      ...inCase,
      title: "Risk review",
      starts_at: "2026-10-20T14:00:00Z",
      attendees: [
        { actor_id: h.people.reviewer.id },
        { name: "Ana Ruiz", email: "ana@ferncliff.org" },
      ],
    });
    const [sent] = m.consent_events;
    const reviewer = m.attendees.find((a) => a.actor_id === h.people.reviewer.id);
    const ana = m.attendees.find((a) => a.name === "Ana Ruiz");
    expect(sent).toMatchObject({
      kind: "notice_sent",
      detail: { sent_to: [reviewer?.id], tell_yourself: [ana?.id] },
    });
    await h.drain();
    const mail = (await h.mailTo("reviewer")).at(-1);
    expect(mail?.text).toContain(
      "Riley Requester invited you to Risk review on 20 October 2026, 14:00 UTC, about Case",
    );
    expect(mail?.text).toContain("is transcribed by OfRecord for the case record");
    expect(mail?.text).toContain(m.id);
  });

  it("lists the case's meetings, upcoming first, and whether the reader may read a transcript", async () => {
    // One to come and one past, so the list holds both, read one row a page (quality schemas A-16).
    for (const [title, days] of [
      ["Kickoff to come", 2],
      ["Walkthrough held", -2],
    ] as const)
      await h.run("create-meeting", "requester", {
        ...inCase,
        title,
        starts_at: new Date(h.clock.now().getTime() + days * 86_400_000).toISOString(),
        attendees: [],
        send_invitation: false,
      });
    const read = await readOneByOne<{ id: string }>(h, "list-meetings", "requester", inCase);
    expect(read.pages).toBeGreaterThan(2);
    expect(read.byOne).toEqual(read.whole);
    const list = await h.run<{
      items: (Meeting & { starts_at: string; has_transcript: boolean })[];
    }>("list-meetings", "requester", { ...inCase });
    const now = h.clock.now().toISOString();
    const upcoming = list.items.filter((x) => x.starts_at >= now);
    expect(list.items.slice(0, upcoming.length)).toEqual(upcoming);
    expect(list.items.find((x) => x.title === "Risk review with Ferncliff")?.has_transcript).toBe(
      true,
    );
    const approverSees = await h.run<{ items: { title: string; has_transcript: boolean }[] }>(
      "list-meetings",
      "admin",
      { ...inCase },
    );
    expect(
      approverSees.items.find((x) => x.title === "Risk review with Ferncliff")?.has_transcript,
    ).toBe(false);
  });

  it("lists a project's meetings by the words of their titles, to hold one alone", async () => {
    const all = await h.run<{ items: { title: string }[] }>("list-project-meetings", "requester", {
      project_id: inCase.project_id,
    });
    expect(all.items.map((m) => m.title)).toContain("Risk review with Ferncliff");
    // Newest first, one row a page, past 200 too (quality schemas A-16).
    const read = await readOneByOne<{ id: string }>(h, "list-project-meetings", "requester", {
      project_id: inCase.project_id,
    });
    expect(read.pages).toBeGreaterThan(1);
    expect(read.byOne).toEqual(read.whole);
    const found = await h.run<{ items: { title: string }[] }>(
      "list-project-meetings",
      "requester",
      {
        project_id: inCase.project_id,
        q: "ferncliff RISK",
      },
    );
    expect(found.items.map((m) => m.title)).toEqual(["Risk review with Ferncliff"]);
    const none = await h.run<{ items: unknown[] }>("list-project-meetings", "requester", {
      project_id: inCase.project_id,
      q: "ferncliff nothing-like-this",
    });
    expect(none.items).toEqual([]);
  });
  it("links only as the organizer or an invitee, proven by their own Microsoft account (service E-1)", async () => {
    const url = joinUrl(TENANT, CLIENT_MADE);
    const linkedRows = () =>
      h.sql("system", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM meetings WHERE platform_meeting->>'online_meeting_id' = ${`meeting:${TENANT}:${CLIENT_MADE}`}`,
        ),
      );
    // Invited, but with no Microsoft account connected, so nothing proves it.
    // Where no Microsoft account can be connected, it says to ask an administrator.
    await expect(link("reviewer", url)).rejects.toThrow(
      "OfRecord is not set up to connect a Microsoft 365 account here, so it cannot check you organized or were invited to this meeting. Ask an administrator.",
    );
    h.deps.ports.contextSearch = { microsoft: memoryContextSearch([], { covers: ["outlook"] }) };
    try {
      await expect(link("reviewer", url)).rejects.toSatisfy(refusedWith("context-account-needed"));
      await expect(link("reviewer", url)).rejects.toThrow(
        "Connect your Microsoft 365 account in Settings, Connected accounts, so OfRecord can check you organized or were invited to this meeting.",
      );
    } finally {
      delete h.deps.ports.contextSearch;
    }
    // An invitee's id, but from another tenant's sign-in: it proves nothing.
    await connectMicrosoft(h, "reviewer", REVIEWER_ID, BLOCKED);
    await expect(link("reviewer", url)).rejects.toSatisfy(refusedWith("teams-meeting-not-found"));
    await endMicrosoft(h, "reviewer");
    // Connected, but neither its organizer nor invited: answered as no meeting.
    await connectMicrosoft(h, "admin", STRANGER);
    await expect(link("admin", url)).rejects.toSatisfy(refusedWith("teams-meeting-not-found"));
    expect(await linkedRows()).toEqual([]);
    // Invited from the Teams client: Teams lists no attendee, but answers the meeting for them.
    await connectMicrosoft(h, "reviewer", REVIEWER_ID);
    const m = await link("reviewer", url);
    expect(platform.calls).toContain(`invited meeting:${TENANT}:${CLIENT_MADE}`);
    const identity = await h.sql("system", (tx) =>
      rows<{ actor_id: string; platform_identity: string | null }>(
        tx,
        sql`SELECT actor_id, platform_identity FROM meeting_attendees WHERE meeting_id = ${m.id} AND actor_id IS NOT NULL ORDER BY created_at, id`,
      ),
    );
    expect(identity).toContainEqual({
      actor_id: h.people.reviewer.id,
      platform_identity: REVIEWER_ID,
    });
  });
});

describe.skipIf(!hasDatabase())("a Teams meeting in a boundary, and a tenant's policy", () => {
  let h: Harness;
  let platform: ReturnType<typeof platformFor>;
  let caseId: string;
  beforeAll(async () => {
    let clockNow = () => new Date();
    platform = platformFor(() => clockNow());
    h = await createHarness({
      meetingPlatforms: { teams: platform.port },
      defaults: { platform_notifications: false, calendar_reading: false, native_meetings: false },
    });
    clockNow = () => h.clock.now();
    await h.installPurchaseRequest();
    caseId = (await h.submittedPurchase()).id;
    await connectMicrosoft(h, "requester", ORGANIZER, BLOCKED);
  });
  afterAll(async () => {
    await h?.close();
  });

  it("never subscribes, says a tenant's policy blocks transcripts plainly, and gives up a day after the end", async () => {
    const projectId = h.organization.projectId;
    await expect(
      h.run("link-meeting", "requester", {
        project_id: projectId,
        case_id: caseId,
        join_url: joinUrl(BLOCKED, "19:meeting_QmxvY2tlZEJ5@thread.v2"),
      }),
    ).rejects.toThrow("Your organization has not named its Microsoft tenant yet.");
    await h.claimMicrosoftTenant(BLOCKED);
    const blocked = await h.run<Meeting>("link-meeting", "requester", {
      project_id: projectId,
      case_id: caseId,
      join_url: joinUrl(BLOCKED, "19:meeting_QmxvY2tlZEJ5@thread.v2"),
    });
    await h.drain();
    expect(platform.subscriptions.size).toBe(0);
    const on = { project_id: projectId, meeting_id: blocked.id };
    expect((await h.run<Meeting>("get-meeting", "requester", on)).platform_state).toBe(
      "blocked_by_policy",
    );
    expect(await h.auditDetails("meeting.transcript_blocked", blocked.id)).toHaveLength(1);
    expect(
      (
        await h.service.meetingPlatforms.teamsNotification(
          h.organization.organizationId,
          memoryPlatformPost("", "?challenge=x"),
        )
      ).status,
    ).toBe(404);

    // The organization moves to another tenant, and its organizer signs in from there.
    await h.claimMicrosoftTenant(TENANT);
    await endMicrosoft(h, "requester");
    await connectMicrosoft(h, "requester", ORGANIZER);
    const silent = await h.run<Meeting>("link-meeting", "requester", {
      project_id: projectId,
      case_id: caseId,
      join_url: joinUrl(TENANT, "19:meeting_S2lja29mZldpdGg@thread.v2"),
    });
    // Asked as it ends and found nothing; a day later, it gives up.
    await h.drain();
    h.clock.advance(25 * HOUR);
    await h.drain();
    expect(
      (
        await h.run<Meeting>("get-meeting", "requester", {
          project_id: projectId,
          meeting_id: silent.id,
        })
      ).platform_state,
    ).toBe("not_transcribed");
    await expect(
      h.run("connect-calendar", "requester", { provider: "microsoft" }),
    ).rejects.toSatisfy(refusedWith("calendar-off"));
    await expect(
      h.run("list-calendar-events", "requester", { project_id: projectId, case_id: caseId }),
    ).rejects.toSatisfy(refusedWith("calendar-off"));
  });
});

describe.skipIf(!hasDatabase())("a person's calendar", () => {
  let h: Harness;
  let calendar: ReturnType<typeof memoryCalendarFixture>;
  let caseId: string;
  let linkedId: string;
  const events: Parameters<typeof memoryCalendarFixture>[2] = [];
  beforeAll(async () => {
    calendar = memoryCalendarFixture("microsoft", "requester@example.com", events);
    const platform = platformFor(() => new Date());
    h = await createHarness({
      calendars: { microsoft: calendar.port },
      meetingPlatforms: { teams: platform.port },
    });
    await h.installPurchaseRequest();
    const started = await h.submittedPurchase();
    caseId = started.id;
    await connectMicrosoft(h, "requester", ORGANIZER);
    const number = await h.sql(
      "admin",
      async (tx) =>
        (await rows<{ number: number }>(tx, sql`SELECT number FROM cases WHERE id = ${caseId}`))[0]
          ?.number,
    );
    await h.claimMicrosoftTenant(TENANT);
    linkedId = (
      await h.run<Meeting>("link-meeting", "requester", {
        project_id: h.organization.projectId,
        case_id: caseId,
        join_url: joinUrl(TENANT, "19:meeting_UmlzayBSZXZpZXc@thread.v2"),
      })
    ).id;
    const at = (days: number) =>
      new Date(h.clock.now().getTime() + days * 86_400_000).toISOString();
    events.push(
      {
        id: "standup",
        title: "Team standup",
        startsAt: at(1),
        endsAt: at(1.01),
        allDay: false,
        joinUrl: null,
        attendees: [],
      },
      {
        id: "case",
        title: `Case ${number} budget`,
        startsAt: at(3),
        endsAt: at(3.02),
        allDay: false,
        joinUrl: null,
        attendees: [],
      },
      {
        id: "linked",
        title: "Risk review",
        startsAt: at(5),
        endsAt: at(5.02),
        allDay: false,
        joinUrl: joinUrl(TENANT, "19:meeting_UmlzayBSZXZpZXc@thread.v2"),
        attendees: [],
      },
      {
        id: "far",
        title: `Case ${number} later`,
        startsAt: at(20),
        endsAt: at(20.02),
        allDay: false,
        joinUrl: null,
        attendees: [],
      },
    );
  });
  afterAll(async () => {
    await h?.close();
  });

  it("refuses a calendar the deployment cannot connect", async () => {
    await expect(h.run("connect-calendar", "requester", { provider: "google" })).rejects.toSatisfy(
      refusedWith("calendar-unavailable"),
    );
  });

  const connect = async (person: Person) => {
    const { authorize_url } = await h.run<{ authorize_url: string }>("connect-calendar", person, {
      provider: "microsoft",
    });
    return { url: authorize_url, state: new URL(authorize_url).searchParams.get("state") ?? "" };
  };

  it("connects read only with PKCE, once per sign-in, for the person who began it", async () => {
    const { url, state } = await connect("requester");
    const asked = new URL(url).searchParams;
    expect(asked.get("code_challenge_method")).toBe("S256");
    expect(asked.get("redirect_uri")).toBe("http://localhost:3000/calendar/connected");
    const code = calendar.signIn(url);
    await expect(h.service.calendar.finish(h.caller("reviewer"), { code, state })).rejects.toThrow(
      "This calendar sign-in has expired or is not yours.",
    );
    expect(await h.service.calendar.finish(h.caller("requester"), { code, state })).toBe(
      "microsoft",
    );
    await expect(
      h.service.calendar.finish(h.caller("requester"), { code: calendar.signIn(url), state }),
    ).rejects.toThrow("This calendar sign-in has expired or is not yours.");
    const list = await h.run<{ allowed: boolean; items: { account: string | null }[] }>(
      "list-calendar-connections",
      "requester",
      {},
    );
    expect(list.allowed).toBe(true);
    expect(list.items.map((c) => c.account)).toEqual(["requester@example.com"]);
    expect(
      (
        await h.run<{ items: { account: string | null }[] }>(
          "list-calendar-connections",
          "reviewer",
          {},
        )
      ).items.map((c) => c.account),
    ).toEqual([null]);
  });

  it("lists the next two weeks' events read now, the case's first: the linked meeting, then its number", async () => {
    const listed = await h.run<{
      items: { id: string; match: string | null; teams: boolean; meeting_id: string | null }[];
      unreachable: string[];
    }>("list-calendar-events", "requester", {
      project_id: h.organization.projectId,
      case_id: caseId,
    });
    expect(listed.items.map((e) => [e.id, e.match, e.teams, e.meeting_id])).toEqual([
      ["linked", "linked", true, linkedId],
      ["case", "case_number", false, null],
      ["standup", null, false, null],
    ]);
    expect(listed.unreachable).toEqual([]);
  });

  /** The requester's calendar connected, whichever case ran first. */
  const calendarConnected = async () => {
    const list = await h.run<{ items: { account: string | null }[] }>(
      "list-calendar-connections",
      "requester",
      {},
    );
    if (list.items.some((c) => c.account)) return;
    const { url, state } = await connect("requester");
    await h.service.calendar.finish(h.caller("requester"), { code: calendar.signIn(url), state });
  };

  const listEvents = () =>
    h.run<{ items: unknown[]; unreachable: string[] }>("list-calendar-events", "requester", {
      project_id: h.organization.projectId,
      case_id: caseId,
    });

  it("reads each calendar with no transaction open while the provider answers (service E-8)", async () => {
    await calendarConnected();
    const original = calendar.port.events;
    let release = () => {};
    const latch = new Promise<void>((r) => {
      release = r;
    });
    let entered = () => {};
    const asked = new Promise<void>((r) => {
      entered = r;
    });
    calendar.port.events = async (input) => {
      entered();
      await latch;
      return original.call(calendar.port, input);
    };
    try {
      const listing = listEvents();
      await asked;
      // As the database's owner, every session of this file's database.
      const waiting = await h.db.transaction((tx) =>
        rows<{ n: number }>(
          tx,
          sql`SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE datname = current_database() AND state LIKE 'idle in transaction%'`,
        ),
      );
      release();
      expect((await listing).unreachable).toEqual([]);
      expect(waiting[0]?.n).toBe(0);
    } finally {
      calendar.port.events = original;
    }
  });

  it("fails on a fault reading a calendar, rather than saying it is unreachable (service E-11)", async () => {
    await calendarConnected();
    const original = calendar.port.events;
    calendar.port.events = async () => {
      throw new TypeError("A bug in the adapter.");
    };
    try {
      await expect(listEvents()).rejects.toThrow("A bug in the adapter.");
    } finally {
      calendar.port.events = original;
    }
  });

  it("disconnects, and the grant is forgotten", async () => {
    await h.run("disconnect-calendar", "requester", { provider: "microsoft" });
    expect(
      (
        await h.run<{ items: unknown[] }>("list-calendar-events", "requester", {
          project_id: h.organization.projectId,
          case_id: caseId,
        })
      ).items,
    ).toEqual([]);
    expect(
      (
        await h.run<{ items: { account: string | null }[] }>(
          "list-calendar-connections",
          "requester",
          {},
        )
      ).items.map((c) => c.account),
    ).toEqual([null]);
  });
});
