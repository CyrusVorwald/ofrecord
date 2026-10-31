import { uuidv7 } from "@ofrecord/db/ids";
import { disableConfirmation, noOneCanAct } from "@ofrecord/engine";
import type { CaseDetail } from "@ofrecord/schemas";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "./session/index.ts";
import {
  asOwner,
  createHarness,
  fails,
  failure,
  type Harness,
  hasDatabase,
  untilWaiting,
} from "./testing/harness.ts";
import {
  addByEmail,
  emailFile,
  type PartyFixture,
  partyFixture,
  REPORTS,
  submitReports,
} from "./testing/participants.ts";

/**
 * Inviting and disabling External Participants (2; docs/tenancy-and-authorization.md,
 * Administration; docs/api-surface.md, Organization), and the repair each enqueues.
 */
describe.skipIf(!hasDatabase())("external participants", () => {
  let h: Harness;
  let f: PartyFixture;
  beforeAll(async () => {
    h = await createHarness();
    f = await partyFixture(h);
  });
  afterAll(async () => {
    await h?.close();
  });

  const waitingOn = async (caseId: string) =>
    (
      await h.run<CaseDetail>("get-case", "reviewer", { project_id: f.projectId, case_id: caseId })
    ).evaluation.requirements.find((r) => r.id === REPORTS);
  const openAssignees = (caseId: string) =>
    h.sql("system", async (tx) =>
      (
        await rows<{ assignee_actor_id: string }>(
          tx,
          sql`SELECT a.assignee_actor_id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
               WHERE a.case_id = ${caseId} AND cr.requirement_id = ${REPORTS} AND a.status = 'open'
               ORDER BY a.assignee_actor_id`,
        )
      ).map((a) => a.assignee_actor_id),
    );

  it("invites a person for a party, sends nothing, audits it, and repairs the cases that name the party", async () => {
    const c = await f.start(f.ferncliff);
    // No one is invited for the party, so no one can act; the engine says so in its own words.
    const uninvited = await waitingOn(c.id);
    expect(uninvited && noOneCanAct(uninvited)).toBe(true);
    expect(uninvited?.explanation).toContain("Ferncliff Housing Alliance");
    const sentBefore = h.ports.email.sent.length;
    const dana = await f.invite(f.ferncliff, "Dana@Ferncliff.example", "Dana Reyes");
    expect(dana).toMatchObject({
      display_name: "Dana Reyes",
      email: "Dana@Ferncliff.example",
      party_record_id: f.ferncliff,
      invited_by_actor_id: h.people.admin.id,
      last_acted_at: null,
      disabled_at: null,
      disabled_by_actor_id: null,
    });
    expect(h.ports.email.sent.length).toBe(sentBefore);
    expect(await h.auditDetails("external_participant.invited", dana.actor_id)).toEqual([
      { party_record_id: f.ferncliff, email: "Dana@Ferncliff.example", returning: false },
    ]);
    // The repair asks her; her first ask is her first email.
    await h.drain();
    expect(await openAssignees(c.id)).toEqual([dana.actor_id]);
    expect((await waitingOn(c.id))?.explanation).toContain(
      "Waiting on Dana Reyes of Ferncliff Housing Alliance.",
    );
    expect(f.mailTo("Dana@Ferncliff.example")).toHaveLength(1);
    // A list row titled by her Party names her alone; its sentences keep the Party.
    const listed = await h.run<{
      items: { id: string; summary: { open_requirements: { id: string; waiting_on: string }[] } }[];
    }>("list-cases", "reviewer", { project_id: f.projectId });
    const row = listed.items.find((r) => r.id === c.id)?.summary.open_requirements;
    expect(row?.find((r) => r.id === REPORTS)?.waiting_on).toBe("waiting on Dana Reyes");
    // Inviting her again changes nothing and audits nothing.
    const again = await f.invite(f.ferncliff, "dana@ferncliff.example", "D. Reyes");
    expect(again).toEqual(dana);
    expect(await h.auditDetails("external_participant.invited", dana.actor_id)).toHaveLength(1);
  });

  it("refuses an address invited for another party, or a member's, naming them", async () => {
    await f.invite(f.ferncliff, "theo@ferncliff.example", "Theo Marsh");
    await fails(
      f.invite(f.marrow, "THEO@ferncliff.example", "Theo Marsh"),
      "conflict",
      "That address is invited for Ferncliff Housing Alliance.",
    );
    await fails(
      f.invite(f.marrow, "reviewer@example.com", "Rowan"),
      "conflict",
      "That address belongs to Rowan Reviewer, a member.",
    );
    await fails(f.invite(h.organization.projectId, "x@y.example", "X"), "not_found");
    // Nor may a participant's address become a Member's, nor anyone be invited for an archived party.
    await fails(
      h.run("invite-member", "admin", {
        email: "theo@ferncliff.example",
        display_name: "Theo Marsh",
        grants: [{ role_id: h.organization.roles.Contributor, project_id: null }],
      }),
      "conflict",
      "That address is invited for Ferncliff Housing Alliance.",
    );
    const larkspur = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Larkspur Food Bank" },
    });
    await asOwner(
      h,
      ["records", "objects"],
      sql`UPDATE records SET archived_at = now() WHERE id = ${larkspur.id}`,
    );
    await fails(
      f.invite(larkspur.id, "ida@larkspur.example", "Ida Moss"),
      "invalid",
      "Larkspur Food Bank is archived.",
    );
  });

  it("lists a party's people on its record", async () => {
    const { items } = await h.run<{ items: { id: string; people?: unknown[] }[] }>(
      "get-records-by-ids",
      "reviewer",
      { ids: [f.ferncliff, f.marrow] },
    );
    const people = (id: string) =>
      (items.find((r) => r.id === id)?.people ?? []) as { display_name: string }[];
    expect(people(f.ferncliff).map((p) => p.display_name)).toEqual(["Dana Reyes", "Theo Marsh"]);
    expect(people(f.marrow)).toEqual([]);
    // Read as of an instant, a record lists no one: the people are as invited now.
    const past = await h.run<{ items: object[] }>("get-records-by-ids", "reviewer", {
      ids: [f.ferncliff],
      as_of: h.clock.now().toISOString(),
    });
    expect(past.items[0]).not.toHaveProperty("people");
  });

  it("disables a person: their links are revoked, the repair closes their assignments, and inviting again brings them back", async () => {
    const owen = await f.invite(f.marrow, "owen@marrow.example", "Owen Pruitt");
    const c = await f.start(f.marrow);
    const { link, secret } = await f.linkTo("owen@marrow.example");
    expect(await openAssignees(c.id)).toEqual([owen.actor_id]);
    await addByEmail(h, link, {
      file: emailFile("Q2."),
      documentTypeSlug: "financial-report",
    });
    // A second case asks him too, and for one requirement that, overdue and escalated, also asks
    // Rowan: that case would still ask someone else, though its reports would wait on no one.
    const c2 = await f.start(f.marrow);
    await h.run("add-requirement", "admin", {
      project_id: f.projectId,
      case_id: c2.id,
      reason: "The site visit needs his answers.",
      requirement: {
        id: "visit-answers",
        name: "Site visit answers",
        kind: "submission",
        satisfiedBy: { any: true },
        assignment: { partyAttribute: "party" },
        outcomes: [{ name: "Submit", effect: "satisfies" }],
        deadlineHours: 1,
        escalation: { afterHours: 1, to: { role: "Grants manager" } },
      },
    });
    h.clock.set(new Date(h.clock.now().getTime() + 3 * 3_600_000));
    await h.drain();
    // What Disable would close, counted as its repair closes it, to whoever may disable him.
    const personOf = async (person: "admin" | "reviewer") =>
      (
        await h.run<{ items: { people?: { actor_id: string; disabling: unknown }[] }[] }>(
          "get-records-by-ids",
          person,
          { ids: [f.marrow] },
        )
      ).items[0]?.people?.find((p) => p.actor_id === owen.actor_id);
    expect((await personOf("admin"))?.disabling).toEqual({
      open_cases: 2,
      unasked_cases: 1,
      confirmation: disableConfirmation("Owen Pruitt", 2, 1),
    });
    expect((await personOf("reviewer"))?.disabling).toBeNull();
    const waitingIn = async () =>
      (
        await h.run<{
          items: {
            id: string;
            summary: { open_requirements: { id: string; waiting_on: string }[] };
          }[];
        }>("list-cases", "reviewer", { project_id: f.projectId })
      ).items
        .find((i) => i.id === c.id)
        ?.summary.open_requirements.find((r) => r.id === REPORTS)?.waiting_on;
    expect(await waitingIn()).toContain("Owen Pruitt");
    const disabled = await h.run<{ disabled_at: string | null }>(
      "disable-external-participant",
      "admin",
      { actor_id: owen.actor_id },
    );
    expect(disabled.disabled_at).not.toBeNull();
    expect(disabled).toMatchObject({
      disabled_by_actor_id: h.people.admin.id,
      last_acted_at: expect.any(String),
    });
    const [audited] = await h.auditDetails<{ revoked_link_ids: string[] }>(
      "external_participant.disabled",
      owen.actor_id,
    );
    expect(audited?.revoked_link_ids).toContain(link.id);
    expect(await h.service.resolveMagicLink(secret)).toMatchObject({
      ok: false,
      reason: "revoked",
    });
    await h.drain();
    expect(await openAssignees(c.id)).toEqual([]);
    const left = await waitingOn(c.id);
    expect(left && noOneCanAct(left)).toBe(true);
    expect(left?.explanation).toContain("Marrow Hill Senior Services");
    // The case list no longer waits on him for the reports, and his row carries no confirmation.
    expect(await waitingIn()).toBeUndefined();
    expect((await personOf("admin"))?.disabling).toBeNull();
    // Disabling again answers the same; inviting again brings the same Actor back and asks them.
    expect(
      await h.run("disable-external-participant", "admin", { actor_id: owen.actor_id }),
    ).toEqual(disabled);
    const back = await f.invite(f.marrow, "owen@marrow.example", "Someone Else");
    expect(back).toMatchObject({
      actor_id: owen.actor_id,
      display_name: "Owen Pruitt",
      disabled_at: null,
    });
    expect(await h.auditDetails("external_participant.invited", owen.actor_id)).toEqual([
      expect.objectContaining({ returning: false }),
      expect.objectContaining({ returning: true }),
    ]);
    await h.drain();
    expect(await openAssignees(c.id)).toEqual([owen.actor_id]);
  });

  it("only an administrator invites or disables", async () => {
    await fails(
      h.run("invite-external-participant", "reviewer", {
        record_id: f.marrow,
        email: "kim@marrow.example",
        display_name: "Kim",
      }),
      "not_permitted",
    );
  });
  it("lists everyone outside the organization across parties, with their party, last ask, and what disabling would close (wave 7)", async () => {
    const lena = await f.invite(f.ferncliff, "lena@ferncliff.example", "Lena Ortiz");
    const pia = await f.invite(f.marrow, "pia@marrow.example", "Pia Lund");
    await h.run("disable-external-participant", "admin", { actor_id: pia.actor_id });
    type Listed = {
      items: {
        actor_id: string;
        party_name: string;
        last_asked_at: string | null;
        disabled_at: string | null;
        disabling: { confirmation: string } | null;
      }[];
    };
    const enabled = await h.run<Listed>("list-participants", "admin", {});
    const lenaRow = enabled.items.find((p) => p.actor_id === lena.actor_id);
    expect(lenaRow).toMatchObject({
      party_name: "Ferncliff Housing Alliance",
      last_asked_at: null,
      disabled_at: null,
      disabling: { confirmation: expect.any(String) },
    });
    expect(enabled.items.some((p) => p.actor_id === pia.actor_id)).toBe(false);
    const disabled = await h.run<Listed>("list-participants", "admin", { status: "disabled" });
    expect(disabled.items.map((p) => p.actor_id)).toContain(pia.actor_id);
    expect(disabled.items.every((p) => p.disabled_at !== null && p.disabling === null)).toBe(true);
    const found = await h.run<Listed>("list-participants", "admin", { status: "any", q: "Marrow" });
    expect(found.items.map((p) => p.actor_id)).toContain(pia.actor_id);
    expect(found.items.some((p) => p.actor_id === lena.actor_id)).toBe(false);
    await fails(h.run("list-participants", "reviewer", {}), "not_permitted");
  });

  it("names a participant with their Party in the history, the inbox, a notice, and a mention", async () => {
    await h.run("update-notification-preferences", "reviewer", { decided: "immediate" });
    const nora = await f.invite(f.ferncliff, "nora@ferncliff.example", "Nora Vance");
    const label = "Nora Vance of Ferncliff Housing Alliance";
    await f.start(f.ferncliff);
    const { link } = await f.linkTo("nora@ferncliff.example");
    const c = { id: link.caseId };
    await submitReports(h, link);
    await h.drain();
    const at = { project_id: f.projectId, case_id: c.id };
    const history = await h.run<{ items: { actor_id: string; sentence: string }[] }>(
      "get-case-history",
      "reviewer",
      at,
    );
    const hers = history.items.filter((e) => e.actor_id === nora.actor_id);
    expect(hers.length).toBeGreaterThan(0);
    for (const e of hers) expect(e.sentence).toContain(label);
    const inbox = await h.run<{
      items: { main: { actor: { id: string; name: string } | null } }[];
    }>("list-inbox", "reviewer", { from_actor_id: nora.actor_id });
    expect(inbox.items.map((g) => g.main.actor)).toEqual([
      { id: nora.actor_id, name: label, kind: "external_participant" },
    ]);
    const told = (await h.mailTo("reviewer")).find((m) => m.text.includes("Nora Vance"));
    expect(told?.text).toContain(label);
    const body = mentionMarkdown("Nora", nora.actor_id);
    const refused = await failure(h.run("create-comment", "reviewer", { case_id: c.id, body }));
    expect(refused.message).toBe(`${label} cannot see this case.`);
  });
});

