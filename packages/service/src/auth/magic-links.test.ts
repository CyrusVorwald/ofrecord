import { createHash, randomBytes } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import type { CallerContext } from "../registry/definition.ts";
import { runAs } from "../registry/execute.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, isNotPermitted } from "../testing/harness.ts";
import {
  emailFile,
  type PartyFixture,
  partyFixture,
  REPORTS,
  REVIEW,
} from "../testing/participants.ts";
import {
  checkMagicLink,
  linkForOpenAssignment,
  type ResolvedLink,
  recordLinkRejection,
  resolveMagicLink,
  revokeLinksForAssignments,
} from "./magic-links.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A request through an emailed link, as the API builds it. */
const emailCaller = (link: ResolvedLink, signedInAs?: string): CallerContext => ({
  session: link.session,
  actor: link.actor,
  channel: "email",
  magicLink: { id: link.id, ...(signedInAs ? { signedInAs } : {}) },
});

/** A decision through the link, toward its own Case and Requirement unless `body` names others. */
const decideBy = (
  h: Harness,
  link: ResolvedLink,
  outcome: string,
  {
    signedInAs,
    ...body
  }: { signedInAs?: string; rationale?: string; case_id?: string; requirement_id?: string } = {},
) =>
  h.service.execute("decide", emailCaller(link, signedInAs), {
    project_id: link.projectId,
    case_id: link.caseId,
    requirement_id: link.requirementId,
    outcome,
    ...body,
  });

