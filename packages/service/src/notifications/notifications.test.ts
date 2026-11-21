import { randomBytes } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { notificationDropReasons } from "@ofrecord/db/schema";
import {
  formatDate,
  noticeConcerns,
  noticeFooter,
  noticeLead,
  trackRecordSentence,
} from "@ofrecord/engine";
import type { OutboundEmail } from "@ofrecord/ports";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { heldNoticeKinds } from "@ofrecord/schemas/lists";
import { formatNumber } from "@ofrecord/schemas/number-format";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { repairProjections } from "../cases/projections.ts";
import { enqueue } from "../jobs/queue.ts";
import { rows } from "../session/index.ts";
import { setDecimalPlaces } from "../testing/decimal-places.ts";
import { createHarness, type Harness, hasDatabase, noticeIdOf } from "../testing/harness.ts";
import { noticesOf, type PartyFixture, partyFixture } from "../testing/participants.ts";
import { sendDigests } from "./digest.ts";
import { createNotice, SEND_NOTIFICATION_JOB } from "./index.ts";

const DAY = 24 * 3_600_000;

interface NoticeRow {
  id: string;
  kind: string;
  actor_id: string;
  assignment_id: string | null;
  sent_at: Date | null;
  send_after: Date;
  dropped_at: Date | null;
  drop_reason: string | null;
  provider_message_id: string | null;
  detail: Record<string, unknown>;
}

