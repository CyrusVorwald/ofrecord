import { VERSION_DRAFT_MAX } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { ensureRole } from "../organization/writes.ts";
import { one, withSession } from "../session/index.ts";
import {
  asOwner,
  createHarness,
  type Harness,
  hasDatabase,
  isNotPermitted,
  type PurchaseRequest,
} from "../testing/harness.ts";

type Unsent = { place: string; body: string; updated_at: string | null };
type Listed = { items: { actor_id: string; updated_at: string }[] };

/**
 * Editors' unsaved drafts on the server (wave 7, AU-11; DECISIONS.md, Process and form editor drafts
 * move to the server): kept as unsent words are, at the place `version` of a Process, a Form, or a
 * Policy, the writer's alone; another who may save its versions learns only who keeps one and
 * when; saving the version clears the saver's.
 */
describe.skipIf(!hasDatabase())("editor drafts", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  let policyId: string;
  let author: Awaited<ReturnType<Harness["addMember"]>>;
  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
    await h.sql("admin", (tx) =>
      ensureRole(
        tx,
        { organizationId: h.organization.organizationId, actorId: h.people.admin.id },
        "Definer",
        ["project.read", "project.definitions.manage"],
      ),
    );
    author = await h.addMember("author", "Ari Author", "Definer");
    policyId = (
      await h.run<{ id: string }>("create-policy", "admin", {
        project_id: h.organization.projectId,
        name: "Delegation",
        slug: "delegation-draft",
      })
    ).id;
    await h.run("save-policy-version", "admin", {
      policy_id: policyId,
      text: "One.",
      effective_from: "2026-01-01",
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  const subjects = () => [
    { process_id: purchase.processId },
    { form_id: purchase.formId },
    { policy_id: policyId },
  ];

  it("keeps each definition's draft for its writer and tells another definer only who and when", async () => {
    for (const subject of subjects()) {
      const body = JSON.stringify({
        base_version_id: null,
        value: { draft: Object.keys(subject) },
      });
      expect(
        await h.run<Unsent>("save-unsent-text", "admin", { ...subject, place: "version", body }),
      ).toMatchObject({ ...subject, place: "version", body });
      const own = await h.run<{ items: Unsent[] }>("list-unsent-texts", "admin", subject);
      expect(own.items.map((u) => [u.place, u.body])).toEqual([["version", body]]);
      // Another definer reads no words, only that the admin keeps a draft and since when.
      expect(
        (await h.run<{ items: Unsent[] }>("list-unsent-texts", author, subject)).items,
      ).toEqual([]);
      const others = await h.run<Listed>("list-version-drafts", author, subject);
      expect(others.items.map((d) => d.actor_id)).toEqual([h.people.admin.id]);
      expect(JSON.stringify(others)).not.toContain("draft");
      // The writer's own is not among the others'.
      expect((await h.run<Listed>("list-version-drafts", "admin", subject)).items).toEqual([]);
      // Someone who may not save its versions is not told.
      await expect(h.run("list-version-drafts", "requester", subject)).rejects.toSatisfy(
        isNotPermitted,
      );
    }
  });

  it("keeps an admin's draft from a second admin, whose own every read and row leaves out the first's words (AU-11)", async () => {
    // A second administrator, who holds every permission, the audit log's read included.
    const second = await h.addMember("second-admin", "Sam Second", "Admin");
    const subject = { policy_id: policyId };
    const body = JSON.stringify({
      base_version_id: null,
      value: { secret: "Words not yet saved" },
    });
    await h.run("save-unsent-text", "admin", { ...subject, place: "version", body });
    expect((await h.run<{ items: Unsent[] }>("list-unsent-texts", second, subject)).items).toEqual(
      [],
    );
    const others = await h.run<Listed>("list-version-drafts", second, subject);
    expect(others.items.map((d) => d.actor_id)).toEqual([h.people.admin.id]);
    expect(JSON.stringify(others)).not.toContain("Words not yet saved");
    // Under the second admin's own session the row itself is out of reach (row security).
    const seen = await withSession(h.db, second.session, (tx) =>
      one<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM unsent_texts WHERE place = 'version' AND body LIKE '%Words not yet saved%'`,
      ),
    );
    expect(seen?.n).toBe(0);
  });

  it("keeps a definition's longer draft at its version alone, and refuses a place it has not", async () => {
    const long = JSON.stringify({ value: "x".repeat(30_000) });
    await expect(
      h.run("save-unsent-text", "admin", { policy_id: policyId, place: "version", body: long }),
    ).resolves.toMatchObject({ body: long });
    const tooLong = "x".repeat(VERSION_DRAFT_MAX + 1);
    await expect(
      h.run("save-unsent-text", "admin", { policy_id: policyId, place: "version", body: tooLong }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    const caseId = (await h.submittedPurchase()).id;
    await expect(
      h.run("save-unsent-text", "admin", { case_id: caseId, place: "comment", body: long }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    for (const [subject, place] of [
      [{ form_id: purchase.formId }, "intake"],
      [{ policy_id: policyId }, "comment"],
      [{ case_id: caseId }, "version"],
    ] as const)
      await expect(
        h.run("save-unsent-text", "admin", { ...subject, place, body: "x" }),
      ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("clears the saver's draft when they save the version, and no one else's", async () => {
    const body = JSON.stringify({ value: "draft" });
    for (const subject of subjects()) {
      await h.run("save-unsent-text", "admin", { ...subject, place: "version", body });
      await h.run("save-unsent-text", author, { ...subject, place: "version", body });
    }
    const definition = await h.sql("admin", (tx) =>
      one<{ definition: unknown }>(
        tx,
        sql`SELECT definition FROM process_versions WHERE id = ${purchase.processVersionId}`,
      ),
    );
    await h.run("save-process-version", "admin", {
      project_id: h.organization.projectId,
      process_id: purchase.processId,
      definition: definition?.definition,
      base_version_id: purchase.processVersionId,
    });
    const schema = await h.sql("admin", (tx) =>
      one<{ schema: unknown; id: string }>(
        tx,
        sql`SELECT v.schema, v.id FROM form_versions v JOIN forms f ON f.current_version_id = v.id WHERE f.id = ${purchase.formId}`,
      ),
    );
    await h.run("save-form-version", "admin", {
      form_id: purchase.formId,
      schema: schema?.schema,
      base_version_id: schema?.id,
    });
    await h.run("save-policy-version", "admin", {
      policy_id: policyId,
      text: "Two.",
      effective_from: "2026-02-01",
    });
    for (const subject of subjects()) {
      expect(
        (await h.run<{ items: Unsent[] }>("list-unsent-texts", "admin", subject)).items,
      ).toEqual([]);
      expect(
        (await h.run<{ items: Unsent[] }>("list-unsent-texts", author, subject)).items,
      ).toHaveLength(1);
      expect(
        (await h.run<Listed>("list-version-drafts", "admin", subject)).items.map((d) => d.actor_id),
      ).toEqual([author.actor.id]);
    }
  });

  it("keeps an editor's draft past the 30-day purge, which takes other unsent words", async () => {
    await h.run("save-unsent-text", "admin", {
      policy_id: policyId,
      place: "version",
      body: JSON.stringify({ value: "kept for good" }),
    });
    await asOwner(
      h,
      ["unsent_texts", "processes", "forms", "policies"],
      sql.raw(
        "ALTER TABLE unsent_texts DISABLE TRIGGER unsent_texts_set_updated_at; UPDATE unsent_texts SET updated_at = now() - interval '90 days' WHERE place = 'version'; ALTER TABLE unsent_texts ENABLE TRIGGER unsent_texts_set_updated_at",
      ),
    );
    await h.worker.maintenance();
    const kept = await h.run<{ items: Unsent[] }>("list-unsent-texts", "admin", {
      policy_id: policyId,
    });
    expect(kept.items.map((u) => u.body)).toEqual([JSON.stringify({ value: "kept for good" })]);
  });

  it("refuses a policy version saved over one saved since the editor opened", async () => {
    const latest = async () =>
      (
        await h.sql("admin", (tx) =>
          one<{ id: string }>(
            tx,
            sql`SELECT current_version_id AS id FROM policies WHERE id = ${policyId}`,
          ),
        )
      )?.id;
    const base = await latest();
    await h.run("save-policy-version", author, {
      policy_id: policyId,
      text: "Three.",
      effective_from: "2026-03-01",
      base_version_id: base,
    });
    const stale = h.run("save-policy-version", "admin", {
      policy_id: policyId,
      text: "Mine.",
      effective_from: "2026-03-01",
      base_version_id: base,
    });
    await expect(stale).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "refused") &&
        (e.details.refusal as { code: string }).code === "policy-changed",
    );
    await expect(stale).rejects.toThrow(
      "Version 3 of Delegation was published after the version you edited. Your changes were not published.",
    );
  });
});
