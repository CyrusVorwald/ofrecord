import type {
  AssignmentListItem,
  CaseDetail,
  DelegationRow,
  HistoryEntryPublic,
  ProcessDefinition,
} from "@ofrecord/schemas";
import { UNDO_HOLD_MS } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadCase } from "./cases/load-state.ts";
import { ensureRole } from "./organization/writes.ts";
import { rows } from "./session/index.ts";
import { createHarness, fails, type Harness, hasDatabase, type Person } from "./testing/harness.ts";
import { statementTextsOf } from "./testing/statements.ts";

/**
 * Delegation through the service (docs/case-model.md, Authority): the approver delegates approvals
 * to the reviewer, who reads every case and completes assignments; the requester, who reads only
 * their own cases, cannot be a delegate.
 */
describe.skipIf(!hasDatabase())("delegation", () => {
  let h: Harness;
  let projectId: string;
  const day = 86_400_000;
  const inDays = (n: number) => new Date(h.clock.now().getTime() + n * day).toISOString();
  /** The last day a delegation holds, as its sentence names it: the day before its end's instant. */
  const lastDay = (endsAt: string) =>
    new Date(Date.parse(endsAt) - 1).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });

  const delegate = (by: Person, to: Person, kinds: string[], extra: Record<string, unknown> = {}) =>
    h.run<DelegationRow>("delegate", by, {
      project_id: projectId,
      to_actor_id: h.people[to].id,
      requirement_kinds: kinds,
      ends_at: inDays(7),
      ...extra,
    });
  const revoke = (by: Person, id: string) =>
    h.run<DelegationRow>("revoke-delegation", by, { project_id: projectId, delegation_id: id });
  const forApprover = (caseId: string) => ({
    project_id: projectId,
    case_id: caseId,
    requirement_id: "approval",
    outcome: "Approve",
    on_behalf_of: h.people.approver.id,
  });
  const approvalOf = async (caseId: string, asOf?: string) =>
    (
      await h.run<CaseDetail>("get-case", "reviewer", {
        project_id: projectId,
        case_id: caseId,
        ...(asOf ? { as_of: asOf } : {}),
      })
    ).evaluation.requirements.find((r) => r.id === "approval");

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId } = await h.installPurchaseRequest());
  });
  afterAll(async () => {
    await h?.close();
  });

  it("delegate, list-delegations, and revoke-delegation read only the people and projects they name (runtime R2-13, service G-9)", async () => {
    // Every Actor, Project or Document type of the Organization: a read with no filter at all.
    const organizationWide = (texts: string[]) =>
      texts.filter((t) => /\bFROM (actors|projects|document_types)\s*$/.test(t.trim()));
    let made: DelegationRow | undefined;
    expect(
      organizationWide(
        await statementTextsOf(h, async () => {
          made = await delegate("approver", "reviewer", ["approval"]);
        }),
      ),
    ).toEqual([]);
    expect(
      organizationWide(
        await statementTextsOf(h, () =>
          h.run("list-delegations", "admin", { project_id: projectId }),
        ),
      ),
    ).toEqual([]);
    expect(
      organizationWide(await statementTextsOf(h, () => revoke("approver", made?.id ?? ""))),
    ).toEqual([]);
  });

  it("a member who cannot read every case is refused as a delegate", async () => {
    await fails(
      delegate("approver", "requester", ["approval"]),
      "delegate-not-permitted",
      "Riley Requester cannot decide for others in Purchasing, since they cannot read every case there or decide.",
    );
    await expect(delegate("approver", "approver", ["approval"])).rejects.toThrow(
      "Choose someone else.",
    );
    await expect(
      delegate("approver", "reviewer", ["approval"], { ends_at: inDays(5 * 366) }),
    ).rejects.toThrow("Choose an end within five years.");
  });

  it("a manager delegates for another member, never to themselves, and no one else may", async () => {
    const made = await delegate("admin", "reviewer", ["approval"], {
      from_actor_id: h.people.approver.id,
    });
    expect(made.text).toBe(
      `Ada Approver's approvals were delegated to Rowan Reviewer by you until ${lastDay(made.ends_at)}.`,
    );
    await expect(
      delegate("admin", "admin", ["approval"], { from_actor_id: h.people.approver.id }),
    ).rejects.toThrow("Choose someone else.");
    await fails(
      delegate("reviewer", "admin", ["approval"], { from_actor_id: h.people.approver.id }),
      "not_permitted",
    );
    await revoke("admin", made.id);
    // Made and revoked for another, each names the delegator as the person acted on, and the
    // delegate (review S5); one's own delegation is self-service and names no one.
    const own = await delegate("approver", "reviewer", ["review"]);
    await revoke("approver", own.id);
    const entries = await h.sql("admin", (tx) =>
      rows<{ subject_id: string; kind: string; affected_actor_id: string | null; to: string }>(
        tx,
        sql`SELECT subject_id, kind, affected_actor_id, detail->>'to_actor_id' AS to FROM audit_events
             WHERE subject_id IN (${made.id}, ${own.id}) ORDER BY subject_id = ${made.id} DESC, kind`,
      ),
    );
    expect(entries.map((e) => [e.subject_id, e.kind, e.affected_actor_id, e.to])).toEqual([
      [made.id, "delegation.created", h.people.approver.id, h.people.reviewer.id],
      [made.id, "delegation.revoked", h.people.approver.id, h.people.reviewer.id],
      [own.id, "delegation.created", null, h.people.reviewer.id],
      [own.id, "delegation.revoked", null, h.people.reviewer.id],
    ]);
  });

  it("delegate, list-delegations, and revoke-delegation say each delegation as its reader reads it", async () => {
    const made = await delegate("approver", "reviewer", ["approval", "review"]);
    expect(made).toMatchObject({
      from_actor_id: h.people.approver.id,
      to_actor_id: h.people.reviewer.id,
      requirement_kinds: ["review", "approval"],
      standing: "in_force",
      revoked_at: null,
      may_revoke: true,
    });
    expect(made.text).toMatch(
      /^You delegated reviews and approvals to Rowan Reviewer until \d+ \w+ \d{4}\.$/,
    );
    const listed = async (who: Person) =>
      (
        await h.run<{ items: DelegationRow[] }>("list-delegations", who, { project_id: projectId })
      ).items.filter((d) => d.id === made.id);
    expect((await listed("reviewer"))[0]?.text).toMatch(/^Ada Approver delegated reviews/);
    expect((await listed("reviewer"))[0]?.may_revoke).toBe(false);
    expect(await listed("requester")).toEqual([]);
    // Whoever manages the project's assignments reads and revokes every one.
    expect((await listed("admin"))[0]?.may_revoke).toBe(true);
    const revoked = await revoke("approver", made.id);
    expect(revoked).toMatchObject({ standing: "revoked", may_revoke: false });
    expect(revoked.text).toMatch(
      /^Your delegation of reviews and approvals to Rowan Reviewer was revoked on /,
    );
  });

  it("revoked_at is set once, and only by the delegator or whoever manages assignments", async () => {
    const made = await delegate("approver", "reviewer", ["approval"]);
    await expect(revoke("reviewer", made.id)).rejects.toThrow(
      "Only its delegator or someone who manages assignments can revoke it.",
    );
    const first = await revoke("admin", made.id);
    h.clock.advance(60_000);
    const again = await revoke("approver", made.id);
    expect(again.revoked_at).toBe(first.revoked_at);
    const audited = await h.sql("admin", (tx) =>
      rows<{ kind: string }>(
        tx,
        sql`SELECT kind FROM audit_events WHERE subject_id = ${made.id} ORDER BY occurred_at, id`,
      ),
    );
    expect(audited.map((a) => a.kind)).toEqual(["delegation.created", "delegation.revoked"]);
  });

  it("a delegate's decision counts as the delegator's, and the history entry records on whose behalf", async () => {
    const c = (await h.purchaseToApproval({ vendor: "Delegated" })).case;
    // Without a delegation, the reviewer holds none from the approver.
    await fails(
      h.run("decide", "reviewer", forApprover(c.id)),
      "no-delegation",
      "Rowan Reviewer holds no delegation from Ada Approver for Approval.",
    );
    const made = await delegate("approver", "reviewer", ["approval"]);
    const mine = (
      await h.run<{ items: AssignmentListItem[] }>("list-assignments", "reviewer", { mine: true })
    ).items.filter((a) => a.case_id === c.id);
    expect(mine.map((a) => [a.requirement_id, a.on_behalf_of, a.ask])).toEqual([
      ["approval", h.people.approver.id, "Decide on Approval."],
    ]);
    // The approver's own list keeps the row as theirs.
    const own = (
      await h.run<{ items: AssignmentListItem[] }>("list-assignments", "approver", { mine: true })
    ).items.filter((a) => a.case_id === c.id);
    expect(own.map((a) => [a.requirement_id, a.on_behalf_of])).toEqual([["approval", null]]);
    const before = await approvalOf(c.id);
    expect(before?.whyYouMayAct).toBe(
      `Ada Approver delegated approvals to you until ${lastDay(made.ends_at)}.`,
    );
    const done = await h.run<CaseDetail>("decide", "reviewer", forApprover(c.id));
    const approval = done.evaluation.requirements.find((r) => r.id === "approval");
    expect(approval?.status).toBe("satisfied");
    expect(approval?.satisfiedBy).toMatchObject([
      { actorId: h.people.reviewer.id, deciderId: h.people.approver.id },
    ]);
    const stored = await h.sql("admin", (tx) =>
      rows<{ table: string; on_behalf_of_actor_id: string | null; authority: string }>(
        tx,
        sql`SELECT 'decisions' AS table, on_behalf_of_actor_id, authority FROM decisions WHERE case_id = ${c.id} AND outcome = 'Approve' AND actor_id = ${h.people.reviewer.id} AND on_behalf_of_actor_id IS NOT NULL
            UNION ALL
            SELECT 'case_history', on_behalf_of_actor_id, authority FROM case_history WHERE case_id = ${c.id} AND on_behalf_of_actor_id IS NOT NULL`,
      ),
    );
    expect(stored).toEqual([
      { table: "decisions", on_behalf_of_actor_id: h.people.approver.id, authority: "delegation" },
      {
        table: "case_history",
        on_behalf_of_actor_id: h.people.approver.id,
        authority: "delegation",
      },
    ]);
    const history = await h.run<{ items: HistoryEntryPublic[] }>("get-case-history", "admin", {
      project_id: projectId,
      case_id: c.id,
      limit: 100,
    });
    expect(history.items.at(-1)?.sentence).toBe(
      "Rowan Reviewer chose Approve on Approval for Ada Approver through the API. The case ended as approved.",
    );
    await revoke("approver", made.id);
  });

  it("a delegator's row counts the delegate's unread comments, and unassigned leaves its case out", async () => {
    const c = (await h.purchaseToApproval({ vendor: "Delegated unread" })).case;
    const made = await delegate("approver", "reviewer", ["approval"]);
    // The reviewer decided the budget review, so follows the case and has one comment unread.
    await h.run("create-comment", "admin", { case_id: c.id, body: "Approval is next." });
    const row = (
      await h.run<{ items: AssignmentListItem[] }>("list-assignments", "reviewer", { mine: true })
    ).items.find((a) => a.case_id === c.id);
    expect(row).toMatchObject({ on_behalf_of: h.people.approver.id, unread_comments: 1 });
    const unread = (unassigned: boolean) =>
      h
        .run<{ items: { case_id: string }[] }>("list-unread-cases", "reviewer", { unassigned })
        .then((page) => page.items.some((r) => r.case_id === c.id));
    expect(await unread(false)).toBe(true);
    expect(await unread(true)).toBe(false);
    // Once revoked, nothing waits on the reviewer there, and the case is theirs only for its comments.
    await revoke("approver", made.id);
    expect(await unread(true)).toBe(true);
  });

  it("separation of duties bars a delegate who submitted", async () => {
    const started = await h.startPurchase({ amount: "30000", vendor: "Barred" });
    const c = started.case;
    await h.bindQuoteAndJustification(c.id);
    // The requester delegates submissions to the reviewer, who submits for them.
    const submits = await delegate("requester", "reviewer", ["submission"]);
    await h.decide("reviewer", c.id, "documents", "Submit", {
      on_behalf_of: h.people.requester.id,
    });
    await h.decide("reviewer", c.id, "budget", "Approve");
    await h.decide("reviewer", c.id, "legal", "Approve");
    const approvals = await delegate("approver", "reviewer", ["approval"]);
    await fails(
      h.run("decide", "reviewer", forApprover(c.id)),
      "separation-of-duties",
      "Rowan Reviewer cannot decide Approval because they decided Quote.",
    );
    await revoke("requester", submits.id);
    await revoke("approver", approvals.id);
  });

  it("an expired or revoked delegation is refused", async () => {
    const c = (await h.purchaseToApproval({ vendor: "Expired" })).case;
    await delegate("approver", "reviewer", ["approval"], { ends_at: inDays(1) });
    h.clock.advance(2 * day);
    await fails(h.run("decide", "reviewer", forApprover(c.id)), "no-delegation");
    const revoked = await delegate("approver", "reviewer", ["approval"]);
    await revoke("approver", revoked.id);
    await fails(h.run("decide", "reviewer", forApprover(c.id)), "no-delegation");
    const mine = (
      await h.run<{ items: AssignmentListItem[] }>("list-assignments", "reviewer", { mine: true })
    ).items.filter((a) => a.case_id === c.id);
    expect(mine).toEqual([]);
  });

  it("an as-of read after the revocation shows the decision made under it", async () => {
    const c = (await h.purchaseToApproval({ vendor: "As of" })).case;
    const made = await delegate("approver", "reviewer", ["approval"]);
    h.clock.advance(60_000);
    await h.run("decide", "reviewer", forApprover(c.id));
    h.clock.advance(60_000);
    await revoke("approver", made.id);
    h.clock.advance(60_000);
    const asOf = h.clock.now().toISOString();
    h.clock.advance(60_000);
    const read = await approvalOf(c.id, asOf);
    expect(read?.status).toBe("satisfied");
    expect(read?.satisfiedBy).toMatchObject([
      { actorId: h.people.reviewer.id, deciderId: h.people.approver.id },
    ]);
  });

  it("a project's ended and revoked delegations are not read with its cases", async () => {
    const c = (await h.purchaseToApproval({ vendor: "Read" })).case;
    await delegate("approver", "reviewer", ["approval"], { ends_at: inDays(1) });
    const held = await delegate("approver", "reviewer", ["approval"]);
    await revoke("approver", held.id);
    const read = () =>
      h.sql("admin", (tx) => loadCase({ tx, now: h.clock.now() }, { caseId: c.id }));
    expect((await read()).state.delegations).toHaveLength(1);
    h.clock.advance(2 * day);
    expect((await read()).state.delegations).toEqual([]);
  });

  // Last, since it demotes the reviewer to a requester.
  it("a delegate who loses the standing to decide loses the delegation at once", async () => {
    const c = (await h.purchaseToApproval({ vendor: "Demoted" })).case;
    await delegate("approver", "reviewer", ["approval"]);
    expect((await approvalOf(c.id))?.whyYouMayAct).toMatch(/^Ada Approver delegated approvals/);
    await h.revokeGrants("reviewer");
    await h.grantRole("reviewer", "Requester");
    await fails(h.run("decide", "reviewer", forApprover(c.id)), "no-delegation");
    const mine = (
      await h.run<{ items: AssignmentListItem[] }>("list-assignments", "reviewer", { mine: true })
    ).items.filter((a) => a.case_id === c.id);
    expect(mine).toEqual([]);
  });
});

