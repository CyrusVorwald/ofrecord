import { deliveryFailure } from "@ofrecord/engine";
import type { DeliveryReport } from "@ofrecord/ports";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isServiceError } from "../errors.ts";
import { one, rows } from "../session/index.ts";
import {
  asOwner,
  createHarness,
  type Harness,
  hasDatabase,
  type Person,
} from "../testing/harness.ts";
import { DELIVERY_REQUIREMENT_PREFIX } from "./delivery-queue.ts";
import { createNotice } from "./index.ts";

const DAY = 24 * 3_600_000;

/**
 * Runs once after the next read of a notice's provider message id returns, before the report's
 * next statement: a test settles a send there, between what the report reads.
 */
const between = vi.hoisted(() => ({ once: undefined as (() => Promise<void>) | undefined }));
vi.mock("../session/index.ts", async (load) => {
  const session = await load<typeof import("../session/index.ts")>();
  const textOf = (query: SQL) =>
    query.queryChunks.map((c) => (c as { value?: string[] }).value?.join("") ?? "").join("");
  return {
    ...session,
    one: async (...args: Parameters<typeof session.one>) => {
      const answered = await session.one(...args);
      const run = between.once;
      if (run && textOf(args[1]).includes("provider_message_id")) {
        between.once = undefined;
        await run();
      }
      return answered;
    },
  };
});

interface FailureRow {
  id: string;
  failure: string;
  actor_id: string;
  notification_id: string | null;
  magic_link_id: string | null;
  raised_requirement_id: string | null;
  said: string;
}

