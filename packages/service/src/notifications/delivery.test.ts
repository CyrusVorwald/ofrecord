import type { DeliveryReport } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { one, rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";
import { DELIVERY_REQUIREMENT_PREFIX } from "./delivery-queue.ts";

const DAY = 24 * 3_600_000;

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
    await h.close();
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
  ): DeliveryReport => ({
    reference: `${h.organization.organizationId}:${notice.id}`,
    providerMessageId: notice.provider_message_id,
    failure,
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
      name: "Delivery failed: Approval",
      status: "open",
      waitingOn: [h.people.requester.id],
    });
    const history = await h.run<{ items: { reason: string | null }[] }>(
      "get-case-history",
      "admin",
      { project_id: h.organization.projectId, case_id: at.case.id },
    );
    // The record says what happened; what to do is worded for each reader.
    expect(history.items.map((e) => e.reason)).toContain("Ada Approver's notice bounced.");
    const told = (await h.mailTo("requester")).at(-1);
    expect(told?.text).toContain(
      "Ada Approver's notice bounced. Check the address with them, or ask an admin to reassign Approval.",
    );
    const noteFor = async (person: Person) =>
      (
        await h.run<{
          delivery_failures: Record<
            string,
            { sentence: string; address: string | null; reassign_requirement_id: string | null }
          >;
        }>("get-case", person, { project_id: h.organization.projectId, case_id: at.case.id })
      ).delivery_failures[row?.raised_requirement_id as string];
    // The requester may not reassign, so is not offered it; a Member reads the address.
    expect(await noteFor("requester")).toEqual({
      sentence: `Ada Approver's notice to ${h.people.approver.email} bounced. Check the address with them, or ask an admin to reassign Approval. Acknowledge this once it is sorted out.`,
      address: h.people.approver.email,
      reassign_requirement_id: null,
    });
    // Whoever manages the Project's Assignments is offered Reassign on the approval.
    expect(await noteFor("admin")).toEqual({
      sentence: `Ada Approver's notice to ${h.people.approver.email} bounced. Check the address with them, or reassign Approval. Acknowledge this once it is sorted out.`,
      address: h.people.approver.email,
      reassign_requirement_id: "approval",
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

  it("drops a notice the provider refused at once as undeliverable and records it blocked", async () => {
    const email = h.ports.email;
    const original = email.send.bind(email);
    email.send = async (message) =>
      message.to[0]?.address === h.people.approver.email
        ? { refused: "blocked", said: "Inactive recipient." }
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
        "Ada Approver's notice was blocked. Check the address with them, or ask an admin to reassign Approval.",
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
      "Riley Requester marked their notice as spam. Ask them another way, or reassign Quote and justification.",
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
    const { link } = await h.linkFor("approver", "Approval is waiting on you.");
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
    expect((await requirementsOf(unopened.case.id)).map((r) => r.name)).toContain(
      "Notice not opened: Approval",
    );
    expect(await failures(opened.case.id)).toEqual([]);
    expect(await failures(read.case.id)).toEqual([]);
  });
});