describe.skipIf(!hasDatabase())("notifications", () => {
  let h: Harness;
  let objectId: string;
  /** The Admin acting now. */
  const adminScope = () => ({
    organizationId: h.organization.organizationId,
    actorId: h.people.admin.id,
    now: h.clock.now(),
  });
  beforeAll(async () => {
    h = await createHarness();
    objectId = (await h.installPurchaseRequest()).objectId;
    // These tests read each notice as sent at once, not held for the daily summary.
    await h.noticesAtOnce();
  });
  afterAll(async () => {
    await h?.close();
  });

  const projectId = () => h.organization.projectId;
  const notices = (caseId: string) =>
    h.sql("system", (tx) =>
      rows<NoticeRow & { requirement_id: string | null }>(
        tx,
        sql`SELECT n.id, n.kind, n.actor_id, n.assignment_id, n.sent_at, n.send_after, n.dropped_at, n.drop_reason, n.provider_message_id, n.detail, cr.requirement_id
              FROM notifications n
              LEFT JOIN assignments a ON a.id = n.assignment_id
              LEFT JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE n.case_id = ${caseId} AND n.kind NOT IN ('decided', 'commented') ORDER BY n.id`,
      ),
    );

  const messageOf = (notice: { id: string }): OutboundEmail[] =>
    h.ports.email.sent.filter((m) => noticeIdOf(m) === notice.id);

  /** Every drop reason some test below saw; the last test checks none was left out. */
  const droppedFor = new Set<string>();
  const expectDropped = (n: NoticeRow, reason: (typeof notificationDropReasons)[number]) => {
    expect(n.drop_reason).toBe(reason);
    expect(n.dropped_at).toBeTruthy();
    expect(n.sent_at).toBeNull();
    expect(messageOf(n)).toEqual([]);
    droppedFor.add(reason);
  };

  it("sends one notice per eligible person, each with a link that opens, the Case's facts, and threading headers", async () => {
    await h.grantRole("admin", "Finance");
    const dueAt = new Date(h.clock.now().getTime() + DAY * 3);
    const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(
      dueAt,
    );
    // The day, never the rule, and nothing relative, since mail is read later (wave 7, outside O4).
    const due = `Due ${weekday} ${formatDate(dueAt)}.`;
    const c = await h.submittedPurchase({ vendor: "Northwind Traders" });
    await h.drain();
    const sent = await notices(c.id);
    const who = sent.map((n) => `${n.requirement_id}:${n.actor_id}:${n.kind}`).sort();
    expect(who).toEqual(
      [
        `budget:${h.people.admin.id}:assigned`,
        `budget:${h.people.reviewer.id}:assigned`,
        `legal:${h.people.reviewer.id}:assigned`,
      ].sort(),
    );
    for (const n of sent) {
      expect(n.sent_at).toBeTruthy();
      expect(n.provider_message_id).toBeTruthy();
      const [message] = messageOf(n);
      if (!message) throw new Error("A notice was not sent.");
      const resolved = await h.service.resolveMagicLink(h.linkIn(message));
      expect(resolved.ok && resolved.link.assignmentId).toBe(n.assignment_id);
      expect(message.headers?.References).toBe(`<case-${c.id}@localhost:3000>`);
      expect(message.headers?.["In-Reply-To"]).toBe(`<case-${c.id}@localhost:3000>`);
    }
    const budget = messageOf(
      sent.find((n) => n.requirement_id === "budget" && n.actor_id === h.people.reviewer.id) as {
        id: string;
      },
    )[0] as OutboundEmail;
    expect(budget.to).toEqual([{ address: "reviewer@example.com", name: "Rowan Reviewer" }]);
    expect(budget.subject).toBe("Review: Northwind Traders, 30,000.00 USD");
    // The template's quote checks find a concern on a quote with no text, and the notice that
    // asks to decide names each beside how often reviewers agreed with it (clarity critique,
    // decider).
    const none = trackRecordSentence({ hits: 0, scored: 0 });
    expect(
      budget.text.startsWith(
        `${noticeLead("assigned", { requirement: "Budget review", caseNumber: 1 })[0]}\n${due}\n\n${noticeConcerns(2)}\n- Quoted vendor. ${none}\n- Quoted amount. ${none}\n\nNorthwind Traders\n`,
      ),
    ).toBe(true);
    // Item titles the case, so its fact is not repeated; the vendor's is (OWN-4).
    expect(budget.text).not.toContain("Item:");
    expect(budget.text).toContain("Vendor: Northwind Traders");
    expect(budget.text).toContain("Amount: 30,000.00 USD");
    expect(budget.text).toContain("Reason for the purchase: New laptops");
    expect(budget.text).toContain(
      `You can decide from this link until ${formatDate(new Date(h.clock.now().getTime() + DAY * 30))}.`,
    );
    expect(budget.text).toContain(`Purchase request, Case ${c.number}. Started by Riley Requester`);
    expect(budget.text).toContain("Review and decide\nhttp");
    expect(budget.html).toContain(">Review and decide</a>");
    expect(budget.text).toContain("Not Rowan Reviewer? Please ignore this email.");
    // Why it came and that a reply goes nowhere; a decision's notice offers no unsubscribe (ET-7).
    expect(budget.text).toContain(noticeFooter.why("assigned", { requirement: "Budget review" }));
    expect(budget.text).toContain(noticeFooter.noReply);
    expect(budget.headers?.["List-Unsubscribe"]).toBeUndefined();
    expect(budget.html).toContain("Northwind Traders");
  });

  it("names the exact amount in a notice's subject and facts, whatever decimal places its attribute shows (I18-2)", async () => {
    await setDecimalPlaces(h, objectId, "amount", 0);
    try {
      const c = await h.submittedPurchase({ vendor: "Exact Supplies", amount: "1250.5" });
      await h.drain();
      const sent = await notices(c.id);
      const notice = sent.find((n) => n.requirement_id === "budget");
      const [message] = notice ? messageOf(notice) : [];
      const exact = formatNumber("1250.5", { currency: "USD" });
      expect(message?.subject).toBe(`Review: Exact Supplies, ${exact}`);
      expect(message?.text).toContain(`Amount: ${exact}`);
    } finally {
      await setDecimalPlaces(h, objectId, "amount", null);
    }
  });

  it("does not tell the acting Actor about an Assignment their own command opened", async () => {
    const started = await h.startPurchase({ amount: "10", vendor: "Pens", reason: "Pens" });
    await h.drain();
    const own = await notices(started.case.id);
    expect(own.filter((n) => n.actor_id === h.people.requester.id)).toEqual([]);
    await h.run("add-requirement", "admin", {
      project_id: projectId(),
      case_id: started.case.id,
      reason: "Admin checks the pens.",
      requirement: {
        id: "pen-check",
        name: "Pen check",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { members: ["admin@example.com", "approver@example.com"] },
      },
    });
    await h.drain();
    const added = (await notices(started.case.id)).filter((n) => n.requirement_id === "pen-check");
    expect(added.map((n) => n.actor_id)).toEqual([h.people.approver.id]);
  });

  it("creates no second notice for the same key", async () => {
    const c = await h.submittedPurchase();
    const [first] = await notices(c.id);
    if (!first) throw new Error("No notice.");
    const again = await h.sql("admin", (tx) =>
      createNotice(tx, adminScope(), {
        kind: first.kind as "assigned",
        key: `${first.kind}:${first.assignment_id}:${first.actor_id}`,
        actorId: first.actor_id,
        projectId: projectId(),
        caseId: c.id,
        assignmentId: first.assignment_id,
      }),
    );
    expect(again).toBeNull();
    const same = (await notices(c.id)).filter(
      (n) => n.assignment_id === first.assignment_id && n.actor_id === first.actor_id,
    );
    expect(same).toHaveLength(1);
    await h.drain();
  });

  it("drops a notice as closed when its Assignment closed before the job ran", async () => {
    const c = await h.submittedPurchase();
    await h.decide("reviewer", c.id, "budget", "Approve");
    await h.drain();
    const budget = (await notices(c.id)).filter((n) => n.requirement_id === "budget");
    expect(budget.length).toBeGreaterThan(0);
    for (const n of budget) expectDropped(n, "closed");
  });

  it("drops a notice as case ended when the Case was closed before the job ran", async () => {
    const c = await h.submittedPurchase();
    await h.run("close-case", "admin", {
      project_id: projectId(),
      case_id: c.id,
      reason: "Bought elsewhere.",
    });
    await h.drain();
    const open = (await notices(c.id)).filter((n) => n.kind === "assigned");
    expect(open.length).toBeGreaterThan(0);
    for (const n of open) expectDropped(n, "case_ended");
  });

  it("drops a notice the mail provider refused at once as undeliverable (delivery.test.ts)", async () => {
    const email = h.ports.email;
    const original = email.send.bind(email);
    email.send = async () => ({ refused: "bounced", permanent: true, said: "Simulated." });
    try {
      const c = await h.submittedPurchase();
      await h.drain();
      const refused = (await notices(c.id)).filter((n) => n.drop_reason === "undeliverable");
      expect(refused.length).toBeGreaterThan(0);
      for (const notice of refused) expectDropped(notice, "undeliverable");
    } finally {
      email.send = original;
    }
  });

  it("drops a reminder to an address whose mail bounced, and sends one again once it is cleared", async () => {
    const c = await h.submittedPurchase();
    await h.drain();
    const address = h.people.reviewer.email.toLowerCase();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO email_addresses (id, organization_id, address, state, failed_at, permanent, created_by_actor_id)
            VALUES (gen_random_uuid(), ${h.organization.organizationId}, ${address}, 'bounced', now(), true, ${h.people.admin.id})
            ON CONFLICT (organization_id, address) DO UPDATE SET state = 'bounced', cleared_at = NULL, cleared_by_actor_id = NULL`,
      ),
    );
    const budget = (await notices(c.id)).find(
      (n) => n.actor_id === h.people.reviewer.id && n.requirement_id === "budget",
    );
    const remind = () =>
      h.sql("admin", (tx) =>
        createNotice(tx, adminScope(), {
          kind: "reminder",
          key: `reminder:${randomBytes(8).toString("hex")}`,
          actorId: h.people.reviewer.id,
          projectId: projectId(),
          caseId: c.id,
          assignmentId: budget?.assignment_id ?? null,
        }),
      );
    const id = await remind();
    await h.drain();
    expectDropped(
      (await notices(c.id)).find((n) => n.id === id) as NoticeRow,
      "address_suppressed",
    );
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE email_addresses SET cleared_at = now(), cleared_by_actor_id = ${h.people.admin.id} WHERE address = ${address}`,
      ),
    );
    const again = await remind();
    await h.drain();
    expect((await notices(c.id)).find((n) => n.id === again)?.sent_at).not.toBeNull();
  });

  it("drops a notice as no email when its recipient is no longer an active Member", async () => {
    const c = await h.submittedPurchase();
    await h.drain();
    const id = await h.sql("admin", (tx) =>
      createNotice(tx, adminScope(), {
        kind: "job_failed",
        key: `job_failed:${randomBytes(8).toString("hex")}:${h.people.requester.id}`,
        actorId: h.people.requester.id,
        projectId: projectId(),
        caseId: c.id,
        assignmentId: null,
        detail: { what: "track the deadline for Budget review", attempts: 3 },
      }),
    );
    const restore = await h.removeMember("requester");
    try {
      await h.drain();
    } finally {
      await restore();
    }
    const notice = (await notices(c.id)).find((n) => n.id === id);
    expectDropped(notice as NoticeRow, "no_email");
  });

  it("drops a notice as not eligible when the recipient's grant was revoked before it was sent", async () => {
    const c = await h.submittedPurchase();
    await h.revokeGrants("admin", { role: "Finance" });
    await h.drain();
    const admin = (await notices(c.id)).filter((n) => n.actor_id === h.people.admin.id);
    expect(admin).toHaveLength(1);
    expectDropped(admin[0] as NoticeRow, "not_eligible");
    const reviewer = (await notices(c.id)).filter((n) => n.actor_id === h.people.reviewer.id);
    expect(reviewer.every((n) => n.sent_at !== null)).toBe(true);
    // Granted the Role again, they are told after all, once.
    await h.grantRole("admin", "Finance");
    const again = (await notices(c.id)).filter((n) => n.actor_id === h.people.admin.id);
    expect(again.map((n) => `${n.kind}:${n.requirement_id}:${n.drop_reason}`)).toEqual([
      "assigned:budget:not_eligible",
      "assigned:budget:null",
    ]);
    expect(again[1]?.sent_at).toBeTruthy();
    expect(messageOf(again[1] as NoticeRow)).toHaveLength(1);
    // The later tests expect the admin without Finance.
    await h.revokeGrants("admin", { role: "Finance" });
  });

  it("sends a Return to the requester with who returned it and why", async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    await h.decide("approver", at.case.id, "approval", "Return", {
      rationale: "We need a second quote.",
    });
    await h.drain();
    const returned = (await notices(at.case.id)).filter((n) => n.kind === "returned");
    expect(returned.map((n) => n.actor_id)).toEqual([h.people.requester.id]);
    expect(returned[0]?.detail).toEqual({
      by_actor_id: h.people.approver.id,
      rationale: "We need a second quote.",
      from_requirement_id: "approval",
    });
    const [message] = messageOf(returned[0] as NoticeRow);
    expect(message?.subject).toBe("Returned: Northwind, 30,000.00 USD");
    const [returnedLine, openAgain] = noticeLead("returned", {
      requirement: "Quote",
      caseNumber: at.case.number,
      returned: {
        byName: "Ada Approver",
        fromName: "Approval",
        rationale: "We need a second quote.",
      },
    });
    expect(message?.text).toContain(returnedLine);
    expect(message?.text).toContain(openAgain);
    h.linkIn(message as OutboundEmail);
  });

  it("names in a notice only the records its recipient may read", async () => {
    const supplier = await h.run<{ id: string }>("create-object", "admin", {
      project_id: projectId(),
      name: "Supplier",
      plural_name: "Suppliers",
      slug: "notice-supplier",
    });
    await h.run("create-attribute", "admin", {
      object_id: supplier.id,
      name: "Name",
      slug: "name",
      type: "text",
    });
    const fabrikam = await h.run<{ id: string }>("create-record", "admin", {
      object_id: supplier.id,
      values: { name: "Fabrikam" },
    });
    const { objectId } = await h.installPurchaseRequest();
    await h.run("create-attribute", "admin", {
      object_id: objectId,
      name: "Supplier",
      slug: "supplier",
      type: "record_reference",
      config: { object_id: supplier.id },
    });
    const at = await h.purchaseToApproval();
    await h.run("update-record", "admin", {
      record_id: at.case.record_id,
      values: { supplier: { record_id: fabrikam.id } },
    });
    await h.drain();
    await h.decide("approver", at.case.id, "approval", "Return", { rationale: "A quote." });
    await h.drain();
    const returned = (await notices(at.case.id)).filter((n) => n.kind === "returned");
    const [message] = messageOf(returned[0] as NoticeRow);
    expect(message?.text).toContain("Supplier: Another record");
    expect(message?.text).not.toContain("Fabrikam");
    const read = await h.run<{ facts: { slug: string; text: string }[] }>("get-case", "admin", {
      project_id: projectId(),
      case_id: at.case.id,
    });
    expect(read.facts.find((f) => f.slug === "supplier")?.text).toBe("Fabrikam");
  });

  it("a requester is not told of another requester's quote and justification; the starter still is", async () => {
    // The clock ahead of the database's, as an earlier test can leave it: Sasha's grant and her own
    // Case's Assignment are compared on the one clock, so a repair tells her nothing of it. Not
    // noise: with the Assignment on the database's clock, as before eow-b, this line fails the test.
    h.clock.set(new Date(h.clock.now().getTime() + 5_000));
    const sasha = await h.addMember("sasha", "Sasha Second");
    const theirs = await h.startPurchase({
      amount: "12.00",
      item: "Tape",
      vendor: "Tape",
      reason: "Tape",
      by: sasha,
    });
    await h.drain();
    expect(await notices(theirs.case.id)).toEqual([]);
    // Returned, Riley's own case goes back to Riley and not to Sasha, who holds the same Role.
    const at = await h.purchaseToApproval();
    await h.drain();
    await h.decide("approver", at.case.id, "approval", "Return", { rationale: "A second quote." });
    await h.drain();
    const returned = (await notices(at.case.id)).filter((n) => n.kind === "returned");
    expect(returned.map((n) => n.actor_id)).toEqual([h.people.requester.id]);
  });

  it("tells only a new assignee about a reassignment, not one the pool already asked", async () => {
    await h.grantRole("reviewer", "Approver");
    const at = await h.purchaseToApproval();
    await h.drain();
    const reassign = async (to: "reviewer" | "approver") => {
      const before = (await notices(at.case.id)).length;
      await h.run("reassign", "admin", {
        project_id: projectId(),
        case_id: at.case.id,
        requirement_id: "approval",
        assignee_actor_ids: [h.people[to].id],
      });
      await h.drain();
      return (await notices(at.case.id)).slice(before);
    };
    expect(await reassign("reviewer")).toEqual([]);
    const fresh = await reassign("approver");
    expect(fresh.map((n) => `${n.kind}:${n.actor_id}`)).toEqual([
      `reassigned:${h.people.approver.id}`,
    ]);
    const [message] = messageOf(fresh[0] as NoticeRow);
    // The ask's own thread: the pool's first notice of Approval to them began it.
    expect(message?.subject).toBe("Re: Approve: Northwind, 30,000.00 USD");
    expect(message?.text).toMatch(/^Approval was reassigned to you\.\n/);
  });

  it("strips control characters from a name bound for a header", async () => {
    const restore = await h.updateActor(h.people.approver.id, {
      display_name: "Ada\r\nBcc: someone@example.com",
    });
    try {
      await h.purchaseToApproval();
      await h.drain();
      const { message } = await h.linkFor("approver", "approval");
      expect(message.to).toEqual([
        { address: "approver@example.com", name: "AdaBcc: someone@example.com" },
      ]);
    } finally {
      await restore();
    }
  });

  it("sends nothing twice when the send job runs again after a send", async () => {
    const c = await h.submittedPurchase();
    await h.drain();
    const [sent] = (await notices(c.id)).filter((n) => n.sent_at !== null);
    if (!sent) throw new Error("Nothing was sent.");
    await h.sql("admin", (tx) =>
      enqueue(tx, adminScope(), {
        kind: SEND_NOTIFICATION_JOB,
        payload: { notification_id: sent.id },
        key: `again:${sent.id}`,
      }),
    );
    await h.drain();
    expect(messageOf(sent)).toHaveLength(1);
    const reread = (await notices(c.id)).find((n) => n.id === sent.id);
    expect(reread?.sent_at?.getTime()).toBe(sent.sent_at?.getTime());
  });

  it("retries a send that failed once with the message it staged: one link, one Message-ID", async () => {
    const email = h.ports.email;
    const original = email.send.bind(email);
    let failed = 0;
    let lostMessageId: string | undefined;
    // The provider sees the first try and fails it: the retry sends the staged message again.
    email.send = async (message) => {
      if (failed === 0 && message.to[0]?.address === "approver@example.com") {
        failed++;
        lostMessageId = message.headers?.["Message-ID"];
        throw new Error("The mail server is down.");
      }
      return original(message);
    };
    try {
      const at = await h.purchaseToApproval();
      await h.drain();
      expect(failed).toBe(1);
      const pending = (await notices(at.case.id)).filter(
        (n) => n.actor_id === h.people.approver.id,
      );
      expect(pending.map((n) => n.sent_at)).toEqual([null]);
      h.clock.advance(60_000);
      await h.drain();
      const [notice] = (await notices(at.case.id)).filter(
        (n) => n.actor_id === h.people.approver.id,
      );
      expect(notice?.sent_at).toBeTruthy();
      expect(messageOf(notice as NoticeRow)).toHaveLength(1);
      const delivered = messageOf(notice as NoticeRow)[0]?.headers?.["Message-ID"];
      expect(lostMessageId).toMatch(new RegExp(`^<${notice?.id}@`));
      expect(delivered).toBe(lostMessageId);
      const links = await h.sql("admin", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM magic_links WHERE assignment_id = ${notice?.assignment_id} AND actor_id = ${h.people.approver.id}`,
        ),
      );
      expect(links).toHaveLength(1);
      const resolved = await h.service.resolveMagicLink(
        h.linkIn(messageOf(notice as NoticeRow)[0] as OutboundEmail),
      );
      expect(resolved.ok && resolved.link.id).toBe(links[0]?.id);
    } finally {
      email.send = original;
    }
  });

  it("resends one notice per link and answers the same for a link that does not exist", async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    const { secret } = await h.linkFor("approver", "approval");
    expect(await h.service.resendMagicLink(secret)).toBeUndefined();
    expect(await h.service.resendMagicLink(secret)).toBeUndefined();
    expect(await h.service.resendMagicLink(randomBytes(32).toString("base64url"))).toBeUndefined();
    await h.drain();
    const resent = (await notices(at.case.id)).filter((n) => n.kind === "resent");
    expect(resent).toHaveLength(1);
    expect(resent[0]?.sent_at).toBeTruthy();
    const [again] = messageOf(resent[0] as NoticeRow);
    expect(again?.subject).toBe("Re: Approve: Northwind, 30,000.00 USD");
    expect(again?.text).toContain(
      noticeLead("resent", { requirement: "Approval", caseNumber: 1 })[0],
    );
    expect(h.linkIn(again as OutboundEmail)).not.toBe(secret);
  });

  it("sends an overdue reminder once while the Requirement is open", async () => {
    const c = await h.submittedPurchase();
    await h.drain();
    h.clock.advance(73 * 3_600_000);
    await h.drain();
    await h.drain();
    const overdue = (await notices(c.id)).filter((n) => n.kind === "overdue");
    expect(overdue.map((n) => `${n.requirement_id}:${n.actor_id}`)).toEqual([
      `budget:${h.people.reviewer.id}`,
    ]);
    const [message] = messageOf(overdue[0] as NoticeRow);
    // Overdue replies in the ask's thread, which its first email began (DocuSign's one conversation).
    const first = (await notices(c.id)).find(
      (n) => n.kind === "assigned" && n.actor_id === h.people.reviewer.id,
    );
    expect(message?.subject).toBe("Re: Review: Northwind, 30,000.00 USD");
    expect(message?.headers?.["In-Reply-To"]).toMatch(new RegExp(`^<${first?.id}@`));
    expect(message?.headers?.References).toContain(`<${first?.id}@`);
    expect(message?.text).toContain(
      noticeLead("overdue", { requirement: "Budget review", caseNumber: 1 })[0],
    );
    // The deadline as the Case page says it, one hour past.
    // Passed: its day, nothing relative (outside O4).
    expect(message?.text).toMatch(/It was due on \w+day \d+ \w+ \d{4}\./);
  });
  it("tells a person who became eligible for an open pool Assignment later, once, and nobody else again", async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    const before = await notices(at.case.id);
    // A new grant re-projects the open Cases it reaches, as the seed and grant changes do.
    await h.grantRole("admin", "Approver");
    const after = await notices(at.case.id);
    const fresh = after.filter((n) => !before.some((b) => b.id === n.id));
    expect(fresh.map((n) => `${n.kind}:${n.requirement_id}:${n.actor_id}`)).toEqual([
      `assigned:approval:${h.people.admin.id}`,
    ]);
    expect(fresh[0]?.sent_at).toBeTruthy();
    expect(messageOf(fresh[0] as NoticeRow)).toHaveLength(1);
    // Repairing again tells nobody anything new.
    await h.inContext("admin", (ctx) => repairProjections(ctx, adminScope(), at.case.id));
    await h.drain();
    expect(await notices(at.case.id)).toHaveLength(after.length);
  });

  it("tells whoever opened a pool Assignment only after a grant of its Role over its Project", async () => {
    const started = await h.startPurchase({ amount: "10", vendor: "Clips", reason: "Clips" });
    await h.drain();
    const requester = async () =>
      (await notices(started.case.id)).filter((n) => n.actor_id === h.people.requester.id);
    const repair = async () => {
      await h.inContext("admin", (ctx) => repairProjections(ctx, adminScope(), started.case.id));
      await h.drain();
    };
    expect(await requester()).toEqual([]);
    // A grant in another Project says nothing about this one.
    const otherProject = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
            VALUES (${otherProject}, ${h.organization.organizationId}, 'Travel', 'travel', ${h.people.admin.id})`,
      ),
    );
    await h.grantRole("requester", "Requester", otherProject);
    expect(await requester()).toEqual([]);
    await repair();
    expect(await requester()).toEqual([]);
    // The Role the Requirement asks for, over every Project, does: the grant re-projects the open
    // Cases it reaches, which tells the requester, and a repair after it tells nobody again.
    await h.grantRole("requester", "Requester", null);
    try {
      const told = await requester();
      expect(told.map((n) => `${n.kind}:${n.requirement_id}`)).toEqual(["assigned:documents"]);
      expect(told[0]?.sent_at).toBeTruthy();
      await repair();
      expect(await requester()).toHaveLength(1);
    } finally {
      await h.revokeGrants("requester", { projectId: null });
    }
  });

  it("tells an invited Member of open work when they first sign in, by the service's clock", async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    const invited = await h.service.createMember(h.caller("admin").session, {
      email: "nia@example.com",
      displayName: "Nia New",
      grants: [{ roleId: await h.roleId("Approver"), projectId: projectId() }],
    });
    const instant = new Date(h.clock.now().getTime() + 90_000);
    h.clock.set(instant);
    await h.service.signIn({
      organizationSlug: h.slug,
      claims: {
        issuer: "https://idp.test",
        subject: "nia",
        email: "nia@example.com",
        emailVerified: true,
      },
    });
    await h.drain();
    const told = (await notices(at.case.id)).filter((n) => n.actor_id === invited.actorId);
    expect(told.map((n) => `${n.kind}:${n.requirement_id}`)).toEqual(["assigned:approval"]);
    expect(told[0]).toMatchObject({ send_after: instant, sent_at: expect.any(Date) });
  });

  it("drops a notice about a comment once it is deleted, read, no longer mentions them, or its case is out of their reach", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Commented" })).case.id;
    const at = (p: "reviewer" | "approver" | "admin") =>
      mentionMarkdown(h.people[p].displayName, h.people[p].id);
    const post = (body: string) =>
      h.run<{ id: string }>("create-comment", "requester", { case_id: caseId, body });
    // Read before its wait is over, a mention tells nobody.
    const seen = await h.run<{ id: string; created_at: string }>("create-comment", "reviewer", {
      case_id: caseId,
      body: `${at("admin")} zero.`,
    });
    await h.run("mark-case-read", "admin", {
      project_id: projectId(),
      case_id: caseId,
      read_through: seen.created_at,
    });
    h.clock.advance(1000);
    // Read in the inbox, a mention tells nobody either.
    const inboxed = await post(`${at("admin")} in the inbox.`);
    await h.run("mark-inbox-read", "admin", { group_keys: [`case:${caseId}`] });
    h.clock.advance(1000);
    const deleted = await post(`${at("reviewer")} one.`);
    await h.run("delete-comment", "requester", { comment_id: deleted.id });
    const unmentioned = await post(`${at("reviewer")} two.`);
    await h.run("update-comment", "requester", { comment_id: unmentioned.id, body: "Two." });
    const unread = await post(`${at("approver")} three.`);
    await h.revokeGrants("approver");
    const asked = await h.run<{ id: string }>("create-comment", "reviewer", {
      case_id: caseId,
      body: "Is this right?",
    });
    const answer = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: caseId,
      body: "Yes.",
      parent_comment_id: asked.id,
    });
    await h.revokeGrants("reviewer");
    // An ended case still tells.
    const kept = await post(`${at("admin")} four.`);
    await h.run("close-case", "admin", {
      project_id: projectId(),
      case_id: caseId,
      reason: "Not needed.",
    });
    // A mention waits five minutes before it is sent.
    h.clock.advance(5 * 60_000);
    await h.drain();
    const about = async (comment: { id: string }) => {
      const [n] = (await notices(caseId)).filter((x) => x.detail.comment_id === comment.id);
      if (!n) throw new Error("no notice about the comment");
      return n;
    };
    expectDropped(await about(seen), "read");
    expectDropped(await about(inboxed), "read");
    expectDropped(await about(deleted), "comment_deleted");
    expectDropped(await about(unmentioned), "not_mentioned");
    expectDropped(await about(unread), "not_eligible");
    expectDropped(await about(answer), "not_eligible");
    const sent = await about(kept);
    expect(sent.sent_at).toBeTruthy();
    expect(messageOf(sent)[0]?.text).toContain("> @Avery Admin four.");
  });

  // The modes a person may change are one record keyed by the held kinds (schemas D-3).
  it("answers and takes the modes as one record by kind, and refuses a kind always sent at once", async () => {
    await h.run("update-notification-preferences", "admin", { modes: { replied: "daily" } });
    const read = await h.run<{ modes: Record<string, string> }>(
      "get-notification-preferences",
      "admin",
      {},
    );
    expect(read.modes).toMatchObject({ replied: "daily", decided: "off" });
    expect(Object.keys(read.modes).sort()).toEqual([...heldNoticeKinds].sort());
    // The refusal names the field, and the field's issue says why.
    const issuesOf = (input: Record<string, unknown>) =>
      h.run("update-notification-preferences", "admin", input).then(
        () => [],
        (error: { details?: { issues?: unknown[] } }) => error.details?.issues ?? [],
      );
    expect(await issuesOf({ modes: { assigned: "off" } })).toEqual([
      expect.objectContaining({
        path: ["modes", "assigned"],
        message: expect.stringContaining("always sent at once"),
        code: "unknown_field",
      }),
    ]);
    // The old flat field is an unknown field, not a kind always sent at once.
    expect(await issuesOf({ mentioned: "off" })).toEqual([
      expect.objectContaining({
        path: ["mentioned"],
        message: expect.not.stringContaining("always sent at once"),
      }),
    ]);
  });

  it("drops a notice of a kind turned off as it is recorded, and one held as the summary tells of it", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Summed" })).case.id;
    const at = mentionMarkdown(h.people.admin.displayName, h.people.admin.id);
    const post = (body: string) =>
      h.run<{ id: string }>("create-comment", "requester", { case_id: caseId, body });
    const about = async (comment: { id: string }) => {
      const [n] = (await notices(caseId)).filter((x) => x.detail.comment_id === comment.id);
      if (!n) throw new Error("no notice about the comment");
      return n;
    };
    await h.run("update-notification-preferences", "admin", { modes: { mentioned: "off" } });
    expectDropped(await about(await post(`${at} off.`)), "preference");
    await h.run("update-notification-preferences", "admin", {
      modes: { mentioned: "daily" },
      time_zone: "UTC",
    });
    const held = await post(`${at} held.`);
    // The next 08:00 UTC, when the hourly run sends the admin's summary.
    const eight = new Date(h.clock.now());
    eight.setUTCHours(8, 5, 0, 0);
    if (eight <= h.clock.now()) eight.setUTCDate(eight.getUTCDate() + 1);
    h.clock.set(eight);
    await h.sql("admin", (tx) =>
      sendDigests.enqueue(
        tx,
        adminScope(),
        { slot: new Date(eight.getTime() - 5 * 60_000).toISOString() },
        { runAt: eight },
      ),
    );
    await h.drain();
    expectDropped(await about(held), "digested");
    await h.noticesAtOnce("admin");
  });

  it("has a test above for every reason a notice can be dropped", () => {
    // An External Participant's own, where links are off, is tested with their notices below, an
    // ask held for its access code in email/access-codes.test.ts, and a reminder a person set,
    // told in the Inbox alone, in inbox/remind-me.test.ts; the news that a delegation ended,
    // withdrawn by Undo, in delegations.test.ts (wave 7, review B1).
    const elsewhere = ["external_off", "access_code_unset", "inbox_only", "withdrawn"];
    const own = notificationDropReasons.filter((r) => !elsewhere.includes(r));
    expect([...droppedFor].sort()).toEqual([...own].sort());
  });
});