describe.skipIf(!hasDatabase())("delivery failures", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    await h.noticesAtOnce();
  });
  afterAll(async () => {
    await h?.close();
  });

  const failures = (caseId: string) =>
    h.sql("system", (tx) =>
      rows<FailureRow>(
        tx,
        sql`SELECT id, failure, actor_id, notification_id, magic_link_id, raised_requirement_id, said
              FROM delivery_failures WHERE case_id = ${caseId} ORDER BY created_at, id`,
      ),
    );

  /** The newest sent Assignment notice to `person` on the Case, with the provider's id. */
  const sentNotice = (caseId: string, person: Person) =>
    h.sql("system", (tx) =>
      one<{ id: string; provider_message_id: string }>(
        tx,
        sql`SELECT id, provider_message_id FROM notifications
             WHERE case_id = ${caseId} AND actor_id = ${h.people[person].id} AND sent_at IS NOT NULL AND assignment_id IS NOT NULL
             ORDER BY created_at DESC, id DESC LIMIT 1`,
      ),
    );

  const reportOf = (
    notice: { id: string; provider_message_id: string },
    failure: DeliveryReport["failure"] = "bounced",
    permanent = true,
  ): DeliveryReport => ({
    reference: `${h.organization.organizationId}:${notice.id}`,
    providerMessageId: notice.provider_message_id,
    failure,
    permanent,
    said: "HardBounce: The server was unable to deliver your message.",
    at: h.clock.now(),
  });

  const requirementsOf = async (caseId: string) =>
    (
      await h.run<{
        evaluation: {
          requirements: { id: string; name: string; status: string; waitingOn: string[] }[];
        };
      }>("get-case", "admin", { project_id: h.organization.projectId, case_id: caseId })
    ).evaluation.requirements;

  const deliveryFailed = async (person: Person = "admin") =>
    (
      await h.run<{ items: { id: string }[] }>("list-cases", person, {
        project_id: h.organization.projectId,
        delivery_failed: true,
      })
    ).items.map((c) => c.id);

  it("records a reported bounce once, as an event and an acknowledgement for the requester, in the engine's words", async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    const notice = await sentNotice(at.case.id, "approver");
    if (!notice) throw new Error("The approver was not told.");
    expect(await h.service.recordDeliveryReports([reportOf(notice)])).toBe(1);
    await h.drain();
    // The provider retries its report: nothing more is recorded.
    expect(await h.service.recordDeliveryReports([reportOf(notice)])).toBe(1);
    await h.drain();

    const [row, ...more] = await failures(at.case.id);
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      failure: "bounced",
      actor_id: h.people.approver.id,
      notification_id: notice.id,
      said: "HardBounce: The server was unable to deliver your message.",
    });
    expect(row?.raised_requirement_id).toBe(`${DELIVERY_REQUIREMENT_PREFIX}${row?.id}`);

    const raised = (await requirementsOf(at.case.id)).find(
      (r) => r.id === row?.raised_requirement_id,
    );
    expect(raised).toMatchObject({
      // Whose notice it was, so two people's failures never read the same.
      name: expect.stringMatching(/^Delivery failed: Approval, \S/),
      status: "open",
      waitingOn: [h.people.requester.id],
    });
    const history = await h.run<{ items: { reason: string | null }[] }>(
      "get-case-history",
      "admin",
      { project_id: h.organization.projectId, case_id: at.case.id },
    );
    // The record says what happened; what to do is worded for each reader.
    expect(history.items.map((e) => e.reason)).toContain(
      deliveryFailure.sentence("bounced", "Ada Approver"),
    );
    const told = (await h.mailTo("requester")).at(-1);
    expect(told?.text).toContain(
      `${deliveryFailure.sentence("bounced", "Ada Approver")} ${deliveryFailure.next("bounced", "Approval", false, "invite")}`,
    );
    const noteFor = async (person: Person) =>
      (
        await h.run<{
          delivery_failures: Record<
            string,
            {
              sentence: string;
              address: string | null;
              reassign_requirement_id: string | null;
              delivery_failure_id: string;
              may_send_again: boolean;
              address_correctable: boolean;
              address_failing: boolean;
              send_again_after: string | null;
            }
          >;
        }>("get-case", person, { project_id: h.organization.projectId, case_id: at.case.id })
      ).delivery_failures[row?.raised_requirement_id as string];
    // The requester may not reassign, so is not offered it; a Member reads the address.
    expect(await noteFor("requester")).toEqual({
      sentence: `${deliveryFailure.sentence("bounced", "Ada Approver", h.people.approver.email)} ${deliveryFailure.next("bounced", "Approval", false, "invite")} ${deliveryFailure.acknowledge}`,
      address: h.people.approver.email,
      reassign_requirement_id: null,
      delivery_failure_id: row?.id,
      may_send_again: false,
      address_correctable: false,
      address_failing: false,
      send_again_after: null,
    });
    // Whoever manages the Project's Assignments is offered Reassign on the approval, and not Send
    // again: a Member's address that still bounces waits for their invitation at the right one.
    expect(await noteFor("admin")).toEqual({
      sentence: `${deliveryFailure.sentence("bounced", "Ada Approver", h.people.approver.email)} ${deliveryFailure.next("bounced", "Approval", true, "invite")} ${deliveryFailure.acknowledge}`,
      address: h.people.approver.email,
      reassign_requirement_id: "approval",
      delivery_failure_id: row?.id,
      may_send_again: false,
      address_correctable: false,
      address_failing: false,
      send_again_after: null,
    });

    const events = await h.sql("system", (tx) =>
      rows<{ type: string; payload: Record<string, unknown> }>(
        tx,
        sql`SELECT type, payload FROM events WHERE case_id = ${at.case.id} AND type LIKE 'notice.%'`,
      ),
    );
    expect(events).toEqual([
      {
        type: "notice.bounced",
        payload: expect.objectContaining({
          actor_id: h.people.approver.id,
          requirement_id: "approval",
          failure: "bounced",
        }),
      },
    ]);
    expect(await h.auditDetails("notice.undelivered", row?.id as string)).toEqual([
      expect.objectContaining({ failure: "bounced", notification_id: notice.id }),
    ]);

    // Listed in Delivery failed until the requester acknowledges it.
    expect(await deliveryFailed()).toContain(at.case.id);
    expect(await deliveryFailed("requester")).toContain(at.case.id);
    await h.decide("requester", at.case.id, row?.raised_requirement_id as string, "Acknowledge");
    expect(await deliveryFailed()).not.toContain(at.case.id);
  });

  it("takes nothing from a report about a message OfRecord did not send as that notice", async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    const notice = await sentNotice(at.case.id, "approver");
    if (!notice) throw new Error("The approver was not told.");
    const report = reportOf(notice);
    const strays: DeliveryReport[] = [
      { ...report, providerMessageId: "someone-else" },
      { ...report, reference: undefined } as unknown as DeliveryReport,
      { ...report, reference: "not:a:reference" },
      { ...report, reference: `${crypto.randomUUID()}:${notice.id}` },
    ];
    expect(await h.service.recordDeliveryReports(strays)).toBe(0);
    await h.drain();
    expect(await failures(at.case.id)).toEqual([]);
  });

  it("asks for a report again when it arrives before its notice's send is recorded", async () => {
    const email = h.ports.email;
    const original = email.send.bind(email);
    let reached: (reference: string) => void = () => {};
    const sending = new Promise<string>((done) => {
      reached = done;
    });
    let answer: () => void = () => {};
    const gate = new Promise<void>((done) => {
      answer = done;
    });
    email.send = async (message) => {
      if (message.to[0]?.address !== h.people.approver.email) return original(message);
      reached(message.reference as string);
      await gate;
      return { providerMessageId: "m-early" };
    };
    try {
      const at = await h.purchaseToApproval();
      const draining = h.drain();
      const reference = await sending;
      const report: DeliveryReport = {
        reference,
        providerMessageId: "m-early",
        failure: "bounced",
        permanent: true,
        said: "HardBounce: early.",
        at: h.clock.now(),
      };
      // The provider took the message and reported it before its send was recorded.
      await expect(h.service.recordDeliveryReports([report])).rejects.toSatisfy((e) =>
        isServiceError(e, "unavailable"),
      );
      answer();
      await draining;
      expect(await h.service.recordDeliveryReports([report])).toBe(1);
      await h.drain();
      expect((await failures(at.case.id)).map((f) => f.failure)).toEqual(["bounced"]);
    } finally {
      answer();
      email.send = original;
    }
  });

  it("asks for a report again when its notice's send is recorded while the report is read", async () => {
    const email = h.ports.email;
    const original = email.send.bind(email);
    let reached: (reference: string) => void = () => {};
    const sending = new Promise<string>((done) => {
      reached = done;
    });
    let answer: () => void = () => {};
    const gate = new Promise<void>((done) => {
      answer = done;
    });
    email.send = async (message) => {
      if (message.to[0]?.address !== h.people.approver.email) return original(message);
      reached(message.reference as string);
      await gate;
      return { providerMessageId: "m-between" };
    };
    try {
      const at = await h.purchaseToApproval();
      const draining = h.drain();
      const report: DeliveryReport = {
        reference: await sending,
        providerMessageId: "m-between",
        failure: "bounced",
        permanent: true,
        said: "HardBounce: between.",
        at: h.clock.now(),
      };
      // The send is recorded just after the report first reads the notice.
      between.once = async () => {
        answer();
        await draining;
      };
      await expect(h.service.recordDeliveryReports([report])).rejects.toSatisfy((e) =>
        isServiceError(e, "unavailable"),
      );
      expect(await h.service.recordDeliveryReports([report])).toBe(1);
      await h.drain();
      expect((await failures(at.case.id)).map((f) => f.failure)).toEqual(["bounced"]);
    } finally {
      between.once = undefined;
      answer();
      email.send = original;
    }
  });

  it("drops a notice the provider refused at once as undeliverable and records it blocked", async () => {
    const email = h.ports.email;
    const original = email.send.bind(email);
    email.send = async (message) =>
      message.to[0]?.address === h.people.approver.email
        ? { refused: "blocked", permanent: true, said: "Inactive recipient." }
        : original(message);
    try {
      const at = await h.purchaseToApproval();
      await h.drain();
      const dropped = await h.sql("system", (tx) =>
        rows<{ drop_reason: string | null }>(
          tx,
          sql`SELECT drop_reason FROM notifications WHERE case_id = ${at.case.id} AND actor_id = ${h.people.approver.id} AND assignment_id IS NOT NULL`,
        ),
      );
      expect(dropped.map((n) => n.drop_reason)).toEqual(["undeliverable"]);
      const [row] = await failures(at.case.id);
      expect(row).toMatchObject({ failure: "blocked", said: "Inactive recipient." });
      expect((await h.mailTo("requester")).at(-1)?.text).toContain(
        `${deliveryFailure.sentence("blocked", "Ada Approver")} ${deliveryFailure.next("blocked", "Approval", false, "invite")}`,
      );
      // A nudge, not a gate: the approval still ends the case with the acknowledgement open.
      const ended = await h.decide<{ case: { final_state: string | null } }>(
        "approver",
        at.case.id,
        "approval",
        "Approve",
      );
      expect(ended.case.final_state).toBe("approved");
    } finally {
      email.send = original;
    }
  });

  it("asks those who manage assignments when the requester's own notice failed, and never raises on a raised one", async () => {
    const started = await h.purchaseToApproval({ vendor: "Fabrikam" });
    await h.decide("approver", started.case.id, "approval", "Return", { rationale: "A quote." });
    await h.drain();
    const own = await sentNotice(started.case.id, "requester");
    if (!own) throw new Error("The requester was not told.");
    await h.service.recordDeliveryReports([reportOf(own, "complained")]);
    await h.drain();
    const [first] = await failures(started.case.id);
    expect(first?.failure).toBe("complained");
    const raised = (await requirementsOf(started.case.id)).find(
      (r) => r.id === first?.raised_requirement_id,
    );
    expect(raised?.waitingOn).toEqual([h.people.admin.id]);
    expect((await h.mailTo("admin")).at(-1)?.text).toContain(
      `${deliveryFailure.sentence("complained", "Riley Requester")} ${deliveryFailure.next("complained", "Quote", true)}`,
    );
    // The Admin's own notice of that acknowledgement bounces too: recorded, never raised again.
    const second = await sentNotice(started.case.id, "admin");
    if (!second) throw new Error("The Admin was not told.");
    await h.service.recordDeliveryReports([reportOf(second)]);
    await h.drain();
    const rowsNow = await failures(started.case.id);
    expect(rowsNow).toHaveLength(2);
    expect(rowsNow[1]?.raised_requirement_id).toBeNull();
  });

  it("records a link not opened before it expired, and not one that was opened or whose case was read", async () => {
    const unopened = await h.purchaseToApproval({ vendor: "Contoso" });
    const opened = await h.purchaseToApproval({ vendor: "Tailspin" });
    const read = await h.purchaseToApproval({ vendor: "Woodgrove" });
    await h.drain();
    const { link } = await h.linkFor("approver", "approval");
    expect(link.caseId).toBe(read.case.id);
    await h.run("mark-case-read", "approver", {
      project_id: h.organization.projectId,
      case_id: read.case.id,
      read_through: h.clock.now().toISOString(),
    });
    const secrets = (await h.mailTo("approver")).map((m) => h.linkIn(m));
    for (const secret of secrets) {
      const resolved = await h.service.resolveMagicLink(secret);
      if (resolved.ok && resolved.link.caseId === opened.case.id)
        await h.service.markLinkOpened(resolved.link);
    }
    h.clock.advance(31 * DAY);
    await h.drain();
    const [row] = await failures(unopened.case.id);
    expect(row).toMatchObject({ failure: "unopened", notification_id: null });
    expect(row?.magic_link_id).toBeTruthy();
    expect(
      (await requirementsOf(unopened.case.id)).some((r) =>
        r.name.startsWith("Notice not opened: Approval, "),
      ),
    ).toBe(true);
    expect(await failures(opened.case.id)).toEqual([]);
    expect(await failures(read.case.id)).toEqual([]);
  });

  /** A notice of `kind` to `person` on the Case, as the System makes one, then sent. */
  const noticeTo = async (caseId: string, person: Person, kind: "reminder" | "assigned") => {
    const [system] = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT system_actor_id AS id FROM organizations WHERE id = ${h.organization.organizationId}`,
      ),
    );
    const [assignment] = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT a.id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${caseId} AND a.status = 'open' AND cr.requirement_id = 'approval' LIMIT 1`,
      ),
    );
    const id = await h.sql("system", (tx) =>
      createNotice(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: system?.id as string,
          now: h.clock.now(),
        },
        {
          kind,
          key: `test:${kind}:${crypto.randomUUID()}`,
          actorId: h.people[person].id,
          projectId: h.organization.projectId,
          caseId,
          assignmentId: assignment?.id as string,
        },
      ),
    );
    await h.drain();
    const [row] = await h.sql("system", (tx) =>
      rows<{ sent_at: Date | null; drop_reason: string | null }>(
        tx,
        sql`SELECT sent_at, drop_reason FROM notifications WHERE id = ${id}`,
      ),
    );
    return row;
  };

  const addressState = (address: string) =>
    h.sql("system", (tx) =>
      one<{
        state: string;
        cleared_at: Date | null;
        permanent: boolean;
        transient_failures: number;
      }>(
        tx,
        sql`SELECT state, cleared_at, permanent, transient_failures FROM email_addresses WHERE address = ${address.toLowerCase()}`,
      ),
    );

  it("keeps a failure on the address, stops reminders to it, and sends the notice again only once the address changes", async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    const notice = await sentNotice(at.case.id, "approver");
    if (!notice) throw new Error("The approver was not told.");
    await h.service.recordDeliveryReports([reportOf(notice)]);
    await h.drain();
    expect(await addressState(h.people.approver.email)).toMatchObject({
      state: "bounced",
      cleared_at: null,
    });
    // A reminder to the bouncing address is dropped; a notice that newly asks is still tried.
    expect(await noticeTo(at.case.id, "approver", "reminder")).toMatchObject({
      sent_at: null,
      drop_reason: "address_suppressed",
    });
    expect((await noticeTo(at.case.id, "approver", "assigned"))?.sent_at).not.toBeNull();

    const [failure] = await failures(at.case.id);
    const send = (person: Person, extra: Record<string, unknown> = {}) =>
      h.run<{ notification_id: string; address: string; address_changed: boolean }>(
        "send-notice-again",
        person,
        {
          project_id: h.organization.projectId,
          case_id: at.case.id,
          delivery_failure_id: failure?.id,
          ...extra,
        },
      );
    // Only whoever manages the Project's assignments may; a Member's address is not changed here.
    await expect(send("requester")).rejects.toThrow();
    await expect(send("admin", { email: "elsewhere@example.test" })).rejects.toThrow(
      "A member's address comes from their invitation. Invite them at the right address, or reassign.",
    );
    // The address still bounces, so nothing goes to it again unchanged (P-D2): a conflict, 409.
    await expect(send("admin")).rejects.toMatchObject({
      status: 409,
      message:
        "Their address still bounces. Check it with them, then invite them at the right one, or reassign.",
    });
    // Once their membership carries an address that works (no operation changes it; the owner
    // stands in for that here), the notice goes there.
    const fixed = `fixed-${h.people.approver.email}`.toLowerCase();
    await asOwner(
      h,
      ["members"],
      sql`UPDATE members SET email = ${fixed} WHERE actor_id = ${h.people.approver.id}`,
    );
    const sent = await send("admin");
    expect(sent).toMatchObject({ address: fixed, address_changed: false });
    await h.drain();
    expect(await h.auditDetails("notice.sent_again", failure?.id as string)).toEqual([
      expect.objectContaining({ notification_id: sent.notification_id, address_changed: false }),
    ]);
    // The old address keeps its bounce; reminders reach the new one.
    expect((await addressState(h.people.approver.email))?.cleared_at).toBeNull();
    const again = await noticeTo(at.case.id, "approver", "reminder");
    expect(again).toMatchObject({ drop_reason: null });
    await asOwner(
      h,
      ["members"],
      sql`UPDATE members SET email = ${h.people.approver.email} WHERE actor_id = ${h.people.approver.id}`,
    );
  });

  /** Clears the approver's address, as a send again would, so a test starts from a working address. */
  const clearApprover = () =>
    asOwner(
      h,
      ["email_addresses"],
      sql`UPDATE email_addresses SET cleared_at = now(), cleared_by_actor_id = ${h.people.admin.id}
           WHERE address = ${h.people.approver.email.toLowerCase()} AND cleared_at IS NULL`,
    );

  it("takes a soft bounce as the address's for now: reminders stop only after the third, and the notice goes again unchanged after an hour", async () => {
    await clearApprover();
    const at = await h.purchaseToApproval();
    await h.drain();
    const notice = await sentNotice(at.case.id, "approver");
    if (!notice) throw new Error("The approver was not told.");
    // A full mailbox, which SES reports only once it has stopped retrying (P-D2).
    await h.service.recordDeliveryReports([reportOf(notice, "bounced", false)]);
    await h.drain();
    expect(await addressState(h.people.approver.email)).toMatchObject({
      state: "bounced",
      permanent: false,
      transient_failures: 1,
    });
    // One soft bounce does not silence the address: its reminders still go.
    expect(await noticeTo(at.case.id, "approver", "reminder")).toMatchObject({ drop_reason: null });
    const [failure] = await failures(at.case.id);
    const note = (
      await h.run<{
        delivery_failures: Record<
          string,
          { sentence: string; may_send_again: boolean; send_again_after: string | null }
        >;
      }>("get-case", "admin", { project_id: h.organization.projectId, case_id: at.case.id })
    ).delivery_failures[failure?.raised_requirement_id as string];
    expect(note).toMatchObject({
      sentence: `${deliveryFailure.sentence("bounced", "Ada Approver", h.people.approver.email, false)} ${deliveryFailure.next("bounced", "Approval", true, "later")} ${deliveryFailure.acknowledge}`,
      may_send_again: true,
      send_again_after: new Date(h.clock.now().getTime() + 3_600_000).toISOString(),
    });
    const send = () =>
      h.run<{ address: string }>("send-notice-again", "admin", {
        project_id: h.organization.projectId,
        case_id: at.case.id,
        delivery_failure_id: failure?.id,
      });
    // Within the hour the provider's retries just failed: not again yet.
    await expect(send()).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(
        /^Their notice could not be delivered for now\. Send it again after /,
      ),
    });
    h.clock.advance(3_600_001);
    // A member's own address, unchanged: the soft failure allows it.
    expect(await send()).toMatchObject({ address: h.people.approver.email.toLowerCase() });
    expect((await addressState(h.people.approver.email))?.cleared_at).not.toBeNull();
  });

  it("counts one soft bounce once on the address, however often the provider reports it (runtime R1-3)", async () => {
    await clearApprover();
    const at = await h.purchaseToApproval();
    await h.drain();
    const notice = await sentNotice(at.case.id, "approver");
    if (!notice) throw new Error("The approver was not told.");
    // SNS delivers at least once: the same report again, after the first was recorded.
    for (let i = 0; i < 2; i++) {
      await h.service.recordDeliveryReports([reportOf(notice, "bounced", false)]);
      await h.drain();
    }
    expect((await addressState(h.people.approver.email))?.transient_failures).toBe(1);
    expect(await failures(at.case.id)).toHaveLength(1);
  });

  it("marks the address permanently failing when a hard bounce follows a soft one for the same notice (runtime R1-3)", async () => {
    await clearApprover();
    const at = await h.purchaseToApproval();
    await h.drain();
    const notice = await sentNotice(at.case.id, "approver");
    if (!notice) throw new Error("The approver was not told.");
    await h.service.recordDeliveryReports([reportOf(notice, "bounced", false)]);
    await h.drain();
    expect((await addressState(h.people.approver.email))?.permanent).toBe(false);
    // The provider gives up on the mailbox: the same failure, now permanent.
    await h.service.recordDeliveryReports([reportOf(notice, "bounced", true)]);
    await h.drain();
    expect(await addressState(h.people.approver.email)).toMatchObject({
      state: "bounced",
      permanent: true,
    });
    // The failure itself stays recorded once.
    expect(await failures(at.case.id)).toHaveLength(1);
  });

  it("leaves an address cleared after a hard bounce cleared when that bounce is reported again (runtime R1-3)", async () => {
    await clearApprover();
    const at = await h.purchaseToApproval();
    await h.drain();
    const notice = await sentNotice(at.case.id, "approver");
    if (!notice) throw new Error("The approver was not told.");
    await h.service.recordDeliveryReports([reportOf(notice, "bounced", false)]);
    await h.drain();
    await h.service.recordDeliveryReports([reportOf(notice, "bounced", true)]);
    await h.drain();
    expect((await addressState(h.people.approver.email))?.permanent).toBe(true);
    // An administrator clears the address, as sending again to it does.
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE email_addresses SET cleared_at = ${h.clock.now()}, cleared_by_actor_id = ${h.people.admin.id}
             WHERE address = ${h.people.approver.email.toLowerCase()}`,
      ),
    );
    // SNS delivers the hard bounce again.
    await h.service.recordDeliveryReports([reportOf(notice, "bounced", true)]);
    await h.drain();
    expect((await addressState(h.people.approver.email))?.cleared_at).not.toBeNull();
  });

  it("audits a notice about no Assignment undelivered once, however often it is reported (runtime R1-3)", async () => {
    await clearApprover();
    const at = await h.purchaseToApproval();
    // A notice about the case but no Assignment, sent: a reply in a comment thread, say.
    const [system] = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT system_actor_id AS id FROM organizations WHERE id = ${h.organization.organizationId}`,
      ),
    );
    const mention = await h.sql("system", async (tx) => {
      const id = await createNotice(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: system?.id as string,
          now: h.clock.now(),
        },
        {
          kind: "replied",
          key: `test:replied:${crypto.randomUUID()}`,
          actorId: h.people.approver.id,
          projectId: h.organization.projectId,
          caseId: at.case.id,
          assignmentId: null,
        },
      );
      const sent = { id: id as string, provider_message_id: `test-${crypto.randomUUID()}` };
      await tx.execute(
        sql`UPDATE notifications SET sent_at = ${h.clock.now()}, provider_message_id = ${sent.provider_message_id} WHERE id = ${sent.id}`,
      );
      return sent;
    });
    for (let i = 0; i < 2; i++) {
      await h.service.recordDeliveryReports([reportOf(mention, "bounced", false)]);
      await h.drain();
    }
    expect(await h.auditDetails("notice.undelivered", mention.id)).toHaveLength(1);
    expect((await addressState(h.people.approver.email))?.transient_failures).toBe(1);
    // A hard bounce after it still makes the address permanently failing.
    await h.service.recordDeliveryReports([reportOf(mention, "bounced", true)]);
    await h.drain();
    expect((await addressState(h.people.approver.email))?.permanent).toBe(true);
    // The escalation is an entry of its own, permanent.
    expect(
      (await h.auditDetails("notice.undelivered", mention.id)).map((d) => d.permanent),
    ).toEqual([false, true]);
  });

  it("sends a failed notice again once, however often it is asked before it goes", async () => {
    await clearApprover();
    const at = await h.purchaseToApproval();
    await h.drain();
    const notice = await sentNotice(at.case.id, "approver");
    if (!notice) throw new Error("The approver was not told.");
    await h.service.recordDeliveryReports([reportOf(notice, "bounced", false)]);
    await h.drain();
    const [failure] = await failures(at.case.id);
    h.clock.advance(3_600_001);
    const send = () =>
      h.run<{ notification_id: string }>("send-notice-again", "admin", {
        project_id: h.organization.projectId,
        case_id: at.case.id,
        delivery_failure_id: failure?.id,
      });
    const resent = () =>
      h.sql("system", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM notifications WHERE kind = 'resent' AND detail->>'delivery_failure_id' = ${failure?.id as string}`,
        ),
      );
    const mailed = async () => (await h.mailTo("approver")).length;
    const before = await mailed();
    // A second press a second later, after the first answered, before its notice went.
    const first = await send();
    h.clock.advance(1_000);
    expect(await send()).toEqual(first);
    await h.drain();
    expect(await resent()).toHaveLength(1);
    expect(await mailed()).toBe(before + 1);
    // Once it went, asking again sends it again.
    const second = await send();
    expect(second.notification_id).not.toBe(first.notification_id);
    await h.drain();
    expect(await resent()).toHaveLength(2);
    expect(await mailed()).toBe(before + 2);
  });

  it("stops chasing an address after three soft bounces in a row, and a hard one stops it at once", async () => {
    await clearApprover();
    // Three notices on three cases, each soft-bounced: three in a row reach the address.
    let at = await h.purchaseToApproval();
    let notice: Awaited<ReturnType<typeof sentNotice>>;
    for (let i = 0; i < 3; i++) {
      if (i > 0) at = await h.purchaseToApproval();
      await h.drain();
      notice = await sentNotice(at.case.id, "approver");
      if (!notice) throw new Error("The approver was not told.");
      await h.service.recordDeliveryReports([reportOf(notice, "bounced", false)]);
      await h.drain();
      expect((await addressState(h.people.approver.email))?.transient_failures).toBe(i + 1);
      // Reminders still go after one or two; the third stops them.
      expect((await noticeTo(at.case.id, "approver", "reminder"))?.drop_reason).toBe(
        i < 2 ? null : "address_suppressed",
      );
    }
    if (!notice) throw new Error("No notice.");

    // A hard bounce after soft ones stands for good, and a later soft one does not soften it.
    await h.service.recordDeliveryReports([reportOf(notice, "blocked", true)]);
    await h.drain();
    expect(await addressState(h.people.approver.email)).toMatchObject({
      state: "blocked",
      permanent: true,
    });
  });

  it("never sends again to someone who marked the notice as spam, and keeps the complaint over a later bounce", async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    const notice = await sentNotice(at.case.id, "approver");
    if (!notice) throw new Error("The approver was not told.");
    await h.service.recordDeliveryReports([reportOf(notice, "complained")]);
    await h.drain();
    await h.service.recordDeliveryReports([reportOf(notice, "bounced")]);
    await h.drain();
    expect((await addressState(h.people.approver.email))?.state).toBe("complained");
    const [complaint] = (await failures(at.case.id)).filter((f) => f.failure === "complained");
    await expect(
      h.run("send-notice-again", "admin", {
        project_id: h.organization.projectId,
        case_id: at.case.id,
        delivery_failure_id: complaint?.id,
      }),
    ).rejects.toThrow(
      "They marked the notice as spam. Ask them another way before sending it again.",
    );
  });
});