describe.skipIf(!hasDatabase())("emailed links", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  /** A Case at Approval, with the approver's newest emailed link to it. */
  const approvalLink = async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    const { secret, link, message } = await h.linkFor("approver", "Approval is waiting on you.");
    return { caseId: at.case.id, number: at.case.number, secret, link, message };
  };

  const linkRow = (id: string) =>
    h.sql("admin", async (tx) => {
      const found = await rows<{
        token_hash: string;
        used_at: Date | null;
        revoked_at: Date | null;
        expires_at: Date;
      }>(
        tx,
        sql`SELECT token_hash, used_at, revoked_at, expires_at FROM magic_links WHERE id = ${id}`,
      );
      return found[0];
    });

  const audits = (kind: string) =>
    h.sql("admin", (tx) =>
      rows<{
        actor_id: string | null;
        channel: string;
        subject_id: string | null;
        detail: Record<string, unknown>;
      }>(
        tx,
        sql`SELECT actor_id, channel, subject_id, detail FROM audit_events WHERE kind = ${kind} ORDER BY id`,
      ),
    );

  it("stores only the hash, and the emailed URL resolves to the approver's Assignment", async () => {
    const { secret, link, message } = await approvalLink();
    expect(message.text).toContain(`${h.publicUrl}/email/${secret}`);
    const row = await linkRow(link.id);
    expect(row?.token_hash).toBe(createHash("sha256").update(secret).digest("hex"));
    expect(row?.token_hash).not.toContain(secret);
    expect(link.actor.id).toBe(h.people.approver.id);
    expect(link.email).toBe("approver@example.com");
    expect(link.requirementId).toBe("approval");
    expect(link.organization.slug).toBe(h.slug);
    expect(row?.expires_at.getTime()).toBe(h.clock.now().getTime() + 30 * DAY);
    expect((await audits("magic_link.issued")).map((a) => a.subject_id)).toContain(link.id);
  });

  it("expires after thirty days while its Assignment is open, and the rejection is audited", async () => {
    const { secret, link } = await approvalLink();
    const later = new Date(link.expiresAt.getTime() + 1);
    const resolved = await resolveMagicLink(h.db, secret, later, h.deps.defaults);
    expect(resolved).toMatchObject({ ok: false, reason: "expired", linkId: link.id });
    if (resolved.ok || !resolved.organizationId) throw new Error("expected a known rejection");
    await recordLinkRejection(h.db, {
      organizationId: resolved.organizationId,
      reason: resolved.reason,
      linkId: link.id,
      now: later,
    });
    const rejected = (await audits("magic_link.rejected")).filter((a) => a.subject_id === link.id);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.detail.reason).toBe("expired");
    expect(rejected[0]?.actor_id).toBeNull();
  });

  it("refuses a decision through an expired link, or toward another Requirement or Case", async () => {
    const { link } = await approvalLink();
    const revoked = (e: unknown) =>
      isServiceError(e, "not_permitted") && e.details.link_rejection === "revoked";
    await expect(decideBy(h, link, "Approve", { requirement_id: "budget" })).rejects.toSatisfy(
      revoked,
    );
    const other = await h.startPurchase({ amount: "10", vendor: "Elsewhere" });
    await expect(decideBy(h, link, "Approve", { case_id: other.case.id })).rejects.toSatisfy(
      revoked,
    );
    const now = h.clock.now();
    h.clock.set(new Date(link.expiresAt.getTime() + 1));
    try {
      await expect(decideBy(h, link, "Approve")).rejects.toSatisfy(
        (e) => isServiceError(e, "not_permitted") && e.details.link_rejection === "expired",
      );
    } finally {
      h.clock.set(now);
    }
    const reasons = (await audits("magic_link.rejected"))
      .filter((a) => a.subject_id === link.id)
      .map((a) => a.detail.reason);
    expect(reasons).toEqual(["revoked", "revoked", "expired"]);
  });

  it("answers unknown for a link that does not exist and names no Organization to audit", async () => {
    const before = (await audits("magic_link.rejected")).length;
    const resolved = await h.service.resolveMagicLink(randomBytes(32).toString("base64url"));
    expect(resolved).toEqual({ ok: false, reason: "unknown" });
    expect((await audits("magic_link.rejected")).length).toBe(before);
  });

  it("checks a link without using it, so a decision can use it after", async () => {
    const { link } = await approvalLink();
    const caller = { session: link.session, actor: link.actor, channel: "email" as const };
    const check = () =>
      runAs(h.deps, caller, "test", (ctx) =>
        checkMagicLink(ctx.tx, scopeOf(ctx), {
          session: ctx.session,
          linkId: link.id,
          signedInAs: undefined,
          caseId: link.caseId,
          requirementId: link.requirementId,
          defaults: h.deps.defaults,
          channel: "email",
        }),
      );
    const checked = await check();
    expect(checked).toMatchObject({
      id: link.id,
      actorId: h.people.approver.id,
      assignmentId: link.assignmentId,
    });
    expect(checked.spec?.id).toBe("approval");
    expect(await check()).toMatchObject({ id: link.id });
    expect((await linkRow(link.id))?.used_at).toBeNull();
    expect((await audits("magic_link.used")).map((a) => a.subject_id)).not.toContain(link.id);
    await decideBy(h, link, "Approve");
    expect((await linkRow(link.id))?.used_at).toBeTruthy();
    await expect(check()).rejects.toSatisfy(
      (e) => isServiceError(e, "conflict") && e.details.link_rejection === "used",
    );
  });

  it("is used once by a decision, which revokes the same person's other links for the Assignment", async () => {
    const first = await approvalLink();
    await h.service.resendMagicLink(first.secret);
    await h.drain();
    const resent = (await h.mailTo("approver")).find((m) =>
      m.text.includes("Here is a new link for Approval"),
    );
    if (!resent) throw new Error("No resent link.");
    const secondSecret = h.linkIn(resent);
    const second = await h.service.resolveMagicLink(secondSecret);
    if (!second.ok) throw new Error("The resent link did not open.");
    expect(second.link.assignmentId).toBe(first.link.assignmentId);

    const decided = await decideBy(h, first.link, "Approve");
    expect(decided.status).toBe(200);
    expect((await linkRow(first.link.id))?.used_at).toBeTruthy();
    expect((await linkRow(second.link.id))?.revoked_at).toBeTruthy();
    expect(await h.service.resolveMagicLink(first.secret)).toMatchObject({ reason: "used" });
    expect(await h.service.resolveMagicLink(secondSecret)).toMatchObject({ reason: "revoked" });
    const used = (await audits("magic_link.used")).filter((a) => a.subject_id === first.link.id);
    expect(used).toHaveLength(1);
    expect(used[0]?.channel).toBe("email");
  });

  it("records channel email on the history row and the Decision", async () => {
    const { link, caseId } = await approvalLink();
    await decideBy(h, link, "Approve", { rationale: "Within budget." });
    const history = await h.sql("admin", (tx) =>
      rows<{ command: string; channel: string; actor_id: string }>(
        tx,
        sql`SELECT command, channel, actor_id FROM case_history WHERE case_id = ${caseId} ORDER BY sequence DESC LIMIT 1`,
      ),
    );
    expect(history[0]).toEqual({
      command: "decide",
      channel: "email",
      actor_id: h.people.approver.id,
    });
    const decisions = await h.sql("admin", (tx) =>
      rows<{ channel: string; rationale: string; outcome: string }>(
        tx,
        sql`SELECT d.channel, d.rationale, d.outcome FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
             WHERE d.case_id = ${caseId} AND cr.requirement_id = 'approval'`,
      ),
    );
    expect(decisions).toEqual([
      { channel: "email", rationale: "Within budget.", outcome: "Approve" },
    ]);
  });

  it("leaves the link usable after a refused decision and audits the refusal on channel email", async () => {
    const { link, caseId } = await approvalLink();
    await expect(decideBy(h, link, "Return")).rejects.toSatisfy((e) =>
      isServiceError(e, "refused"),
    );
    expect((await linkRow(link.id))?.used_at).toBeNull();
    const refusals = (await audits("command_refused")).filter((a) => a.subject_id === caseId);
    expect(refusals.at(-1)?.channel).toBe("email");
    expect(refusals.at(-1)?.detail.code).toBe("rationale-required");
    expect((await decideBy(h, link, "Approve")).status).toBe(200);
    expect((await linkRow(link.id))?.used_at).toBeTruthy();
  });

  it("records one decision when the same link is posted twice at once", async () => {
    const { link, caseId } = await approvalLink();
    const results = await Promise.allSettled([
      decideBy(h, link, "Approve"),
      decideBy(h, link, "Approve"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected");
    expect(failed?.reason).toSatisfy(
      (e) => isServiceError(e, "conflict") && e.message === "This link was already used",
    );
    const lost = (await audits("magic_link.rejected")).filter((a) => a.subject_id === link.id);
    expect(lost.map((a) => a.detail.reason)).toEqual(["used"]);
    const decisions = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT d.id FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
             WHERE d.case_id = ${caseId} AND cr.requirement_id = 'approval'`,
      ),
    );
    expect(decisions).toHaveLength(1);
  });

  /** Every settled result is a success or a ServiceError, never a raw database error such as a deadlock. */
  const expectOneWinner = (results: PromiseSettledResult<unknown>[]) => {
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) {
      if (r.status === "fulfilled") continue;
      expect(
        (["conflict", "not_permitted", "refused"] as const).some((code) =>
          isServiceError(r.reason, code),
        ),
        String(r.reason),
      ).toBe(true);
    }
  };

  /**
   * A Case at Approval that the approver and the admin may both decide, with each one's link. The
   * admin is the second approver because the reviewer's own decision opens Approval, and the acting
   * Actor is not emailed about an Assignment their command opened.
   */
  const twoApprovers = async () => {
    await h.grantRole("admin", "Approver");
    const at = await h.purchaseToApproval();
    await h.drain();
    const linkOf = async (person: "approver" | "admin") =>
      (await h.linkFor(person, "Approval is waiting on you.")).link;
    return {
      caseId: at.case.id,
      approver: await linkOf("approver"),
      admin: await linkOf("admin"),
    };
  };

  it("lets two approvers decide one pool Assignment through their links at once without a deadlock", async () => {
    for (let round = 0; round < 3; round++) {
      const { approver, admin } = await twoApprovers();
      expectOneWinner(
        await Promise.allSettled([decideBy(h, approver, "Approve"), decideBy(h, admin, "Approve")]),
      );
    }
  });

  it("lets a link decision race a decision in the app by another approver without a deadlock", async () => {
    for (let round = 0; round < 3; round++) {
      const { caseId, approver } = await twoApprovers();
      expectOneWinner(
        await Promise.allSettled([
          decideBy(h, approver, "Approve"),
          h.decide("admin", caseId, "approval", "Approve"),
        ]),
      );
    }
  });

  it("refuses sign-in-only Requirements without the recipient's session and accepts theirs", async () => {
    const at = await h.purchaseToApproval();
    await h.run("add-requirement", "admin", {
      project_id: h.organization.projectId,
      case_id: at.case.id,
      reason: "The contract needs a signed-in sign-off.",
      requirement: {
        id: "sign-off",
        name: "Contract sign-off",
        kind: "approval",
        satisfiedBy: { any: true },
        assignment: { members: ["approver@example.com"] },
        requireSignIn: true,
      },
    });
    await h.drain();
    const { secret, link } = await h.linkFor("approver", "Contract sign-off is waiting on you.");
    const page = await h.service.emailLanding(link, secret);
    expect(page.signIn).toMatchObject({ required: true, satisfied: false });
    expect(page.recipient.whyYouMayAct).toBe("You are named on this requirement.");
    expect(page.signIn.href).toBe(
      `/auth/sign-in?organization=${h.slug}&return_to=%2Femail%2F${secret}&login_hint=approver%40example.com`,
    );

    await expect(decideBy(h, link, "Approve")).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted") && e.details.link_rejection === "sign_in_required",
    );
    await expect(
      decideBy(h, link, "Approve", { signedInAs: h.people.reviewer.id }),
    ).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted") && e.details.link_rejection === "wrong_actor",
    );
    const reasons = (await audits("magic_link.rejected"))
      .filter((a) => a.subject_id === link.id)
      .map((a) => a.detail.reason);
    expect(reasons).toEqual(["sign_in_required", "wrong_actor"]);
    expect((await linkRow(link.id))?.used_at).toBeNull();
    const ok = await decideBy(h, link, "Approve", { signedInAs: h.people.approver.id });
    expect(ok.status).toBe(200);
    expect((await linkRow(link.id))?.used_at).toBeTruthy();
  });

  it("shows on the page what the Requirement still needs and why this person may act", async () => {
    const at = await h.purchaseToApproval();
    await h.run("add-requirement", "admin", {
      project_id: h.organization.projectId,
      case_id: at.case.id,
      reason: "The signed contract must be on file.",
      requirement: {
        id: "contract-review",
        name: "Contract review",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Approver" },
        requires: { documents: [{ type: "quote" }] },
      },
    });
    await h.drain();
    const { secret, link: reviewLink } = await h.linkFor(
      "approver",
      "Contract review is waiting on you.",
    );
    const page = await h.service.emailLanding(reviewLink, secret);
    expect(page.requirement.missing.length).toBeGreaterThan(0);
    expect(page.requirement.missing.join(" ")).toMatch(/quote/i);
    expect(page.recipient.whyYouMayAct).toBe("You hold the Approver role in Purchasing.");

    const approval = await approvalLink();
    const named = await h.service.emailLanding(approval.link, approval.secret);
    expect(named.requirement.missing).toEqual([]);
    expect(named.recipient.whyYouMayAct).toBe("You hold the Approver role in Purchasing.");
  });

  it("stops working when the Assignment completes because another approver decided", async () => {
    await h.grantRole("admin", "Approver");
    const { link, secret } = await approvalLink();
    await h.decide("admin", link.caseId, "approval", "Approve");
    expect((await linkRow(link.id))?.revoked_at).toBeTruthy();
    expect(await h.service.resolveMagicLink(secret)).toMatchObject({ reason: "revoked" });
    await expect(decideBy(h, link, "Approve")).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted") && e.details.link_rejection === "revoked",
    );
  });

  it("stops working when the Requirement is reassigned away from the recipient", async () => {
    const { link, secret } = await approvalLink();
    await h.run("reassign", "admin", {
      project_id: link.projectId,
      case_id: link.caseId,
      requirement_id: "approval",
      assignee_actor_ids: [h.people.admin.id],
    });
    expect((await linkRow(link.id))?.revoked_at).toBeTruthy();
    expect(await h.service.resolveMagicLink(secret)).toMatchObject({ reason: "revoked" });
  });

  it("stops working for a removed Member", async () => {
    const { link, secret } = await approvalLink();
    const restore = await h.removeMember("approver");
    try {
      expect(await h.service.resolveMagicLink(secret)).toMatchObject({
        ok: false,
        reason: "revoked",
        linkId: link.id,
      });
      // A page opened before the removal cannot record the decision either.
      await expect(decideBy(h, link, "Approve")).rejects.toSatisfy(
        (e) => isServiceError(e, "not_permitted") && e.details.link_rejection === "revoked",
      );
      expect((await linkRow(link.id))?.used_at).toBeNull();
    } finally {
      await restore();
    }
  });

  it("stops working for a disabled Actor", async () => {
    const { link, secret } = await approvalLink();
    const restore = await h.updateActor(link.actor.id, { disabled_at: h.clock.now() });
    try {
      expect(await h.service.resolveMagicLink(secret)).toMatchObject({
        ok: false,
        reason: "revoked",
        linkId: link.id,
      });
    } finally {
      await restore();
    }
  });

  it("leaves a link more than a day past its expiry alone when revoking", async () => {
    const { link } = await approvalLink();
    const stale = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id)
            VALUES (${stale}, ${h.organization.organizationId}, ${link.projectId}, ${randomBytes(32).toString("hex")},
                    ${link.actor.id}, ${link.assignmentId}, ${new Date(h.clock.now().getTime() - 25 * HOUR)}, ${h.people.admin.id})`,
      ),
    );
    const revoked = await h.sql("admin", (tx) =>
      revokeLinksForAssignments(tx, h.clock.now(), [link.assignmentId]),
    );
    expect(revoked).toBeGreaterThanOrEqual(1);
    expect((await linkRow(link.id))?.revoked_at).toBeTruthy();
    expect((await linkRow(stale))?.revoked_at).toBeNull();
  });

  it("purges a link a day past its expiry by the database clock and keeps a live one", async () => {
    const { link } = await approvalLink();
    // Expiry is judged by the database's clock, so these rows are placed against it, not the fake one.
    const insert = (id: string, expires: ReturnType<typeof sql>) =>
      h.sql("admin", (tx) =>
        tx.execute(
          sql`INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id)
              VALUES (${id}, ${h.organization.organizationId}, ${link.projectId}, ${randomBytes(32).toString("hex")},
                      ${link.actor.id}, ${link.assignmentId}, ${expires}, ${h.people.admin.id})`,
        ),
      );
    const past = uuidv7();
    const future = uuidv7();
    await insert(past, sql`now() - interval '25 hours'`);
    await insert(future, sql`now() + interval '30 days'`);
    const report = await h.worker.maintenance();
    expect(report?.magicLinks).toBeGreaterThanOrEqual(1);
    expect(await linkRow(past)).toBeUndefined();
    expect(await linkRow(future)).toBeDefined();
  });
});

