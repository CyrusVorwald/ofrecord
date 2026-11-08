import { UNDO_HOLD_MS } from "@ofrecord/schemas/undo";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { eventsAfter } from "../events.ts";
import { rows } from "../session/index.ts";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * A Draft's life after the wave 5 quality review (ADR 0013, sections 4 to 6): its owner's pages
 * hear of it at once (parity P-A1), two identical calls make one (N10), who wrote what is the
 * server's to say (A8), a resolved Draft never changes and one whose act can no longer be taken is
 * superseded (A9, X-S7), only an auditor reads another's (A7), and an access write names its target
 * (A10).
 */

interface Drafted {
  draft: { id: string; status: string; why: string[]; confirmation: string };
}
interface Detail {
  status: string;
  provenance: { field: string; spans: { start: number; end: number; by: string }[] }[];
  input: Record<string, unknown>;
  base_version: number | null;
}
const mcp = { channel: "mcp:claude-code" as const };
const web = { channel: "web" as const };

describe.skipIf(!hasDatabase())("a Draft's life", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  const session = (person: "approver" | "reviewer") => ({
    organizationId: h.organization.organizationId,
    actorId: h.people[person].id,
  });
  const decideDraft = async (caseId: string, outcome: string) =>
    (
      await h.runFull<Drafted>(
        "decide",
        "approver",
        {
          project_id: h.organization.projectId,
          case_id: caseId,
          requirement_id: "approval",
          outcome,
        },
        mcp,
      )
    ).body.draft;

  it("tells its owner's pages, and no one else's, when a client makes one (P-A1)", async () => {
    const c = await h.purchaseToApproval();
    const before = (await eventsAfter(h.db, session("approver"), null, 10_000)).length;
    const draft = await decideDraft(c.case.id, "Approve");
    const mine = await eventsAfter(h.db, session("approver"), null, 10_000);
    const seen = mine.slice(before).map((e) => e.message);
    expect(seen).toContainEqual(
      expect.objectContaining({ type: "draft.changed", subject_id: draft.id }),
    );
    const theirs = await eventsAfter(h.db, session("reviewer"), null, 10_000);
    expect(theirs.some((e) => e.message.subject_id === draft.id)).toBe(false);
  });

  it("makes one Draft of the same call made three times at once (N10, DT-3)", async () => {
    const c = await h.purchaseToApproval();
    const call = () =>
      h.runFull<Drafted>(
        "create-comment",
        "approver",
        { case_id: c.case.id, body: "Retried by the client's network layer." },
        mcp,
      );
    const answers = await Promise.all([call(), call(), call()]);
    expect(new Set(answers.map((a) => a.body.draft.id)).size).toBe(1);
    const stored = await h.sql("approver", (tx) =>
      rows<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM drafts WHERE case_id = ${c.case.id} AND operation = 'create-comment'`,
      ),
    );
    expect(stored[0]?.n).toBe(1);
  });

  it("answers a retry with its key before deciding or rehearsing it again (N1)", async () => {
    const c = await h.purchaseToApproval();
    const call = () =>
      h.runFull<Drafted>(
        "create-comment",
        "approver",
        { case_id: c.case.id, body: "Kept under a key." },
        { ...mcp, idempotencyKey: `held-${c.case.id}` },
      );
    const first = await call();
    const again = await call();
    expect(first.status).toBe(202);
    expect(again).toMatchObject({ status: 202, replayed: true });
    expect(again.body.draft.id).toBe(first.body.draft.id);
  });

  it("lists a person's Drafts a page at a time, newest first (DT-11)", async () => {
    const c = await h.purchaseToApproval();
    const ids: string[] = [];
    for (const body of ["One.", "Two.", "Three."])
      ids.push(
        (await h.runFull<Drafted>("create-comment", "approver", { case_id: c.case.id, body }, mcp))
          .body.draft.id,
      );
    type Listed = { items: { id: string }[]; next_cursor: string | null };
    const first = await h.run<Listed>("list-drafts", "approver", { case_id: c.case.id, limit: 2 });
    expect(first.items.map((d) => d.id)).toEqual([ids[2], ids[1]]);
    const second = await h.run<Listed>("list-drafts", "approver", {
      case_id: c.case.id,
      limit: 2,
      cursor: first.next_cursor,
    });
    expect(second).toEqual({ items: [expect.objectContaining({ id: ids[0] })], next_cursor: null });
  });

  it("works out who wrote what from the edit, whatever the page says (A8)", async () => {
    const c = await h.purchaseToApproval();
    const made = await h.runFull<Drafted>(
      "create-comment",
      "approver",
      { case_id: c.case.id, body: "Looks right." },
      mcp,
    );
    const edit = {
      draft_id: made.body.draft.id,
      input: { case_id: c.case.id, body: "Looks right to me." },
    };
    // Who wrote which part is the server's to work out, so a client's claim is refused, not taken.
    const claimed = [{ field: "body", spans: [{ start: 0, end: 18, by: "person" }] }];
    await expect(
      h.run("update-draft", "approver", { ...edit, provenance: claimed }, web),
    ).rejects.toMatchObject({ code: "invalid" });
    const edited = await h.run<Detail>("update-draft", "approver", edit, web);
    expect(edited.provenance).toEqual([
      {
        field: "body",
        spans: [
          { start: 0, end: 11, by: "model" },
          { start: 11, end: 17, by: "person" },
          { start: 17, end: 18, by: "model" },
        ],
      },
    ]);
  });

  it("answers a client's retry with the Draft its person's own decision superseded, and its fate", async () => {
    const c = await h.purchaseToApproval();
    const draft = await decideDraft(c.case.id, "Approve");
    await h.decide("approver", c.case.id, "approval", "Approve");
    // Set aside by the person's own act, the same call within a day is that Draft, not a new one.
    const again = await decideDraft(c.case.id, "Approve");
    expect(again.id).toBe(draft.id);
    expect(again.status).toBe("superseded");
  });

  it("is superseded by its person's own decision, never changes again, and cannot be sent (A9)", async () => {
    const c = await h.purchaseToApproval();
    const draft = await decideDraft(c.case.id, "Approve");
    await h.decide("approver", c.case.id, "approval", "Approve");
    const read = await h.run<Detail>("get-draft", "approver", { draft_id: draft.id }, web);
    expect(read.status).toBe("superseded");
    const sent = await failure(
      h.run(
        "send-draft",
        "approver",
        { draft_id: draft.id, input: read.input, base_version: read.base_version },
        web,
      ),
    );
    expect(sent.message).toBe("This draft can no longer be sent. Discard it.");
    // The database holds a resolved Draft where it is.
    await expect(
      h.sql("approver", (tx) =>
        tx.execute(
          sql`UPDATE drafts SET status = 'open', resolved_at = NULL WHERE id = ${draft.id}`,
        ),
      ),
    ).rejects.toThrow();
  });

  // Wave 7, eow-c C8: a discard is held for its Undo window on the server, so Undo, and ⌘Z or
  // Restore once the toast closed, put the Draft back; only after it is its outcome counted.
  it("restores a discarded Draft while its discard is held, and counts the discard only once it stands", async () => {
    const outcomes = (id: string) =>
      h.sql("approver", (tx) =>
        rows<{ outcome: string }>(
          tx,
          sql`SELECT outcome FROM draft_outcomes WHERE draft_id = ${id}`,
        ),
      );
    const c = await h.purchaseToApproval();
    const draft = await decideDraft(c.case.id, "Approve");
    await h.run("discard-draft", "approver", { draft_id: draft.id, reason: "Wrong vendor." }, web);
    h.clock.advance(UNDO_HOLD_MS - 5_000);
    const restored = await h.run<{ status: string }>(
      "restore-draft",
      "approver",
      { draft_id: draft.id },
      web,
    );
    expect(restored.status).toBe("open");
    const read = await h.run<Detail & { discard_reason: string | null }>(
      "get-draft",
      "approver",
      { draft_id: draft.id },
      web,
    );
    expect(read).toMatchObject({ status: "open", discard_reason: null });
    // Its hold's job finds it open and counts nothing.
    h.clock.advance(UNDO_HOLD_MS);
    await h.drain();
    expect(await outcomes(draft.id)).toEqual([]);
    expect((await h.auditDetails("draft.restored", draft.id)).length).toBe(1);
    // Discarded again and left past its window: counted, and kept discarded.
    await h.run("discard-draft", "approver", { draft_id: draft.id }, web);
    h.clock.advance(UNDO_HOLD_MS);
    await h.drain();
    expect(await outcomes(draft.id)).toEqual([{ outcome: "discarded" }]);
    const late = await failure(h.run("restore-draft", "approver", { draft_id: draft.id }, web));
    expect(late).toMatchObject({ details: { refusal: { code: "draft-not-restorable" } } });
    await expect(
      h.sql("approver", (tx) =>
        tx.execute(
          sql`UPDATE drafts SET status = 'open', resolved_at = NULL, resolved_by_actor_id = NULL, discard_reason = NULL WHERE id = ${draft.id}`,
        ),
      ),
    ).rejects.toThrow();
  });

  // eow-c review 1: a discard undone and made again waits its own window; the first discard's
  // job counts nothing, so the second Undo is not cut short.
  it("counts a discard made again after an Undo only once its own window has passed", async () => {
    const outcomes = (id: string) =>
      h.sql("approver", (tx) =>
        rows<{ outcome: string }>(
          tx,
          sql`SELECT outcome FROM draft_outcomes WHERE draft_id = ${id}`,
        ),
      );
    const c = await h.purchaseToApproval();
    const draft = await decideDraft(c.case.id, "Approve");
    await h.run("discard-draft", "approver", { draft_id: draft.id }, web);
    h.clock.advance(5_000);
    await h.run("restore-draft", "approver", { draft_id: draft.id }, web);
    h.clock.advance(5_000);
    await h.run("discard-draft", "approver", { draft_id: draft.id }, web);
    // Past the first discard's window, inside the second's.
    h.clock.advance(UNDO_HOLD_MS - 5_000);
    await h.drain();
    expect(await outcomes(draft.id)).toEqual([]);
    const restored = await h.run<{ status: string }>(
      "restore-draft",
      "approver",
      { draft_id: draft.id },
      web,
    );
    expect(restored.status).toBe("open");
  });

  it("answers a Draft its own decision superseded, unchanged, when it is discarded", async () => {
    const c = await h.purchaseToApproval();
    const draft = await decideDraft(c.case.id, "Approve");
    await h.decide("approver", c.case.id, "approval", "Approve");
    const discarded = await h.run<{ status: string }>(
      "discard-draft",
      "approver",
      { draft_id: draft.id },
      web,
    );
    expect(discarded.status).toBe("superseded");
    const outcomes = await h.sql("approver", (tx) =>
      rows(tx, sql`SELECT 1 FROM draft_outcomes WHERE draft_id = ${draft.id}`),
    );
    expect(outcomes).toEqual([]);
  });

  it("stays open while its person previews the decision it prefills", async () => {
    const c = await h.purchaseToApproval();
    const draft = await decideDraft(c.case.id, "Approve");
    await h.run(
      "decide",
      "approver",
      {
        project_id: h.organization.projectId,
        case_id: c.case.id,
        requirement_id: "approval",
        outcome: "Approve",
      },
      { ...web, dryRun: true },
    );
    const read = await h.run<Detail>("get-draft", "approver", { draft_id: draft.id }, web);
    expect(read.status).toBe("open");
  });

  it("can no longer be sent once its case ended, and says so, offering only to discard it (X-S7)", async () => {
    const c = await h.purchaseToApproval();
    const draft = await decideDraft(c.case.id, "Approve");
    await h.run("close-case", "admin", {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      reason: "Not needed.",
    });
    const read = await h.run<Detail>("get-draft", "approver", { draft_id: draft.id }, web);
    expect(read.status).toBe("superseded");
    const listed = await h.run<{ items: { id: string; status: string }[] }>(
      "list-drafts",
      "approver",
      {},
      web,
    );
    expect(listed.items.find((d) => d.id === draft.id)?.status).toBe("superseded");
    const refused = await h
      .run(
        "send-draft",
        "approver",
        { draft_id: draft.id, input: read.input, base_version: read.base_version },
        web,
      )
      .catch((e: unknown) => e);
    expect(isServiceError(refused, "conflict")).toBe(true);
    expect((refused as Error).message).toBe(
      "This case ended, so this draft can no longer be sent. Discard it.",
    );
    await h.run("discard-draft", "approver", { draft_id: draft.id }, web);
  });

  it("shows another's Draft only to an auditor, even with its id named (A7)", async () => {
    const c = await h.purchaseToApproval();
    const draft = await decideDraft(c.case.id, "Approve");
    const peek = await h.sql("reviewer", async (tx) => {
      await tx.execute(sql`SELECT set_config('app.draft_audit_id', ${draft.id}, true)`);
      return rows<{ id: string }>(tx, sql`SELECT id FROM drafts WHERE id = ${draft.id}`);
    });
    expect(peek).toEqual([]);
  });

  it("names what an access write acts on (A10)", async () => {
    const grants = await h.run<{ items: { id: string; role_id: string }[] }>(
      "list-role-grants",
      "admin",
      { member_id: h.people.reviewer.memberId, limit: 100 },
    );
    const grant = grants.items[0];
    if (!grant) throw new Error("The reviewer holds no role.");
    const held = await h.runFull<Drafted>("revoke-role", "admin", { role_grant_id: grant.id }, mcp);
    expect(held.status).toBe(202);
    expect(held.body.draft.confirmation).toMatch(
      new RegExp(`^Revoke the role .+ of ${h.people.reviewer.displayName}\\.$`),
    );
  });
});