describe.skipIf(!hasDatabase())("external participants where links are off", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ defaults: { external_participant_links: false } });
  });
  afterAll(async () => {
    await h?.close();
  });

  it("refuses an invitation, asks no one invited before, says so, and escalates", async () => {
    const f = await partyFixture(h, {
      [REPORTS]: {
        deadlineHours: 24,
        escalation: { afterHours: 24, to: { role: "Grants manager" } },
      },
    });
    await fails(
      f.invite(f.ferncliff, "jonah@ferncliff.example", "Jonah Whitlock"),
      "invalid",
      "This deployment sends no links to people outside the organization.",
    );
    // Someone invited while links were on.
    const [org, admin, dana] = [h.organization.organizationId, h.people.admin.id, uuidv7()];
    await h.sql("admin", async (tx) => {
      await tx.execute(sql`INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id)
          VALUES (${dana}, ${org}, 'external_participant', 'Dana Reyes', ${admin})`);
      await tx.execute(sql`INSERT INTO external_participants (id, organization_id, actor_id, email, party_record_id, created_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${org}, ${dana}, 'dana@ferncliff.example', ${f.ferncliff}, now(), ${admin})`);
    });
    const c = await f.start(f.ferncliff);
    const reports = async () =>
      (
        await h.run<CaseDetail>("get-case", "reviewer", { project_id: f.projectId, case_id: c.id })
      ).evaluation.requirements.find((r) => r.id === REPORTS);
    const before = await reports();
    expect(before?.explanation).toContain("No one at Ferncliff Housing Alliance is invited.");
    h.clock.set(new Date(new Date(before?.dueAt as string).getTime() + 24 * 3_600_000 + 60_000));
    await h.drain();
    const open = await h.sql("system", (tx) =>
      rows<{ assignee_actor_id: string | null; assignee_role: string | null }>(
        tx,
        sql`SELECT a.assignee_actor_id, a.assignee_role FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${c.id} AND cr.requirement_id = ${REPORTS} AND a.status = 'open'`,
      ),
    );
    expect(open).toEqual([{ assignee_actor_id: null, assignee_role: "Grants manager" }]);
  });
});

