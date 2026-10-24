import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ResolvedLink } from "../auth/magic-links.ts";
import { isServiceError } from "../errors.ts";
import { ensureRole } from "../organization/writes.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, refusedWith } from "../testing/harness.ts";

/**
 * Commenting from the emailed page (docs/api-surface.md, Emailed pages) under the link's own rule:
 * the comment is top-level on channel email, sign-in is needed where deciding needs it, and the
 * link stays usable for the decision. Its own harness, since every decision here needs sign-in.
 */
describe.skipIf(!hasDatabase())("commenting through an emailed link", () => {
  let h: Harness;
  let link: ResolvedLink;
  beforeAll(async () => {
    h = await createHarness({ defaults: { require_sign_in_for_decisions: true } });
    await h.installPurchaseRequest();
    await h.purchaseToApproval({ vendor: "Commented by email" });
    await h.drain();
    ({ link } = await h.linkFor("approver", "Approval is waiting on you."));
  });
  afterAll(async () => {
    await h?.close();
  });

  const signedIn = () => ({ signedInAs: h.people.approver.id });
  const usedAt = async () =>
    (
      await h.sql("admin", (tx) =>
        rows<{ used_at: Date | null }>(
          tx,
          sql`SELECT used_at FROM magic_links WHERE id = ${link.id}`,
        ),
      )
    )[0]?.used_at;

  it("posts a top-level comment on channel email, once the recipient signs in, and leaves the link unused", async () => {
    await expect(h.service.emailComment(link, { body: "Looks right." })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted") && e.details.link_rejection === "sign_in_required",
    );
    await expect(
      h.service.emailComment(link, { signedInAs: h.people.reviewer.id, body: "Looks right." }),
    ).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted") && e.details.link_rejection === "wrong_actor",
    );
    const posted = await h.service.emailComment(link, { ...signedIn(), body: "  Looks right.  " });
    expect(posted).toMatchObject({
      case_id: link.caseId,
      parent_comment_id: null,
      body: "Looks right.",
      author_actor_id: h.people.approver.id,
      channel: "email",
    });
    expect(await usedAt()).toBeNull();
  });

  it("refuses a blank or too long comment at its body", async () => {
    const problem = (body: string) =>
      h.service.emailComment(link, { ...signedIn(), body }).then(
        () => "posted",
        (e) =>
          isServiceError(e, "invalid")
            ? (e.details.issues as { path: string[]; message: string }[]).map(
                (i) => `${i.path.join(".")}: ${i.message}`,
              )
            : e,
      );
    expect(await problem("   ")).toEqual(["body: Write a comment first."]);
    expect(await problem("x".repeat(10_001))).toEqual([
      "body: A comment is at most 10,000 characters.",
    ]);
  });

  it("refuses a recipient who may complete assignments but not write in the project", async () => {
    const { organizationId } = h.organization;
    const signer = ["project.read", "project.assignments.complete"];
    await h.sql("admin", (tx) =>
      ensureRole(tx, { organizationId, actorId: h.people.admin.id }, "Signer", signer),
    );
    await h.run("add-requirement", "admin", {
      project_id: link.projectId,
      case_id: link.caseId,
      requirement: {
        id: "sign-off",
        name: "Sign-off",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { members: [h.people.reviewer.email] },
      },
      reason: "The reviewer signs off.",
    });
    await h.drain();
    const { link: theirs } = await h.linkFor("reviewer", "Sign-off is waiting on you.");
    await h.revokeGrants("reviewer");
    await h.grantRole("reviewer", "Signer");
    const asReviewer = { signedInAs: h.people.reviewer.id, body: "Hello." };
    await expect(h.service.emailComment(theirs, asReviewer)).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted") && e.status === 403 && !e.details.link_rejection,
    );
  });

  it("refuses in an archived project, and through a used link", async () => {
    const archive = (at: Date | null) =>
      h.sql("admin", (tx) =>
        tx.execute(sql`UPDATE projects SET archived_at = ${at} WHERE id = ${link.projectId}`),
      );
    await archive(h.clock.now());
    try {
      await expect(
        h.service.emailComment(link, { ...signedIn(), body: "Too late." }),
      ).rejects.toSatisfy(refusedWith("project-archived"));
    } finally {
      await archive(null);
    }
    await h.sql("admin", (tx) =>
      tx.execute(sql`UPDATE magic_links SET used_at = ${h.clock.now()} WHERE id = ${link.id}`),
    );
    await expect(h.service.emailComment(link, { ...signedIn(), body: "After." })).rejects.toSatisfy(
      (e) => isServiceError(e, "conflict") && e.details.link_rejection === "used",
    );
  });
});

