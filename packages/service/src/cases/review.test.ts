import { HistoryEntryPublic } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  isNotPermitted,
  refusedWith,
  type StartedCase,
} from "../testing/harness.ts";

/** Scenarios the adversarial reviews asked for beyond the acceptance paths. */
describe.skipIf(!hasDatabase())("review scenarios", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  const start = (amount: string, vendor = "Vendor") => h.startPurchase({ amount, vendor });
  const bindDocuments = (caseId: string) => h.bindQuoteAndJustification(caseId);

  beforeAll(async () => {
    h = await createHarness();
    const installed = await h.installPurchaseRequest();
    projectId = installed.projectId;
    processId = installed.processId;
  });
  afterAll(async () => {
    await h?.close();
  });

  it("previews start-case without writing anything", async () => {
    const before = await h.run<{ items: unknown[] }>("list-cases", "admin", {
      project_id: projectId,
    });
    const preview = await h.run<{
      dry_run: true;
      confirmation: string;
      after: { requirements: { id: string }[] };
    }>(
      "start-case",
      "requester",
      {
        project_id: projectId,
        process_id: processId,
        intake_values: {
          amount: { amount: "5", currency: "USD" },
          item: "V",
          vendor: "V",
          reason: "R",
        },
      },
      { dryRun: true },
    );
    expect(preview.dry_run).toBe(true);
    expect(preview.confirmation).toBe(
      "Starting a case under Purchase request introduces Quote and justification, Budget review, and Approval. Waiting on you for Quote and justification.",
    );
    expect(preview.after.requirements.map((r) => r.id)).toContain("documents");
    const after = await h.run<{ items: unknown[] }>("list-cases", "admin", {
      project_id: projectId,
    });
    expect(after.items.length).toBe(before.items.length);
    const responses = await h.sql("admin", (tx) => rows(tx, sql`SELECT id FROM form_responses`));
    expect(responses).toHaveLength(0);
  });

  it("dry-runs a Return without its reason, the same as with one, and refuses the reason only when sent", async () => {
    const c = await h.submittedPurchase({ vendor: "Recheck" });
    const read = () =>
      h.run<{ case: { version: number } }>("get-case", "reviewer", {
        project_id: projectId,
        case_id: c.id,
      });
    const before = (await read()).case.version;
    const body = {
      project_id: projectId,
      case_id: c.id,
      requirement_id: "budget",
      outcome: "Return",
    };
    type Preview = { dry_run: true; confirmation: string; difference: unknown };
    const without = await h.run<Preview>("decide", "reviewer", body, { dryRun: true });
    const withReason = await h.run<Preview>(
      "decide",
      "reviewer",
      { ...body, rationale: "The quote is for the wrong desks." },
      { dryRun: true },
    );
    // The reason's words change nothing a dry run reports, so the confirmation is asked for once.
    expect(without.dry_run).toBe(true);
    expect(without.confirmation).toBe(withReason.confirmation);
    expect(without.difference).toEqual(withReason.difference);
    // Sent without a reason, the decision is refused at the reason, and nothing is written.
    await expect(h.run("decide", "reviewer", body)).rejects.toSatisfy(
      refusedWith("rationale-required"),
    );
    expect((await read()).case.version).toBe(before);
  });

  it("writes every Phase 1 event the command path owns, with the public history entry", async () => {
    const c = await start("100");
    await bindDocuments(c.case.id);
    await h.run("update-record", "requester", {
      record_id: c.case.record_id,
      values: { vendor: "Changed" },
    });
    await h.run("create-comment", "reviewer", { case_id: c.case.id, body: "Looks fine." });
    const events = await h.sql("admin", (tx) =>
      rows<{
        type: string;
        subject_id: string;
        case_id: string | null;
        payload: Record<string, unknown>;
      }>(
        tx,
        sql`SELECT type, subject_id, case_id, payload FROM events WHERE case_id = ${c.case.id} OR subject_id = ${c.case.record_id} ORDER BY id`,
      ),
    );
    const types = events.map((e) => e.type);
    expect(types[0]).toBe("case.command_applied");
    expect(types).toContain("evidence.added");
    expect(types).toContain("assignment.created");
    expect(types).toContain("record.updated");
    expect(types).toContain("comment.created");
    const applied = events.find((e) => e.type === "case.command_applied");
    expect(HistoryEntryPublic.parse(applied?.payload).command).toBe("start_case");
    const created = events.find((e) => e.type === "assignment.created");
    const assignment = await h.sql("admin", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM assignments WHERE id = ${created?.subject_id}`),
    );
    expect(assignment).toHaveLength(1);
  });

  it("answers concurrent duplicates with one history row and never a raw error", async () => {
    const c = await start("100");
    await bindDocuments(c.case.id);
    const key = `dup-${Date.now()}`;
    const input = {
      project_id: projectId,
      case_id: c.case.id,
      requirement_id: "documents",
      outcome: "Submit",
    };
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        h.runFull("decide", "requester", input, { idempotencyKey: key }).then(
          (r) => ({ ok: true as const, r }),
          (e: unknown) => ({ ok: false as const, e }),
        ),
      ),
    );
    for (const r of results) {
      if (!r.ok)
        expect(
          isServiceError(r.e, "in_flight") || (isServiceError(r.e) && r.e.replayed === true),
          String(r.e),
        ).toBe(true);
    }
    const successes = results.filter((r) => r.ok);
    expect(successes.length).toBeGreaterThanOrEqual(1);
    expect(new Set(successes.map((r) => (r.r.body as StartedCase).history_id)).size).toBe(1);
    const decisions = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id FROM decisions WHERE case_id = ${c.case.id}`),
    );
    expect(decisions).toHaveLength(1);
  });

  it("refuses evidence that is not ready or belongs to another project, and a non-person deciding a review", async () => {
    const c = await start("100");
    const quote = await h.run<{ id: string }>("create-document", "requester", {
      project_id: projectId,
      document_type_slug: "quote",
      name: "Pending",
    });
    const started = await h.run<{ file_id: string }>("create-document-version", "requester", {
      document_id: quote.id,
      content_type: "text/plain",
      size_bytes: 4,
    });
    await h.ports.storage.put(
      `${h.organization.organizationId}/${started.file_id}`,
      new TextEncoder().encode("abcd"),
      "text/plain",
    );
    // Its text could not be read in the request, so the Version waits for the processing job.
    h.ports.documentProcessing.failing = true;
    const pending = await h
      .run<{ id: string; status: string }>("confirm-document-version", "requester", {
        document_id: quote.id,
        file_id: started.file_id,
        original_name: "q.txt",
      })
      .finally(() => {
        h.ports.documentProcessing.failing = false;
      });
    expect(pending.status).toBe("processed");
    await expect(
      h.run("add-evidence", "requester", {
        project_id: projectId,
        case_id: c.case.id,
        kind: "document",
        document_version_id: pending.id,
        requirement_id: "documents",
      }),
    ).rejects.toSatisfy(refusedWith("version-not-ready"));
    const other = await createHarness();
    try {
      await other.enable("purchase-request");
      const theirs = await other.seedDocument({
        name: "Theirs",
        typeSlug: "quote",
        projectId: other.organization.projectId,
      });
      await expect(
        h.run("add-evidence", "requester", {
          project_id: projectId,
          case_id: c.case.id,
          kind: "document",
          document_version_id: theirs.versionIds[0],
          requirement_id: "documents",
        }),
      ).rejects.toSatisfy(isNotFound);
    } finally {
      await other.close();
    }
    await bindDocuments(c.case.id);
    await h.run("decide", "requester", {
      project_id: projectId,
      case_id: c.case.id,
      requirement_id: "documents",
      outcome: "Submit",
    });
    const system = h.caller("admin", {
      actor: { id: h.organization.systemActorId, kind: "system", displayName: "System" },
      session: {
        organizationId: h.organization.organizationId,
        actorId: h.organization.systemActorId,
      },
    });
    await expect(
      h.run("decide", system, {
        project_id: projectId,
        case_id: c.case.id,
        requirement_id: "budget",
        outcome: "Approve",
      }),
    ).rejects.toSatisfy(refusedWith("not-a-person"));
    await expect(
      h.run("waive-requirement", system, {
        project_id: projectId,
        case_id: c.case.id,
        requirement_id: "budget",
        reason: "x",
      }),
    ).rejects.toSatisfy(isNotPermitted);
  });

  it("records nothing for a set-fact that repeats the current value", async () => {
    await h.run("create-attribute", "admin", {
      process_id: processId,
      name: "Note",
      slug: "note",
      type: "text",
    });
    const c = await start("100");
    const first = await h.run<StartedCase>("set-fact", "requester", {
      project_id: projectId,
      case_id: c.case.id,
      attribute: "note",
      value: "same",
    });
    expect(first.history_id).toBeTruthy();
    const again = await h.run<StartedCase>("set-fact", "requester", {
      project_id: projectId,
      case_id: c.case.id,
      attribute: "note",
      value: "same",
    });
    expect(again.history_id).toBeNull();
    expect(again.case.version).toBe(first.case.version);
    // An ended Case refuses the same value as it refuses any other.
    await h.run("close-case", "admin", {
      project_id: projectId,
      case_id: c.case.id,
      reason: "Done.",
    });
    await expect(
      h.run("set-fact", "requester", {
        project_id: projectId,
        case_id: c.case.id,
        attribute: "note",
        value: "same",
      }),
    ).rejects.toSatisfy(refusedWith("case-ended"));
  });

  it("refuses no value for a required or archived case attribute, however it is said", async () => {
    const c = await start("100");
    const required = await h.run<{ id: string }>("create-attribute", "admin", {
      process_id: processId,
      name: "Cost centre",
      slug: "cost_centre",
      type: "text",
      is_required: true,
    });
    const archived = await h.run<{ id: string }>("create-attribute", "admin", {
      process_id: processId,
      name: "Old note",
      slug: "old_note",
      type: "text",
    });
    await h.run("archive-attribute", "admin", { attribute_id: archived.id });
    const invalidFact = (attribute: string, value: unknown, message: string) =>
      expect(
        h.run("set-fact", "requester", {
          project_id: projectId,
          case_id: c.case.id,
          attribute,
          value,
        }),
      ).rejects.toSatisfy((e) => isServiceError(e, "invalid") && e.message === message);
    await invalidFact("cost_centre", null, "Cost centre is required.");
    await invalidFact("cost_centre", "", "Cost centre is required.");
    await invalidFact("old_note", null, "Old note is archived.");
    const history = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id FROM case_history WHERE case_id = ${c.case.id}`),
    );
    expect(history).toHaveLength(1);
    await h.run("archive-attribute", "admin", { attribute_id: required.id });
  });

  it("serializes concurrent record updates so one value is current", async () => {
    const c = await start("100");
    await Promise.all(
      ["A", "B", "C", "D"].map((v) =>
        h.run("update-record", "requester", { record_id: c.case.record_id, values: { vendor: v } }),
      ),
    );
    const open = await h.sql("admin", (tx) =>
      rows<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id WHERE v.record_id = ${c.case.record_id} AND a.slug = 'vendor' AND v.active_until IS NULL`,
      ),
    );
    expect(open[0]?.n).toBe(1);
    const history = await h.run<{ items: { attribute: string }[] }>(
      "get-record-history",
      "requester",
      { record_id: c.case.record_id },
    );
    expect(history.items.filter((v) => v.attribute === "vendor")).toHaveLength(5);
  });

  it("answers a conflict, not a crash, when versions or unique values collide", async () => {
    const current = await h.run<{ current_version: { definition: Record<string, unknown> } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: processId },
    );
    const results = await Promise.all(
      [1, 2, 3].map((n) =>
        h
          .run("save-process-version", "admin", {
            project_id: projectId,
            process_id: processId,
            definition: { ...current.current_version.definition, description: `v${n}` },
          })
          .then(
            () => "ok",
            (e: unknown) => (isServiceError(e, "conflict") ? "conflict" : "crash"),
          ),
      ),
    );
    expect(results).not.toContain("crash");
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: projectId,
      name: "Site",
      plural_name: "Sites",
      slug: "site",
    });
    await h.run("create-attribute", "admin", {
      object_id: object.id,
      name: "Code",
      slug: "code",
      type: "text",
      is_unique: true,
    });
    await h.run("create-record", "requester", { object_id: object.id, values: { code: "S-1" } });
    await expect(
      h.run("create-record", "requester", { object_id: object.id, values: { code: "S-1" } }),
    ).rejects.toSatisfy((e) => isServiceError(e, "conflict"));
  });

  it("reads a boolean filter spelled as text, so overdue=false excludes nothing overdue", async () => {
    await start("10", "Bool");
    const all = await h.run<{ items: { id: string }[] }>("list-cases", "admin", {
      project_id: projectId,
    });
    const notOverdue = await h.run<{ items: { id: string }[] }>("list-cases", "admin", {
      project_id: projectId,
      overdue: "false",
    });
    const overdue = await h.run<{ items: { id: string }[] }>("list-cases", "admin", {
      project_id: projectId,
      overdue: "true",
    });
    expect(notOverdue.items.map((c) => c.id)).toEqual(all.items.map((c) => c.id));
    expect(overdue.items).toHaveLength(0);
    await expect(
      h.run("list-cases", "admin", { project_id: projectId, overdue: "maybe" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("pages a stage filter across rows that do not match", async () => {
    const started = [];
    for (let i = 0; i < 3; i++) started.push(await start("10", `S${i}`));
    const done = started[1] as StartedCase;
    await h.run("close-case", "admin", {
      project_id: projectId,
      case_id: done.case.id,
      reason: "Not needed.",
    });
    const pages = await h.runAll<{ items: { id: string }[]; next_cursor: string | null }>(
      "list-cases",
      "admin",
      { project_id: projectId, stage_id: "review", limit: 2 },
    );
    expect(pages[0]?.items).toHaveLength(2);
    const all = pages.flatMap((p) => p.items.map((i) => i.id));
    expect(all).not.toContain(done.case.id);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(
      expect.arrayContaining([
        (started[0] as StartedCase).case.id,
        (started[2] as StartedCase).case.id,
      ]),
    );
    const none = await h.run<{ items: unknown[]; next_cursor: string | null }>(
      "list-cases",
      "admin",
      { project_id: projectId, stage_id: "nope", limit: 2 },
    );
    expect(none.items).toEqual([]);
    expect(none.next_cursor).toBeNull();
  });

  it("reads record history deterministically as of a time, and refuses a malformed as_of", async () => {
    const c = await start("100");
    h.clock.advance(60_000);
    await h.run("update-record", "requester", {
      record_id: c.case.record_id,
      values: { vendor: "Later" },
    });
    const at = new Date(h.clock.now().getTime() - 30_000).toISOString();
    const a = await h.run("get-record-history", "requester", {
      record_id: c.case.record_id,
      as_of: at,
    });
    const b = await h.run("get-record-history", "requester", {
      record_id: c.case.record_id,
      as_of: at,
    });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    await expect(
      h.run("get-record-history", "requester", { record_id: c.case.record_id, as_of: 0 }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await expect(
      h.run("get-case", "requester", {
        project_id: projectId,
        case_id: c.case.id,
        as_of: "yesterday",
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("answers not found for a project the caller holds nothing in, and lists objects without a project", async () => {
    const other = await createHarness();
    try {
      await expect(
        h.run("list-cases", "requester", { project_id: other.organization.projectId }),
      ).rejects.toSatisfy(isNotFound);
      await expect(
        h.run("list-cases", "admin", { project_id: other.organization.projectId }),
      ).rejects.toSatisfy(isNotFound);
    } finally {
      await other.close();
    }
    const objects = await h.run<{ items: { slug: string }[] }>("list-objects", "requester", {});
    expect(objects.items.map((o) => o.slug)).toContain("purchase-request");
  });

  it("refuses a Viewer a record write and still lets it read objects", async () => {
    const viewer = await h.addMember("viewer", "Val Viewer", "Viewer");
    await expect(
      h.run("create-record", viewer, {
        object_id: h.organization.partyObjectId,
        values: {},
      }),
    ).rejects.toSatisfy(isNotPermitted);
    expect((await h.runFull("list-objects", viewer, {})).status).toBe(200);
  });

  it("fires a rescheduled deadline once and the stale one never", async () => {
    const c = await start("100");
    await bindDocuments(c.case.id);
    await h.run("decide", "requester", {
      project_id: projectId,
      case_id: c.case.id,
      requirement_id: "documents",
      outcome: "Submit",
    });
    await h.run("decide", "reviewer", {
      project_id: projectId,
      case_id: c.case.id,
      requirement_id: "budget",
      outcome: "Approve",
    });
    h.clock.advance(3_600_000);
    await h.run("reopen-requirement", "admin", {
      project_id: projectId,
      case_id: c.case.id,
      requirement_id: "budget",
      reason: "Numbers changed.",
    });
    const jobs = await h.sql("admin", (tx) =>
      rows<{ due_at: string }>(
        tx,
        // Budget review's, not those of the requirements due in business days.
        sql`SELECT payload->>'due_at' AS due_at FROM jobs WHERE kind = 'deadline' AND payload->>'case_id' = ${c.case.id}
              AND payload->>'case_requirement_id' IN (SELECT id::text FROM case_requirements WHERE requirement_id = 'budget')
            ORDER BY created_at`,
      ),
    );
    expect(jobs).toHaveLength(2);
    h.clock.advance(80 * 3_600_000);
    await h.drain();
    const overdue = await h.sql("admin", (tx) =>
      rows<{ payload: { due_at: string } }>(
        tx,
        sql`SELECT payload FROM events WHERE type = 'assignment.overdue' AND case_id = ${c.case.id}`,
      ),
    );
    expect(overdue).toHaveLength(1);
    expect(overdue[0]?.payload.due_at).toBe(jobs[1]?.due_at);
  });

  it("leaves jobs of unknown kinds for another worker", async () => {
    const id = await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, created_by_actor_id) VALUES (gen_random_uuid(), ${h.organization.organizationId}, 'future-kind', '{}', ${h.clock.now()}, ${h.people.admin.id}) RETURNING id`,
      ),
    );
    await h.drain();
    const row = await h.sql("admin", (tx) =>
      rows<{ locked_by: string | null; completed_at: Date | null }>(
        tx,
        sql`SELECT locked_by, completed_at FROM jobs WHERE id = ${(id.rows[0] as { id: string }).id}`,
      ),
    );
    expect(row[0]).toEqual({ locked_by: null, completed_at: null });
    const worker = h.service.worker({
      id: "w2",
      kinds: { "future-kind": { maxAttempts: 1, leaseSeconds: 10, handler: async () => {} } },
    });
    await h.drain(worker);
    const done = await h.sql("admin", (tx) =>
      rows<{ completed_at: Date | null }>(
        tx,
        sql`SELECT completed_at FROM jobs WHERE id = ${(id.rows[0] as { id: string }).id}`,
      ),
    );
    expect(done[0]?.completed_at).toBeTruthy();
  });
});