/**
 * Under `atLeast`, a person holds one place (docs/case-model.md, Authority): a delegate who decided
 * for the delegator is asked no more, so the pool leaves them out and their My work drops the row.
 */
describe.skipIf(!hasDatabase())("a delegate who decided for another", () => {
  let h: Harness;
  let projectId: string;
  let lee: Awaited<ReturnType<Harness["addMember"]>>;

  beforeAll(async () => {
    h = await createHarness();
    const purchase = await h.installPurchaseRequest();
    ({ projectId } = purchase);
    const { current_version } = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: purchase.processId },
    );
    const { definition } = current_version;
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: purchase.processId,
      definition: {
        ...definition,
        requirements: definition.requirements.map((r) =>
          r.id === "budget" ? { ...r, satisfiedBy: { atLeast: 2 } } : r,
        ),
      },
    });
    await h.grantRole("approver", "Finance");
    lee = await h.addMember("lee", "Lee Finance", "Finance");
    // The approver, asked on Budget review, delegates reviews to the reviewer, asked there too.
    await h.run<DelegationRow>("delegate", "approver", {
      project_id: projectId,
      to_actor_id: h.people.reviewer.id,
      requirement_kinds: ["review"],
      ends_at: new Date(h.clock.now().getTime() + 7 * 86_400_000).toISOString(),
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  it("is left out of the pool, so My work drops the row", async () => {
    const c = await h.submittedPurchase({ vendor: "Two places" });
    const budgetRows = async () =>
      (
        await h.run<{ items: AssignmentListItem[] }>("list-assignments", "reviewer", { mine: true })
      ).items.filter((a) => a.case_id === c.id && a.requirement_id === "budget");
    expect(await budgetRows()).toHaveLength(1);
    await h.decide("reviewer", c.id, "budget", "Approve", { on_behalf_of: h.people.approver.id });
    expect(await budgetRows()).toEqual([]);
    const read = await h.run<CaseDetail>("get-case", "reviewer", {
      project_id: projectId,
      case_id: c.id,
    });
    expect(read.evaluation.requirements.find((r) => r.id === "budget")?.waitingOn).toEqual([
      lee.actor.id,
    ]);
    expect(read.evaluation.waitingOnYou).not.toContain("budget");
  });

  it("shows a reader asked themselves their own row alone, not their delegator's beside it", async () => {
    const c = await h.submittedPurchase({ vendor: "One row" });
    await h.run("reassign", "admin", {
      project_id: projectId,
      case_id: c.id,
      requirement_id: "budget",
      assignee_actor_ids: [h.people.reviewer.id, h.people.approver.id],
    });
    const rows = async (person: "reviewer" | "approver") =>
      (
        await h.run<{ items: AssignmentListItem[] }>("list-assignments", person, { mine: true })
      ).items
        .filter((a) => a.case_id === c.id && a.requirement_id === "budget")
        .map((a) => [a.assignee_actor_id, a.on_behalf_of]);
    expect(await rows("reviewer")).toEqual([[h.people.reviewer.id, null]]);
    expect(await rows("approver")).toEqual([[h.people.approver.id, null]]);
  });
});