/**
 * "I can't do this" from a Member's emailed page (DECISIONS.md, from an emailed page a person may
 * say "I can't do this"): a comment that mentions whoever manages the case, with the reason, the
 * person staying asked and the link unused.
 */
describe.skipIf(!hasDatabase())("saying I can't do this through an emailed link", () => {
  let h: Harness;
  let link: ResolvedLink;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    await h.purchaseToApproval({ vendor: "Handed back by email" });
    await h.drain();
    ({ link } = await h.linkFor("approver", "Approval is waiting on you."));
  });
  afterAll(async () => {
    await h?.close();
  });

  it("tells the person who started the case why, by a mention, and leaves the person asked", async () => {
    const view = await h.service.emailLanding(link, "s", undefined);
    expect(view.cantDo).toEqual({ told: [h.people.requester.displayName] });
    const told = await h.service.emailCantDo(link, {
      reason: "  I am away until\r\n3 November.  ",
    });
    expect(told).toEqual({ told: [h.people.requester.displayName] });
    const [comment] = await h.sql("admin", (tx) =>
      rows<{ body: string; channel: string; author_actor_id: string }>(
        tx,
        sql`SELECT body, channel, author_actor_id FROM comments WHERE case_id = ${link.caseId} ORDER BY created_at DESC LIMIT 1`,
      ),
    );
    expect(comment).toEqual({
      body: `@[${h.people.requester.displayName}](actor:${h.people.requester.id}) I can't do Approval: I am away until\n3 November.`,
      channel: "email",
      author_actor_id: h.people.approver.id,
    });
    const [still] = await h.sql("admin", (tx) =>
      rows<{ status: string; used_at: Date | null }>(
        tx,
        sql`SELECT a.status, l.used_at FROM magic_links l JOIN assignments a ON a.id = l.assignment_id WHERE l.id = ${link.id}`,
      ),
    );
    expect(still).toEqual({ status: "open", used_at: null });
    // Beside the comment, an acknowledgement tells them at once, whatever their summary setting.
    const acked = await h.sql("system", (tx) =>
      rows<{ name: string; assignee: string }>(
        tx,
        sql`SELECT cr.spec->>'name' AS name, ac.display_name AS assignee FROM case_requirements cr
              JOIN assignments a ON a.case_requirement_id = cr.id JOIN actors ac ON ac.id = a.assignee_actor_id
             WHERE cr.case_id = ${link.caseId} AND cr.requirement_id LIKE 'cant-%'`,
      ),
    );
    expect(acked).toEqual([
      { name: "Ada Approver can't do Approval", assignee: h.people.requester.displayName },
    ]);
  });

  it("is told at most three times an hour from one link", async () => {
    for (const n of [1, 2]) await h.service.emailCantDo(link, { reason: `Away ${n}.` });
    await expect(h.service.emailCantDo(link, { reason: "Away 3." })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && /Wait an hour/.test(e.message),
    );
  });

  it("refuses a blank reason, and a participant", async () => {
    await expect(h.service.emailCantDo(link, { reason: "  " })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "Say why, so they can ask someone else.",
    );
    const participant = { ...link, actor: { ...link.actor, kind: "external_participant" } };
    await expect(
      h.service.emailCantDo(participant as ResolvedLink, { reason: "Away." }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_permitted"));
  });

  it("tells whoever manages the project's assignments once the starter is gone", async () => {
    const restore = await h.removeMember("requester");
    try {
      const view = await h.service.emailLanding(link, "s", undefined);
      expect(view.cantDo?.told).toEqual([h.people.admin.displayName]);
    } finally {
      await restore();
    }
  });
});
