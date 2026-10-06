import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ResolvedLink } from "../auth/magic-links.ts";
import { isServiceError } from "../errors.ts";
import { ensureRole } from "../organization/writes.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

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
    await h.close();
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
      ).rejects.toSatisfy(
        (e) =>
          isServiceError(e, "refused") &&
          (e.details.refusal as { code: string }).code === "project-archived",
      );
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
