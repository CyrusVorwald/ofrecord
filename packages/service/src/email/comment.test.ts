import { cantDo, stepAside } from "@ofrecord/engine";
import { createComment as createCommentContract } from "@ofrecord/schemas/contracts/collaboration";
import type { PermissionName } from "@ofrecord/schemas/lists";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ResolvedLink } from "../auth/magic-links.ts";
import { isServiceError } from "../errors.ts";
import { ensureRole } from "../organization/writes.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  decideByLink,
  type Harness,
  hasDatabase,
  linkCaller,
  refusedWith,
} from "../testing/harness.ts";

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
    ({ link } = await h.linkFor("approver", "approval"));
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
    // The words are the shared schema's, which its own test pins; here, the body is named.
    const owner = (body: string) =>
      (
        createCommentContract.input.safeParse({ case_id: link.caseId, body }).error?.issues ?? []
      ).map((i) => `${i.path.join(".")}: ${i.message}`);
    for (const body of ["   ", "x".repeat(10_001)]) {
      const said = await problem(body);
      expect(said).toEqual(owner(body));
      expect(said).toEqual([expect.stringMatching(/^body: /)]);
    }
  });

  it("refuses a recipient who may complete assignments but not write in the project", async () => {
    const { organizationId } = h.organization;
    const signer: PermissionName[] = ["project.read", "project.assignments.complete"];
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
    const { link: theirs } = await h.linkFor("reviewer", "sign-off");
    await h.revokeGrants("reviewer");
    await h.grantRole("reviewer", "Signer");
    const asReviewer = { signedInAs: h.people.reviewer.id, body: "Hello." };
    await expect(h.service.emailComment(theirs, asReviewer)).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted") && e.status === 403 && !e.details.link_rejection,
    );
  });

  it("refuses in an archived project, and through a used link", async () => {
    // archive-project refuses a Project with open cases (the engine's refusal), so only the owner
    // can stage an open case's Project archived, as one archived while the email was on its way.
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
    await decideByLink(h, link, "Approve", { signedInAs: h.people.approver.id });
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
    ({ link } = await h.linkFor("approver", "approval"));
  });
  afterAll(async () => {
    await h?.close();
  });

  it("tells whoever may reassign it why, not the starter, by a mention, and leaves the person asked (outside O25)", async () => {
    const view = await h.service.emailLanding(link, "s", undefined);
    // Riley Requester started the case but may not reassign an approval; Avery Admin may.
    expect(view.cantDo?.told).toEqual([h.people.admin.displayName]);
    expect(view.cantDo).not.toHaveProperty("aside");
    const told = await h.service.emailCantDo(link, {
      reason: "  I am away until\r\n3 November.  ",
    });
    expect(told).toEqual({ told: [h.people.admin.displayName] });
    const [comment] = await h.sql("admin", (tx) =>
      rows<{ body: string; channel: string; author_actor_id: string }>(
        tx,
        sql`SELECT (SELECT v.body FROM comment_versions v WHERE v.comment_id = c.id ORDER BY v.id DESC LIMIT 1) AS body, c.channel, c.author_actor_id
              FROM comments c WHERE c.case_id = ${link.caseId} ORDER BY c.created_at DESC LIMIT 1`,
      ),
    );
    expect(comment).toEqual({
      body: `@[${h.people.admin.displayName}](actor:${h.people.admin.id}) ${cantDo.comment("Approval", "I am away until\n3 November.")}`,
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
    // Beside the comment, an acknowledgement tells them at once, whatever their summary setting,
    // named for what the person cannot do, its id naming the Requirement to reassign by its row.
    const acked = await h.sql("system", (tx) =>
      rows<{ id: string; name: string; assignee: string }>(
        tx,
        sql`SELECT cr.requirement_id AS id, cr.spec->>'name' AS name, ac.display_name AS assignee FROM case_requirements cr
              JOIN assignments a ON a.case_requirement_id = cr.id JOIN actors ac ON ac.id = a.assignee_actor_id
             WHERE cr.case_id = ${link.caseId} AND cr.requirement_id LIKE 'cant-%'`,
      ),
    );
    expect(acked).toEqual([
      {
        id: expect.stringMatching(/^cant-[0-9a-f-]{36}-[0-9a-f]{12}$/),
        name: expect.stringMatching(/^Ada Approver can't approve /),
        assignee: h.people.admin.displayName,
      },
    ]);
  });

  it("is told at most three times an hour from one link", async () => {
    for (const n of [1, 2]) await h.service.emailCantDo(link, { reason: `Away ${n}.` });
    await expect(h.service.emailCantDo(link, { reason: "Away 3." })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === cantDo.tooMany,
    );
  });

  it("refuses a blank reason, and a participant", async () => {
    await expect(h.service.emailCantDo(link, { reason: "  " })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === cantDo.reasonMissing,
    );
    const participant = { ...link, actor: { ...link.actor, kind: "external_participant" } };
    await expect(
      h.service.emailCantDo(participant as ResolvedLink, { reason: "Away." }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_permitted"));
  });

  it("tells whoever manages the project's assignments whether or not the starter is here", async () => {
    const restore = await h.removeMember("requester");
    try {
      const view = await h.service.emailLanding(link, "s", undefined);
      expect(view.cantDo?.told).toEqual([h.people.admin.displayName]);
    } finally {
      await restore();
    }
  });
});

/**
 * Stepping aside from an emailed link (wave 7, outside O25): while others the Requirement asks may
 * decide it, the person steps out, it waits on the others alone, and they are told at once.
 */
describe.skipIf(!hasDatabase())("stepping aside through an emailed link", () => {
  let h: Harness;
  let link: ResolvedLink;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    await h.grantRole("admin", "Approver");
    await h.purchaseToApproval({ vendor: "Stepped aside by email" });
    await h.drain();
    ({ link } = await h.linkFor("approver", "approval"));
  });
  afterAll(async () => {
    await h?.close();
  });

  const comments = () =>
    h.sql("admin", (tx) =>
      rows<{ body: string }>(
        tx,
        sql`SELECT (SELECT v.body FROM comment_versions v WHERE v.comment_id = c.id ORDER BY v.id DESC LIMIT 1) AS body
              FROM comments c WHERE c.case_id = ${link.caseId} ORDER BY c.created_at`,
      ),
    );

  it("cannot be taken through the registry by a link, which may only decide", async () => {
    await expect(
      h.runFull("claim-assignment", linkCaller(link), {
        project_id: link.projectId,
        case_id: link.caseId,
        requirement_id: link.requirementId,
        aside: true,
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_permitted"));
  });

  it("offers it while others may decide, asks them alone, tells them, saves the reason with it, and closes the person's link", async () => {
    const view = await h.service.emailLanding(link, "s", undefined);
    expect(view.cantDo?.aside).toEqual({ others: [h.people.admin.displayName], kind: "approval" });
    const done = await h.service.emailStepAside(link, { reason: " Away until Monday. " });
    // Who is asked now, read after the command (review N7).
    expect(done).toEqual({ asked: [h.people.admin.displayName] });
    expect((await comments()).map((c) => c.body)).toEqual([
      stepAside.comment("Approval", "Away until Monday."),
    ]);
    await h.drain();
    const open = await h.sql("system", (tx) =>
      rows<{ assignee: string | null }>(
        tx,
        sql`SELECT a.assignee_actor_id AS assignee FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${link.caseId} AND cr.requirement_id = ${link.requirementId} AND a.status = 'open'`,
      ),
    );
    expect(open).toEqual([{ assignee: h.people.admin.id }]);
    const told = await h.sql("system", (tx) =>
      rows<{ kind: string; actor_id: string }>(
        tx,
        sql`SELECT kind, actor_id FROM notifications WHERE case_id = ${link.caseId} AND detail ? 'aside_by_actor_id'`,
      ),
    );
    expect(told).toEqual([{ kind: "reassigned", actor_id: h.people.admin.id }]);
    // The link was checked, not used; its Assignment closed, so it stops by itself.
    const [mine] = await h.sql("admin", (tx) =>
      rows<{ status: string; used_at: Date | null }>(
        tx,
        sql`SELECT a.status, l.used_at FROM magic_links l JOIN assignments a ON a.id = l.assignment_id WHERE l.id = ${link.id}`,
      ),
    );
    expect(mine).toEqual({ status: "cancelled", used_at: null });
  });

  it("refused, leaves no comment saying it happened (review S1)", async () => {
    // Avery is now the only one asked: stepping aside would leave no one.
    const fresh = await h.linkFor("admin", "approval", "reassigned");
    await expect(h.service.emailStepAside(fresh.link, { reason: "Me too." })).rejects.toSatisfy(
      refusedWith("aside-too-few"),
    );
    expect((await comments()).map((c) => c.body)).toEqual([
      stepAside.comment("Approval", "Away until Monday."),
    ]);
  });
});