/**
 * Delegations made ahead and across projects (wave 7, SA-6): one in each project named, all or
 * none, under one group that revokes together, each audited with its reason.
 */
describe.skipIf(!hasDatabase())("delegation across projects", () => {
  let h: Harness;
  let first: string;
  let second: string;
  const day = 86_400_000;
  const inDays = (n: number) => new Date(h.clock.now().getTime() + n * day).toISOString();
  const across = (projectIds: string[], extra: Record<string, unknown> = {}) =>
    h.run<{ items: DelegationRow[] }>("delegate-across-projects", "approver", {
      project_ids: projectIds,
      to_actor_id: h.people.reviewer.id,
      requirement_kinds: ["approval"],
      starts_at: inDays(1),
      ends_at: inDays(8),
      reason: "Annual leave",
      ...extra,
    });

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId: first } = await h.installPurchaseRequest());
    second = (await h.run<{ id: string }>("create-project", "admin", { name: "Finance office" }))
      .id;
    await h.grantRole("approver", "Approver", second);
    await h.grantRole("reviewer", "Approver", second);
  });
  afterAll(async () => {
    await h?.close();
  });

  it("makes one in each project under one group, waiting for its start, with the reason audited", async () => {
    const made = (await across([first, second])).items;
    expect(made.map((d) => d.project_id)).toEqual([first, second]);
    expect(new Set(made.map((d) => d.group_id)).size).toBe(1);
    expect(made[0]?.group_id).not.toBeNull();
    expect(made.map((d) => d.standing)).toEqual(["scheduled", "scheduled"]);
    expect(made[0]?.text).toContain("from ");
    const [audited] = await h.auditDetails<{ reason: string; group_id: string }>(
      "delegation.created",
      made[0]?.id ?? "",
    );
    expect(audited).toMatchObject({ reason: "Annual leave", group_id: made[0]?.group_id });
    // Revoking one revokes the group, each audited with why.
    await h.run("revoke-delegation", "approver", {
      project_id: second,
      delegation_id: made[1]?.id,
      reason: "Back early",
    });
    const listed = (
      await h.run<{ items: DelegationRow[] }>("list-delegations", "approver", {})
    ).items.filter((d) => d.group_id === made[0]?.group_id);
    expect(listed.map((d) => d.standing)).toEqual(["revoked", "revoked"]);
    expect(await h.auditDetails("delegation.revoked", made[0]?.id ?? "")).toEqual([
      {
        reason: "Back early",
        from_actor_id: h.people.approver.id,
        to_actor_id: made[0]?.to_actor_id,
      },
    ]);
  });

  it("tells the delegate once for a group, by email at once and in their Inbox, and again when it ends early (daily walkthrough D-5)", async () => {
    type Inbox = {
      items: { id: string; case: null | object; main: { kind: string; reason: string } }[];
    };
    const told = async (kind: string) =>
      (await h.run<Inbox>("list-inbox", "reviewer", { kinds: [kind] })).items;
    const before = (await told("delegated")).map((r) => r.id);
    // A dry run tells no one.
    await h.run(
      "delegate",
      "approver",
      {
        project_id: first,
        to_actor_id: h.people.reviewer.id,
        requirement_kinds: ["approval"],
        ends_at: inDays(5),
      },
      { dryRun: true },
    );
    expect((await told("delegated")).map((r) => r.id)).toEqual(before);
    const made = (await across([first, second], { starts_at: undefined, ends_at: inDays(5) }))
      .items;
    const [row, ...more] = (await told("delegated")).filter((r) => !before.includes(r.id));
    expect(more).toEqual([]);
    expect(row?.case).toBeNull();
    expect(row?.main.reason).toMatch(
      new RegExp(
        `^${h.people.approver.displayName} is away until .+\\. You decide their approvals in .+ and Finance office\\.$`,
      ),
    );
    // Sent at once, never held for the summary, and the delegator is not told.
    const sent = await h.sql("reviewer", (tx) =>
      rows<{ held: boolean; dropped_at: Date | null }>(
        tx,
        sql`SELECT held, dropped_at FROM notifications WHERE kind = 'delegated' AND actor_id = ${h.people.reviewer.id}`,
      ),
    );
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((n) => !n.held && n.dropped_at === null)).toBe(true);
    // Its send job delivers it: marked sent, and in the delegate's mail (review N12).
    await h.drain();
    const delivered = await h.sql("reviewer", (tx) =>
      rows<{ sent_at: Date | null }>(
        tx,
        sql`SELECT sent_at FROM notifications WHERE kind = 'delegated' AND actor_id = ${h.people.reviewer.id} AND dropped_at IS NULL`,
      ),
    );
    expect(delivered.length).toBeGreaterThan(0);
    expect(delivered.every((n) => n.sent_at !== null)).toBe(true);
    expect(
      (await h.mailTo("reviewer")).some((m) =>
        m.text.includes(`${h.people.approver.displayName} is away until`),
      ),
    ).toBe(true);
    expect((await h.run<Inbox>("list-inbox", "approver", { kinds: ["delegated"] })).items).toEqual(
      [],
    );
    await h.run("revoke-delegation", "approver", {
      project_id: first,
      delegation_id: made[0]?.id,
    });
    // Listed once Undo's window has passed (review R2-S1).
    h.clock.advance(31_000);
    expect((await told("delegation_ended")).map((r) => r.main.reason)).toContain(
      `${h.people.approver.displayName} is back. Their decisions return to them.`,
    );
  });

  it("tells the delegate a delegation not yet begun is called off", async () => {
    const made = (await across([first])).items;
    await h.run("revoke-delegation", "approver", { project_id: first, delegation_id: made[0]?.id });
    h.clock.advance(31_000);
    const ended = (
      await h.run<{ items: { main: { reason: string } }[] }>("list-inbox", "reviewer", {
        kinds: ["delegation_ended"],
      })
    ).items.map((r) => r.main.reason);
    expect(ended.some((r) => /will not be away from .+ after all\./.test(r))).toBe(true);
  });

  it("holds the news that a delegation ended for the Undo window, sends it once it stands, and withdraws it on Undo (review B1)", async () => {
    type Sent = { id: string; send_after: Date; sent_at: Date | null; drop_reason: string | null };
    const news = (kind: string) =>
      h.sql("reviewer", (tx) =>
        rows<Sent>(
          tx,
          sql`SELECT id, send_after, sent_at, drop_reason FROM notifications
               WHERE kind = ${kind} AND actor_id = ${h.people.reviewer.id} ORDER BY created_at`,
        ),
      );
    const ids = async (kind: string) => new Set((await news(kind)).map((n) => n.id));
    const until = { starts_at: undefined, ends_at: inDays(4) };
    // Made, its news goes at once; the delegate's email is sent.
    const before = await ids("delegated");
    const made = (await across([first], until)).items;
    await h.drain();
    const told = (await news("delegated")).filter((n) => !before.has(n.id));
    expect(told.map((n) => n.sent_at !== null)).toEqual([true]);
    // Ended and not undone: the news waits out the window, then is sent.
    const endedBefore = await ids("delegation_ended");
    await h.run("revoke-delegation", "approver", { project_id: first, delegation_id: made[0]?.id });
    const [held] = (await news("delegation_ended")).filter((n) => !endedBefore.has(n.id));
    expect(held?.send_after.getTime()).toBe(h.clock.now().getTime() + UNDO_HOLD_MS);
    // Through the window the delegate's Inbox says nothing of it, and no event announced it
    // (review R2-S1).
    const inboxIds = async () =>
      (
        await h.run<{ items: { main: { id: string } }[] }>("list-inbox", "reviewer", {
          kinds: ["delegation_ended"],
        })
      ).items.map((r) => r.main.id);
    const announced = async () =>
      (
        await h.sql("system", (tx) =>
          rows<{ n: number }>(
            tx,
            sql`SELECT count(*)::int AS n FROM events WHERE type = 'notification.created' AND subject_id = ${held?.id}`,
          ),
        )
      )[0]?.n;
    expect(await inboxIds()).not.toContain(held?.id);
    expect(await announced()).toBe(0);
    await h.drain();
    expect((await news("delegation_ended")).find((n) => n.id === held?.id)?.sent_at).toBeNull();
    h.clock.advance(31_000);
    await h.drain();
    expect((await news("delegation_ended")).find((n) => n.id === held?.id)?.sent_at).not.toBeNull();
    // Past it, the send announced it, and the Inbox lists it.
    expect(await announced()).toBe(1);
    expect(await inboxIds()).toContain(held?.id);

    // Ended, then undone within the window: the news is withdrawn, from the Inbox too, and the
    // Undo's delegation tells nothing new.
    const again = (await across([first], until)).items;
    await h.drain();
    const quiet = await ids("delegated");
    const endedNow = await ids("delegation_ended");
    await h.run("revoke-delegation", "approver", {
      project_id: first,
      delegation_id: again[0]?.id,
    });
    await across([first], until);
    const [withdrawn] = (await news("delegation_ended")).filter((n) => !endedNow.has(n.id));
    expect(withdrawn?.drop_reason).toBe("withdrawn");
    expect([...(await ids("delegated"))].filter((id) => !quiet.has(id))).toEqual([]);
    const listed = (
      await h.run<{ items: { main: { id: string } }[] }>("list-inbox", "reviewer", {
        kinds: ["delegation_ended"],
      })
    ).items.map((r) => r.main.id);
    expect(listed).not.toContain(withdrawn?.id);
    h.clock.advance(31_000);
    await h.drain();
    expect(
      (await news("delegation_ended")).find((n) => n.id === withdrawn?.id)?.sent_at,
    ).toBeNull();
  });

  // Final review C20: I'm back ends two delegations to one delegate made apart, and its Undo makes
  // them again one at a time. The first withdraws the news of both ends; the second still finds
  // its own, so the delegate is told nothing, not "delegated to you" a second time.
  it("tells the delegate nothing when an Undo makes two delegations to them again, one at a time", async () => {
    type Sent = { id: string; drop_reason: string | null };
    const news = (kind: string) =>
      h.sql("reviewer", (tx) =>
        rows<Sent>(
          tx,
          sql`SELECT id, drop_reason FROM notifications
               WHERE kind = ${kind} AND actor_id = ${h.people.reviewer.id} ORDER BY created_at`,
        ),
      );
    const one = (projectId: string) =>
      h.run<DelegationRow>("delegate", "approver", {
        project_id: projectId,
        to_actor_id: h.people.reviewer.id,
        requirement_kinds: ["approval"],
        ends_at: inDays(5),
      });
    const made = [await one(first), await one(second)];
    await h.drain();
    const quiet = new Set((await news("delegated")).map((n) => n.id));
    const endedBefore = new Set((await news("delegation_ended")).map((n) => n.id));
    for (const d of made)
      await h.run("revoke-delegation", "approver", {
        project_id: d.project_id,
        delegation_id: d.id,
      });
    await one(first);
    await one(second);
    await h.drain();
    const ended = (await news("delegation_ended")).filter((n) => !endedBefore.has(n.id));
    expect(ended.map((n) => n.drop_reason)).toEqual(["withdrawn", "withdrawn"]);
    expect((await news("delegated")).filter((n) => !quiet.has(n.id))).toEqual([]);
  });

  it("withdraws the news on an Undo past the window while it is still unsent, so neither email goes (review R2-S2)", async () => {
    type Sent = { id: string; sent_at: Date | null; drop_reason: string | null };
    const news = (kind: string) =>
      h.sql("reviewer", (tx) =>
        rows<Sent>(
          tx,
          sql`SELECT id, sent_at, drop_reason FROM notifications
               WHERE kind = ${kind} AND actor_id = ${h.people.reviewer.id} ORDER BY created_at`,
        ),
      );
    const until = { starts_at: undefined, ends_at: inDays(4) };
    const made = (await across([first], until)).items;
    await h.drain();
    const quiet = new Set((await news("delegated")).map((n) => n.id));
    const endedBefore = new Set((await news("delegation_ended")).map((n) => n.id));
    await h.run("revoke-delegation", "approver", { project_id: first, delegation_id: made[0]?.id });
    // The window passes with the send not yet run, as a slow worker or another server's clock has
    // it, and the Undo comes then.
    h.clock.advance(31_000);
    await across([first], until);
    await h.drain();
    const [ended] = (await news("delegation_ended")).filter((n) => !endedBefore.has(n.id));
    expect(ended).toMatchObject({ sent_at: null, drop_reason: "withdrawn" });
    expect((await news("delegated")).filter((n) => !quiet.has(n.id))).toEqual([]);
  });

  it("says who ended a delegation, where it was not the delegator (review N2)", async () => {
    const made = (await across([first], { starts_at: undefined, ends_at: inDays(4) })).items;
    await h.run("revoke-delegation", "admin", { project_id: first, delegation_id: made[0]?.id });
    h.clock.advance(31_000);
    const ended = (
      await h.run<{ items: { main: { reason: string } }[] }>("list-inbox", "reviewer", {
        kinds: ["delegation_ended"],
      })
    ).items.map((r) => r.main.reason);
    expect(ended).toContain(
      `${h.people.admin.displayName} ended ${h.people.approver.displayName}'s delegation to you. Their decisions return to them.`,
    );
  });

  it("makes none when one project refuses, naming it", async () => {
    const before = (await h.run<{ items: DelegationRow[] }>("list-delegations", "approver", {}))
      .items.length;
    await fails(
      across([first, second], { to_actor_id: h.people.requester.id }),
      "delegate-not-permitted",
    );
    const after = (await h.run<{ items: DelegationRow[] }>("list-delegations", "approver", {}))
      .items.length;
    expect(after).toBe(before);
  });

  it("a manager of one project revoking the group's member there ends only that one", async () => {
    const scope = { organizationId: h.organization.organizationId, actorId: h.people.admin.id };
    const managerRole = await h.sql("admin", (tx) =>
      ensureRole(tx, scope, "Assignments manager", ["project.read", "project.assignments.manage"]),
    );
    await h.run("grant-role", "admin", {
      member_id: h.people.requester.memberId,
      role_id: managerRole,
      project_id: second,
    });
    const made = (await across([first, second], { starts_at: undefined })).items;
    const there = made.find((d) => d.project_id === second);
    await h.run("revoke-delegation", "requester", {
      project_id: second,
      delegation_id: there?.id,
    });
    const after = (
      await h.run<{ items: DelegationRow[] }>("list-delegations", "approver", {})
    ).items
      .filter((d) => d.group_id === made[0]?.group_id)
      .map((d) => [d.project_id, d.standing]);
    expect(after).toEqual([
      [first, "in_force"],
      [second, "revoked"],
    ]);
    await h.run("revoke-delegation", "approver", { project_id: first, delegation_id: made[0]?.id });
  });

  // Final review C23: an Undo of ending someone's leave across projects sends it again for them,
  // which needs who manages assignments in each project, not that they decide there too.
  it("lets a manager of each project make a group for another, though they decide in none", async () => {
    const scope = { organizationId: h.organization.organizationId, actorId: h.people.admin.id };
    const managerRole = await h.sql("admin", (tx) =>
      ensureRole(tx, scope, "Assignments manager", ["project.read", "project.assignments.manage"]),
    );
    // Granted in each project, though an earlier test granted it in the second already.
    for (const project_id of [first, second])
      await h
        .run("grant-role", "admin", {
          member_id: h.people.requester.memberId,
          role_id: managerRole,
          project_id,
        })
        .catch(() => undefined);
    const made = await h.run<{ items: DelegationRow[] }>("delegate-across-projects", "requester", {
      project_ids: [first, second],
      from_actor_id: h.people.approver.id,
      to_actor_id: h.people.reviewer.id,
      requirement_kinds: ["approval"],
      ends_at: inDays(4),
    });
    expect(made.items.map((d) => d.from_actor_id)).toEqual([
      h.people.approver.id,
      h.people.approver.id,
    ]);
    await h.run("revoke-delegation", "approver", {
      project_id: first,
      delegation_id: made.items[0]?.id,
    });
  });

  it("names its days in the zone they were named in (a New York evening)", async () => {
    // 21:00 in New York on 23 October: the start, 24 October, is still ahead there.
    const evening = new Date("2026-10-24T01:00:00Z");
    h.clock.set(evening);
    const made = (
      await across([first], {
        starts_at: "2026-10-24T04:00:00.000Z",
        ends_at: "2026-10-31T04:00:00.000Z",
        time_zone: "America/New_York",
      })
    ).items[0];
    expect(made?.standing).toBe("scheduled");
    expect(made?.time_zone).toBe("America/New_York");
    expect(made?.text).toBe(
      "You delegated approvals to Rowan Reviewer from 24 October 2026 until 30 October 2026.",
    );
    await h.run("revoke-delegation", "approver", { project_id: first, delegation_id: made?.id });
  });

  it("says when a member is away while a delegation of theirs is in force", async () => {
    const away = (await across([first], { starts_at: undefined, ends_at: inDays(3) })).items[0];
    const members = await h.run<{ items: { actor_id: string; away_until: string | null }[] }>(
      "list-members",
      "admin",
      {},
    );
    const row = members.items.find((m) => m.actor_id === h.people.approver.id);
    expect(row?.away_until).toBe(away?.ends_at);
    expect(members.items.find((m) => m.actor_id === h.people.reviewer.id)?.away_until).toBeNull();
  });
});
