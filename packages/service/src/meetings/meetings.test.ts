import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { renderPackageHtml, timelineSentences } from "../audit-package/html.ts";
import { bundleIndex } from "../audit-package/lookup.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  type Person,
  refusedWith,
} from "../testing/harness.ts";

type Meeting = {
  id: string;
  capture_state: string;
  capture_actor_id: string | null;
  attendees: { id: string; actor_id: string | null; name: string; kind: string }[];
  consent_events: {
    kind: string;
    actor_id: string;
    attendee_id: string | null;
    rule_ids: unknown[];
  }[];
  settings: { capture: string; notice_text: string };
  capture_unavailable: string | null;
};
type Start =
  | { status: "ask"; action: string; rules: { id: string }[]; findings: string[] }
  | { status: "starting"; token: string; socket: string; notice_text: string };

/**
 * Meetings, the consent gate, and capture's states (ADR 0018, sections 1, 6, and 7;
 * docs/api-surface.md, Workspace and meetings).
 */
describe.skipIf(!hasDatabase())("meetings and capture consent", () => {
  let h: Harness;
  let caseId: string;
  let projectId: string;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    caseId = (await h.submittedPurchase()).id;
    projectId = h.organization.projectId;
  });
  afterAll(async () => {
    await h.close();
  });

  const create = (attendees: unknown[] = [], title = "Budget review") =>
    h.run<Meeting>("create-meeting", "requester", {
      project_id: projectId,
      case_id: caseId,
      title,
      starts_at: "2026-10-20T14:00:00Z",
      attendees,
    });
  const on = (meeting: Meeting) => ({ project_id: projectId, meeting_id: meeting.id });
  const start = (person: Person, meeting: Meeting, confirmed?: boolean) =>
    h.run<Start>("start-capture", person, { ...on(meeting), ...(confirmed && { confirmed }) });
  const get = (person: Person, meeting: Meeting) =>
    h.run<Meeting>("get-meeting", person, on(meeting));
  const consent = (person: Person, meeting: Meeting, input: Record<string, unknown>) =>
    h.run<Meeting>("record-consent", person, { ...on(meeting), ...input });
  const setMeetings = (meetings: Record<string, unknown>) =>
    h.run("update-organization-settings", "admin", { meetings });

  it("adds a meeting about a case with its attendees, the caller always among them, and records it", async () => {
    const m = await create([
      { actor_id: h.people.reviewer.id },
      { name: "Approver by address", email: h.people.approver.email },
      { name: "Ana Ruiz", email: "ana@ferncliff.org" },
    ]);
    expect(m.capture_state).toBe("scheduled");
    expect(m.attendees.map((a) => [a.actor_id, a.kind])).toEqual([
      [h.people.requester.id, "member"],
      [h.people.reviewer.id, "member"],
      [h.people.approver.id, "member"],
      [null, "outside"],
    ]);
    expect(await h.auditDetails("meeting.created", m.id)).toEqual([
      { case_id: caseId, attendees: 4 },
    ]);
  });

  it("refuses a meeting about a case the caller cannot read", async () => {
    const other = await h.startPurchase<{ case: { id: string } }>({ amount: "100", by: "admin" });
    await expect(
      h.run("create-meeting", "requester", {
        project_id: projectId,
        case_id: other.case.id,
        title: "Not mine",
        starts_at: "2026-10-20T14:00:00Z",
      }),
    ).rejects.toSatisfy(isNotFound);
  });

  it("records the gate's answer before giving the socket's token, and starts, never captures, until the notice", async () => {
    const m = await create([{ actor_id: h.people.reviewer.id }]);
    const started = await start("requester", m);
    expect(started).toMatchObject({
      status: "starting",
      socket: `/api/v1/meetings/${m.id}/capture`,
    });
    if (started.status !== "starting") return;
    expect(started.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(started.notice_text).toContain("never used to train a model");
    const shown = await get("reviewer", m);
    expect(shown).toMatchObject({
      capture_state: "starting",
      capture_actor_id: h.people.requester.id,
    });
    expect(shown.consent_events.map((e) => e.kind)).toEqual(["notice_sent", "gate_answered"]);
    expect(await h.auditDetails("meeting.gate_answered", m.id)).toHaveLength(1);
    // The spoken notice, recorded by the person capturing, turns it to capturing.
    await expect(consent("reviewer", m, { kind: "notice_spoken" })).rejects.toSatisfy(
      refusedWith("not-attendee"),
    );
    expect((await consent("requester", m, { kind: "notice_spoken" })).capture_state).toBe(
      "capturing",
    );
  });

  it("blocks a meeting with anyone from outside, whatever the organization allows, and audits the refusal", async () => {
    await setMeetings({
      capture_rules: [
        {
          id: "outside-ok",
          version: 1,
          name: "Outside",
          when: { outside_attendees: true },
          action: "override",
        },
      ],
    });
    const m = await create([{ name: "Ana Ruiz", email: "ana@ferncliff.org" }]);
    await expect(start("requester", m, true)).rejects.toSatisfy(refusedWith("capture-blocked"));
    expect((await get("requester", m)).capture_state).toBe("scheduled");
    expect(await h.auditDetails("meeting.capture_refused", m.id)).toEqual([
      { rule_ids: [{ id: "ofrecord-outside-review", version: 1 }] },
    ]);
    await setMeetings({ capture_rules: null });
  });

  it("asks a rule's question until the person confirms, and records the rules that asked", async () => {
    await setMeetings({
      capture_rules: [
        {
          id: "budget",
          version: 3,
          name: "Budget talks",
          when: { title_contains: "budget" },
          action: "confirm",
        },
      ],
    });
    const m = await create();
    expect(await start("requester", m)).toEqual({
      status: "ask",
      action: "confirm",
      rules: [{ id: "budget", version: 3 }],
      findings: ["The meeting's title has budget in it."],
    });
    expect((await get("requester", m)).consent_events).toEqual([]);
    expect((await start("requester", m, true)).status).toBe("starting");
    const [answered] = (await get("requester", m)).consent_events;
    expect(answered).toMatchObject({
      kind: "gate_answered",
      rule_ids: [{ id: "budget", version: 3 }],
    });
    await setMeetings({ capture_rules: null });
  });

  it("says capture is off for the organization, and changes each setting audited with what it replaced", async () => {
    await setMeetings({ capture: "notes" });
    const m = await create();
    expect((await get("requester", m)).capture_unavailable).toBe(
      "Capture is off for your organization.",
    );
    await expect(start("requester", m)).rejects.toSatisfy(refusedWith("capture-off"));
    await setMeetings({ capture: null });
    const changes = await h.auditDetails("settings.changed", h.organization.organizationId);
    expect(changes).toContainEqual({ setting: "meeting_capture", from: null, to: "notes" });
    expect(changes).toContainEqual({ setting: "meeting_capture", from: "notes", to: null });
  });

  it("lets only a member who attends capture, reconnects the person capturing, and refuses anyone else while it runs", async () => {
    const m = await create([{ actor_id: h.people.reviewer.id }]);
    await expect(start("approver", m)).rejects.toSatisfy(
      (e) => refusedWith("not-attendee")(e) || isNotFound(e),
    );
    await start("requester", m);
    const again = await start("requester", m);
    expect(again.status).toBe("starting");
    expect((await get("requester", m)).consent_events).toHaveLength(2);
    await expect(start("reviewer", m)).rejects.toSatisfy(refusedWith("capture-running"));
  });

  it("lets any attending member pause or stop, pauses on an objection, and asks the rules again on resume", async () => {
    const m = await create([{ actor_id: h.people.reviewer.id }]);
    await start("requester", m);
    await consent("requester", m, { kind: "notice_spoken" });
    const reviewer = (await get("reviewer", m)).attendees.find(
      (a) => a.actor_id === h.people.reviewer.id,
    );
    expect(
      (await consent("reviewer", m, { kind: "acknowledged" })).consent_events.at(-1),
    ).toMatchObject({
      kind: "acknowledged",
      attendee_id: reviewer?.id,
    });
    expect((await consent("reviewer", m, { kind: "objected" })).capture_state).toBe("paused");
    await expect(h.run("pause-capture", "reviewer", on(m))).rejects.toSatisfy(
      refusedWith("capture-not-running"),
    );
    await expect(h.run("resume-capture", "reviewer", on(m))).rejects.toSatisfy(
      refusedWith("capture-running"),
    );
    expect((await h.run<Start>("resume-capture", "requester", on(m))).status).toBe("starting");
    const stopped = await h.run<Meeting>("stop-capture", "reviewer", on(m));
    expect(stopped.capture_state).toBe("ended");
    expect(stopped.consent_events.map((e) => e.kind)).toEqual([
      "notice_sent",
      "gate_answered",
      "notice_spoken",
      "acknowledged",
      "objected",
      "resumed",
      "stopped",
    ]);
    for (const kind of ["objected", "resumed", "stopped"])
      expect(await h.auditDetails(`meeting.${kind}`, m.id)).toHaveLength(1);
    await expect(start("requester", m)).rejects.toSatisfy(refusedWith("capture-not-running"));
  });

  it("holds capture at starting until every member attending acknowledges, where the organization asks all to (Teams' explicit consent)", async () => {
    await setMeetings({ acknowledgement: "all_explicit" });
    const m = await create([{ actor_id: h.people.reviewer.id }]);
    await start("requester", m);
    expect((await consent("requester", m, { kind: "notice_spoken" })).capture_state).toBe(
      "starting",
    );
    expect((await consent("reviewer", m, { kind: "acknowledged" })).capture_state).toBe(
      "capturing",
    );
    await setMeetings({ acknowledgement: null });
  });

  it("records who was notified by the announcement and who was left out, only as the person capturing", async () => {
    const m = await create([{ actor_id: h.people.reviewer.id }]);
    await start("requester", m);
    const reviewer = (await get("requester", m)).attendees[1];
    await consent("requester", m, { kind: "notified_by_announcement", attendee_id: reviewer?.id });
    await consent("requester", m, { kind: "speaker_excluded", attendee_id: reviewer?.id });
    await expect(consent("requester", m, { kind: "speaker_excluded" })).rejects.toThrow(
      "Name an attendee of this meeting.",
    );
    expect((await get("requester", m)).consent_events.map((e) => e.kind)).toEqual([
      "notice_sent",
      "gate_answered",
      "notified_by_announcement",
      "speaker_excluded",
    ]);
  });

  it("prints each meeting's attendees, how each was notified, and its consent in order in the Audit package, never its words", async () => {
    const m = await create([{ actor_id: h.people.reviewer.id }], "Risk review");
    await start("requester", m);
    await consent("requester", m, { kind: "notice_spoken" });
    const reviewer = (await get("requester", m)).attendees[1];
    await consent("requester", m, { kind: "notified_by_announcement", attendee_id: reviewer?.id });
    await consent("reviewer", m, { kind: "acknowledged" });
    await h.run("stop-capture", "requester", on(m));
    const build = () =>
      h.sql("admin", (tx) => buildBundle(tx, { caseId, projectId, asOf: h.clock.now() }));
    const bundle = await build();
    const printed = bundle.cases[0]?.meetings?.find((x) => x.id === m.id);
    expect(printed?.consent_events.map((e) => e.kind)).toEqual([
      "notice_sent",
      "gate_answered",
      "notice_spoken",
      "notified_by_announcement",
      "acknowledged",
      "stopped",
    ]);
    expect(JSON.stringify(await build())).toBe(JSON.stringify(bundle));
    const html = renderPackageHtml(bundle, {
      generatedAt: "2026-10-15T12:00:00.000Z",
      generatedBy: "Admin",
      packageHash: "a".repeat(64),
      files: [],
      index: bundleIndex(bundle),
      sentences: timelineSentences(bundle),
      checkAt: "https://ofrecord.example/verify",
    });
    expect(html).toContain("<h3>Meetings</h3>");
    expect(html).toContain("Transcribed by OfRecord");
    expect(html).toContain("Capture rules answered");
    expect(html).toMatch(/Acknowledged at /);
    expect(html).not.toContain("never used to train");
  });

  it("reads a transcript only as a member who attends; nothing is stored before capture writes it", async () => {
    const m = await create([{ actor_id: h.people.reviewer.id }]);
    const list = (person: Person) =>
      h.run<{ items: unknown[] }>("list-transcript-segments", person, on(m));
    expect((await list("reviewer")).items).toEqual([]);
    const stored = await h.sql("system", (tx) =>
      rows(tx, sql`SELECT id FROM transcript_segments WHERE meeting_id = ${m.id}`),
    );
    expect(stored).toEqual([]);
  });
});

describe.skipIf(!hasDatabase())("capture where the profile selects no transcription", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ transcription: null });
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  it("keeps meetings and says capture is unavailable in this deployment (ADR 0005, section 7)", async () => {
    const c = await h.submittedPurchase();
    const m = await h.run<Meeting>("create-meeting", "requester", {
      project_id: h.organization.projectId,
      case_id: c.id,
      title: "Budget review",
      starts_at: "2026-10-20T14:00:00Z",
    });
    expect(m.capture_unavailable).toBe("Capture is unavailable in this deployment.");
    expect(m.settings.notice_text).toContain("speech to text by OfRecord");
    await expect(
      h.run("start-capture", "requester", {
        project_id: h.organization.projectId,
        meeting_id: m.id,
      }),
    ).rejects.toSatisfy(refusedWith("capture-unavailable"));
  });
});