describe.skipIf(!hasDatabase())("emailed links under a sign-in floor", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ defaults: { require_sign_in_for_decisions: true } });
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  it("refuses a decision without a session when the profile requires sign-in", async () => {
    await h.purchaseToApproval();
    await h.drain();
    const { link } = await h.linkFor("approver", "Approval is waiting on you.");
    await expect(decideBy(h, link, "Approve")).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted") && e.details.link_rejection === "sign_in_required",
    );
    const ok = await decideBy(h, link, "Approve", { signedInAs: h.people.approver.id });
    expect(ok.status).toBe(200);
  });

  it("refuses any operation but decide through an emailed link", async () => {
    await h.purchaseToApproval();
    await h.drain();
    const { link } = await h.linkFor("approver", "Approval is waiting on you.");
    await expect(
      h.service.execute("get-case", emailCaller(link), {
        project_id: link.projectId,
        case_id: link.caseId,
      }),
    ).rejects.toSatisfy(isNotPermitted);
  });
});

/**
 * An External Participant's link (2; docs/tenancy-and-authorization.md, Actors): resolved under the
 * owning Organization's System session with the participant recorded as actor, needing no sign-in
 * whatever the profile floor, and answering as no longer working where the deployment sends them no
 * links.
 */
describe.skipIf(!hasDatabase())("an External Participant's link", () => {
  let h: Harness;
  let f: PartyFixture;
  let dana: { actor_id: string };
  beforeAll(async () => {
    // The floor binds Members only.
    h = await createHarness({ defaults: { require_sign_in_for_decisions: true } });
    f = await partyFixture(h);
    dana = await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
  });
  afterAll(async () => {
    await h.close();
  });

  const rejections = (actorId: string) =>
    h.sql("system", (tx) =>
      rows<{ detail: { reason: string }; created_by_actor_id: string; actor_id: string | null }>(
        tx,
        sql`SELECT detail, created_by_actor_id, actor_id FROM audit_events
             WHERE kind = 'magic_link.rejected' AND actor_id = ${actorId} ORDER BY occurred_at, id`,
      ),
    );

  it("opens under the System's session as the participant, and decides without a sign-in", async () => {
    const c = await f.start(f.ferncliff);
    const { link } = await f.linkTo("dana@ferncliff.example");
    expect(link).toMatchObject({
      session: {
        organizationId: h.organization.organizationId,
        actorId: h.organization.systemActorId,
      },
      actor: { id: dana.actor_id, kind: "external_participant", displayName: "Dana Reyes" },
      email: "dana@ferncliff.example",
      caseId: c.id,
      requirementId: REPORTS,
      organization: { slug: h.slug },
    });
    for (const [type, text] of [
      ["financial-report", "Financial."],
      ["performance-report", "Performance."],
    ] as const) {
      await h.service.emailAddEvidence(link, { file: emailFile(text), documentTypeSlug: type });
    }
    await decideBy(h, link, "Submit");
    // A second post loses: refused, audited under the System's session as hers.
    const second = await decideBy(h, link, "Submit").catch((e: unknown) => e);
    expect(isServiceError(second, "conflict")).toBe(true);
    expect(await rejections(dana.actor_id)).toEqual([
      { detail: { reason: "used" }, created_by_actor_id: dana.actor_id, actor_id: dana.actor_id },
    ]);
  });

  it("is minted for the demo seed only toward a participant's open Assignment, never a Member's or where links are off", async () => {
    const c = await f.start(f.ferncliff);
    const mint = (actorId: string, requirementId: string, links = true) =>
      linkForOpenAssignment(
        h.db,
        h.clock.now(),
        { publicUrl: h.deps.publicUrl, defaults: { external_participant_links: links } },
        { organizationId: h.organization.organizationId, actorId, caseId: c.id, requirementId },
      );
    expect(await mint(dana.actor_id, REPORTS, false)).toBeUndefined();
    const opened = await h.service.resolveMagicLink((await mint(dana.actor_id, REPORTS)) ?? "");
    if (!opened.ok) throw new Error(`The link did not open: ${opened.reason}`);
    for (const type of ["financial-report", "performance-report"])
      await h.service.emailAddEvidence(opened.link, {
        file: emailFile(type),
        documentTypeSlug: type,
      });
    await decideBy(h, opened.link, "Submit");
    // The review, reassigned to the grants manager by name, asks a Member, whom a notice reaches instead.
    await h.run("reassign", "admin", {
      project_id: f.projectId,
      case_id: c.id,
      requirement_id: REVIEW,
      assignee_actor_ids: [h.people.reviewer.id],
    });
    expect(await mint(h.people.reviewer.id, REVIEW)).toBeUndefined();
    const issued = await h.sql("system", (tx) =>
      rows<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'magic_link.issued' AND subject_id = ${opened.link.id}`,
      ),
    );
    expect(issued.map((e) => e.detail)).toEqual([
      expect.objectContaining({ recipient_actor_id: dana.actor_id, reason: "demo seed" }),
    ]);
  });

  it("no longer works where the deployment sends participants no links", async () => {
    await f.start(f.ferncliff);
    const { secret } = await f.linkTo("dana@ferncliff.example");
    const off = await resolveMagicLink(h.db, secret, h.clock.now(), {
      external_participant_links: false,
    });
    expect(off).toMatchObject({ ok: false, reason: "revoked", actorId: dana.actor_id });
  });
});