/**
 * An External Participant's notices (2; docs/api-surface.md, Notices): only an Assignment's, under
 * their page's allowlist, from "{Organization} via OfRecord" with replies to who invited them,
 * threaded per Requirement; dropped once they are disabled, and where the deployment sends them no
 * links.
 */
describe.skipIf(!hasDatabase())("an External Participant's notices", () => {
  let h: Harness;
  let f: PartyFixture;
  let dana: { actor_id: string };
  beforeAll(async () => {
    h = await createHarness();
    f = await partyFixture(h);
    dana = await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("tells them what is asked, with a link and nothing else", async () => {
    await f.start(f.ferncliff);
    const { message, link } = await f.linkTo("dana@ferncliff.example");
    expect(link.actor.id).toBe(dana.actor_id);
    // The act and the ask lead; who asks is who it is from, by its short name once it has one (O1).
    expect(message.subject).toMatch(/^Submit: Quarter 2 reports for Ferncliff Housing Alliance/);
    expect(message.fromName).toBe(`Org ${h.slug} via OfRecord`);
    expect(message.replyTo).toEqual({ address: "admin@example.com", name: "Avery Admin" });
    expect(message.headers?.References).toMatch(/^<requirement-[0-9a-f-]{36}@localhost:3000>$/);
    expect(message.text).toContain(
      `Avery Admin at Org ${h.slug} added you as a contact for Ferncliff Housing Alliance.`,
    );
    // No fact, requester, or other Requirement reaches them.
    for (const absent of ["120,000", "Rowan Reviewer", "Started by", "Exclusion check", "Amount"]) {
      expect(message.text).not.toContain(absent);
    }
    // The introduction comes once.
    await f.start(f.ferncliff);
    const second = await f.linkTo("dana@ferncliff.example");
    expect(second.message.text).not.toContain("added you as a contact");
  });

  it("drops a notice once they are disabled, and where links are off", async () => {
    await f.start(f.ferncliff);
    await h.run("disable-external-participant", "admin", { actor_id: dana.actor_id });
    await h.drain();
    expect((await noticesOf(h, dana.actor_id)).at(-1)).toMatchObject({
      drop_reason: "not_eligible",
    });
    await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
    await h.drain();
    const told = f.mailTo("dana@ferncliff.example").length;
    await f.start(f.ferncliff);
    // Links turned off before her notice is sent: it is dropped so.
    h.deps.defaults.external_participant_links = false;
    try {
      await h.drain();
    } finally {
      h.deps.defaults.external_participant_links = true;
    }
    expect((await noticesOf(h, dana.actor_id)).at(-1)).toMatchObject({
      drop_reason: "external_off",
    });
    expect(f.mailTo("dana@ferncliff.example")).toHaveLength(told);
  });
});