/** Correcting a participant's address after a failed notice, and sending it again (wave 5). */
describe.skipIf(!hasDatabase())("sending a participant's notice again", () => {
  let h: Harness;
  let f: PartyFixture;
  beforeAll(async () => {
    h = await createHarness();
    f = await partyFixture(h);
  });
  afterAll(async () => {
    await h?.close();
  });

  it("corrects a participant's address after their notice bounced and sends it again there (wave 5)", async () => {
    const c = await f.start(f.marrow);
    const pat = await f.invite(f.marrow, "pat@bounce.ofrecord.test", "Pat Okafor");
    await h.drain();
    const [failed] = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM delivery_failures WHERE case_id = ${c.id} AND actor_id = ${pat.actor_id}`,
      ),
    );
    if (!failed) throw new Error("The bounce was not recorded.");
    const at = { project_id: f.projectId, case_id: c.id, delivery_failure_id: failed.id };
    const note = (
      await h.run<CaseDetail>("get-case", "admin", { project_id: f.projectId, case_id: c.id })
    ).delivery_failures;
    expect(Object.values(note)).toContainEqual(
      expect.objectContaining({
        delivery_failure_id: failed.id,
        address_correctable: true,
        // The address still bounces, so it goes again only once corrected (P-D2).
        address_failing: true,
        // The engine words what to do, and its own test pins it; the flags above say which.
        sentence: expect.any(String),
      }),
    );
    await expect(h.run("send-notice-again", "admin", at)).rejects.toMatchObject({
      status: 409,
      message: "Their address still bounces. Check it with them and correct it, or reassign.",
    });
    // An address another person holds is refused.
    await expect(
      h.run("send-notice-again", "admin", { ...at, email: h.people.reviewer.email }),
    ).rejects.toThrow("That address belongs to someone else in the organization.");
    const sent = await h.run<{ address: string; address_changed: boolean }>(
      "send-notice-again",
      "admin",
      { ...at, email: "Pat@Marrow.example" },
    );
    expect(sent).toEqual(
      expect.objectContaining({ address: "pat@marrow.example", address_changed: true }),
    );
    await h.drain();
    expect(f.mailTo("pat@marrow.example")).toHaveLength(1);
    const [stored] = await h.sql("system", (tx) =>
      rows<{ email: string }>(
        tx,
        sql`SELECT email FROM external_participants WHERE actor_id = ${pat.actor_id}`,
      ),
    );
    expect(stored?.email).toBe("pat@marrow.example");
    expect(await h.auditDetails("external_participant.address_corrected", pat.actor_id)).toEqual([
      expect.objectContaining({ from: "pat@bounce.ofrecord.test", to: "pat@marrow.example" }),
    ]);
  });

  it("gives a corrected address one owner when a member is invited at it meanwhile (runtime R1-14)", async () => {
    const c = await f.start(f.marrow);
    const sam = await f.invite(f.marrow, "sam@bounce.ofrecord.test", "Sam Reyes");
    await h.drain();
    const [failed] = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM delivery_failures WHERE case_id = ${c.id} AND actor_id = ${sam.actor_id}`,
      ),
    );
    if (!failed) throw new Error("The bounce was not recorded.");
    const address = "sam.reyes@marrow.example";
    const release = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    // Holds Sam's row, so the correction waits at its update, after it checked the address is free.
    const holding = h.sql("system", async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM external_participants WHERE actor_id = ${sam.actor_id} FOR UPDATE`,
      );
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const correcting = h.run("send-notice-again", "admin", {
      project_id: f.projectId,
      case_id: c.id,
      delivery_failure_id: failed.id,
      email: address,
    });
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    const inviting = h.run("invite-member", "admin", {
      email: address,
      grants: [{ role_id: await h.roleId("Viewer"), project_id: f.projectId }],
    });
    // The invitation either finishes, or waits behind the correction's lock on the participants.
    await Promise.race([
      inviting.catch(() => {}),
      untilWaiting(h, sql`wait_event_type = 'Lock'`, 2),
    ]);
    release.resolve();
    await holding;
    const settled = await Promise.allSettled([correcting, inviting]);
    expect(settled.filter((s) => s.status === "rejected")).toHaveLength(1);
    const owners = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT actor_id AS id FROM external_participants WHERE lower(email) = ${address}
            UNION ALL SELECT actor_id FROM members WHERE lower(email) = ${address}`,
      ),
    );
    expect(owners).toHaveLength(1);
  });
});
