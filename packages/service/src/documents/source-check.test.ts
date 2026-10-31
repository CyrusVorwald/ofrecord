import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { createHarness, type Harness, hasDatabase, refusedWith } from "../testing/harness.ts";
import {
  nextSourceCheckAt,
  SOURCE_CHECK_BATCH,
  SOURCE_CHECK_INTERVAL_MS,
  SOURCE_CHECK_JOB,
} from "./source-check.ts";

/** The source checks not yet run, the earliest first. */
const pendingChecks = (h: Harness) =>
  h.sql("admin", (tx) =>
    rows<{ run_at: Date; key: string }>(
      tx,
      sql`SELECT run_at, key FROM jobs WHERE kind = ${SOURCE_CHECK_JOB} AND completed_at IS NULL ORDER BY run_at`,
    ),
  );
/** Moves to the next slot and runs what is due. */
const nextSlot = async (h: Harness) => {
  h.clock.set(nextSourceCheckAt(h.clock.now()));
  await h.drain();
};

/**
 * Polling a source for changes (docs/documents.md, Sources): an imported Version bound to an open
 * Case is checked every six hours, a change is recorded once, and each bound Evidence item is told.
 */
describe.skipIf(!hasDatabase())("source change polling", () => {
  let h: Harness;
  let caseId: string;
  let documentId: string;
  let versionId: string;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  const utf8 = (text: string) => new TextEncoder().encode(text);
  const changedAt = async () =>
    (
      await h.sql("admin", (tx) =>
        rows<{ source_changed_at: Date | null }>(
          tx,
          sql`SELECT source_changed_at FROM document_versions WHERE id = ${versionId}`,
        ),
      )
    )[0]?.source_changed_at;
  const staleEvents = () =>
    h.sql("admin", (tx) =>
      rows<{ case_id: string; payload: Record<string, string> }>(
        tx,
        sql`SELECT case_id, payload FROM events WHERE type = 'document_version.stale' AND subject_id = ${versionId}`,
      ),
    );
  const staleSentences = async (asOf?: Date) => {
    const read = await h.run<{
      evaluation: { requirements: { id: string; evidence: { stale: string[] } }[] };
    }>("get-case", "reviewer", {
      project_id: h.organization.projectId,
      case_id: caseId,
      ...(asOf ? { as_of: asOf.toISOString() } : {}),
    });
    return read.evaluation.requirements.find((r) => r.id === "documents")?.evidence.stale;
  };

  it("schedules a check at the next six-hour slot when an item is imported, once per slot", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Source vendor" });
    caseId = started.case.id;
    h.ports.source.files.signed = {
      name: "signed-quote.txt",
      bytes: utf8("Signed quote, 900."),
      contentType: "text/plain",
    };
    const document = await h.run<{ id: string }>("create-document", "requester", {
      project_id: h.organization.projectId,
      document_type_slug: "quote",
      name: "Signed quote",
    });
    documentId = document.id;
    const listed = await h.run<{ items: { id: string; version?: string }[] }>(
      "list-source-items",
      "requester",
      { provider: "memory" },
    );
    const version = listed.items.find((i) => i.id === "signed")?.version;
    const imported = await h.run<{ id: string }>("import-source-item", "requester", {
      document_id: documentId,
      provider: "memory",
      item_id: "signed",
      version,
    });
    versionId = imported.id;
    // A second import in the same slot adds no second check.
    await h.run("import-source-item", "requester", {
      document_id: documentId,
      provider: "memory",
      item_id: "signed",
      version,
    });
    await h.drain();
    const checks = await pendingChecks(h);
    expect(checks.map((c) => c.run_at)).toEqual([nextSourceCheckAt(h.clock.now())]);
    expect(checks[0]?.run_at.getTime() ?? 0).toBeLessThanOrEqual(
      h.clock.now().getTime() + SOURCE_CHECK_INTERVAL_MS,
    );
    // The first import was superseded as current by the second; bind the current one.
    const current = await h.run<{ document: { current_version_id: string } }>(
      "get-document",
      "requester",
      { document_id: documentId },
    );
    versionId = current.document.current_version_id;
    await h.run("add-evidence", "requester", {
      project_id: h.organization.projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: versionId,
      requirement_id: "documents",
    });
  });

  it("changes nothing while the item is unchanged and checks again six hours later", async () => {
    await nextSlot(h);
    expect(await changedAt()).toBeNull();
    expect(await staleEvents()).toEqual([]);
    expect((await pendingChecks(h)).map((c) => c.run_at)).toEqual([
      nextSourceCheckAt(h.clock.now()),
    ]);
  });

  it("records a change at the source once, marks the Evidence stale, and stops when nothing is left to check", async () => {
    const before = h.clock.now();
    h.ports.source.files.signed = {
      name: "signed-quote.txt",
      bytes: utf8("Signed quote, 950 after all."),
      contentType: "text/plain",
    };
    await nextSlot(h);
    const at = h.clock.now();
    expect(await changedAt()).toEqual(at);
    const evidence = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM evidence WHERE case_id = ${caseId} AND document_version_id = ${versionId}`,
      ),
    );
    expect(await staleEvents()).toEqual([
      {
        case_id: caseId,
        payload: {
          evidence_id: evidence[0]?.id,
          case_id: caseId,
          document_id: documentId,
          document_version_id: versionId,
          current_version_id: versionId,
          reason: "source_changed",
        },
      },
    ]);
    expect(await staleSentences()).toEqual([
      "Signed quote changed at its source after it was added to Quote.",
    ]);
    // A read as of before the check saw the change shows nothing stale.
    expect(await staleSentences(before)).toEqual([]);
    // Nothing else of this Organization is left to check, so the chain stops.
    expect(await pendingChecks(h)).toEqual([]);
    await nextSlot(h);
    expect(await changedAt()).toEqual(at);
    expect(await staleEvents()).toHaveLength(1);
  });

  it("marks a Version bound after its source changed stale from the start", async () => {
    const other = await h.startPurchase({ amount: "900", vendor: "Late vendor" });
    await h.run("add-evidence", "requester", {
      project_id: h.organization.projectId,
      case_id: other.case.id,
      kind: "document",
      document_version_id: versionId,
      requirement_id: "documents",
    });
    const read = await h.run<{
      evaluation: { requirements: { id: string; evidence: { stale: string[] } }[] };
    }>("get-case", "reviewer", { project_id: h.organization.projectId, case_id: other.case.id });
    expect(read.evaluation.requirements.find((r) => r.id === "documents")?.evidence.stale).toEqual([
      "Signed quote changed at its source after it was added to Quote.",
    ]);
  });

  it("schedules the next slot when a run fails for good, so the polling goes on", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Broken source vendor" });
    h.ports.source.files.memo = {
      name: "memo.txt",
      bytes: utf8("A memo from the source."),
      contentType: "text/plain",
    };
    const document = await h.run<{ id: string }>("create-document", "requester", {
      project_id: h.organization.projectId,
      document_type_slug: "quote",
      name: "Memo quote",
    });
    const listed = await h.run<{ items: { id: string; version?: string }[] }>(
      "list-source-items",
      "requester",
      { provider: "memory" },
    );
    const imported = await h.run<{ id: string }>("import-source-item", "requester", {
      document_id: document.id,
      provider: "memory",
      item_id: "memo",
      version: listed.items.find((i) => i.id === "memo")?.version,
    });
    await h.drain();
    await h.run("add-evidence", "requester", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      kind: "document",
      document_version_id: imported.id,
      requirement_id: "documents",
    });
    const head = h.ports.source.head;
    // Not a port error, so the run fails and is tried again until its attempts run out.
    h.ports.source.head = async () => {
      throw new Error("The source answered nonsense.");
    };
    const failed = () =>
      h.sql("admin", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT a.id FROM audit_events a JOIN jobs j ON j.id = a.subject_id
               WHERE a.kind = 'job_failed' AND j.kind = ${SOURCE_CHECK_JOB}`,
        ),
      );
    try {
      await nextSlot(h);
      for (let i = 0; i < 12 && (await failed()).length === 0; i++) {
        h.clock.advance(15 * 60 * 1000);
        await h.drain();
      }
    } finally {
      h.ports.source.head = head;
    }
    expect(await failed()).toHaveLength(1);
    expect((await pendingChecks(h)).map((c) => c.run_at)).toEqual([
      nextSourceCheckAt(h.clock.now()),
    ]);
    // With no case and no one person, those who manage the organization's definitions are told.
    const told = await h.sql("system", (tx) =>
      rows<{ actor_id: string; project_id: string | null }>(
        tx,
        sql`SELECT n.actor_id, n.project_id FROM notifications n
             JOIN jobs j ON n.key = 'job_failed:' || j.id || ':' || n.actor_id
            WHERE j.kind = ${SOURCE_CHECK_JOB}`,
      ),
    );
    expect(told).toEqual([{ actor_id: h.people.admin.id, project_id: null }]);
  });

  it("asks the sources outside any transaction, so a command in the organization never waits on one", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Slow source vendor" });
    const other = await h.startPurchase({ amount: "900", vendor: "Busy vendor" });
    const imported: Record<string, string> = {};
    // Two types, so neither binding replaces the other.
    for (const [item, type] of [
      ["alpha", "quote"],
      ["beta", "justification"],
    ] as const) {
      h.ports.source.files[item] = {
        name: `${item}.txt`,
        bytes: utf8(`The ${item} quote.`),
        contentType: "text/plain",
      };
      const document = await h.run<{ id: string }>("create-document", "requester", {
        project_id: h.organization.projectId,
        document_type_slug: type,
        name: `Document ${item}`,
      });
      const listed = await h.run<{ items: { id: string; version?: string }[] }>(
        "list-source-items",
        "requester",
        { provider: "memory" },
      );
      const version = await h.run<{ id: string }>("import-source-item", "requester", {
        document_id: document.id,
        provider: "memory",
        item_id: item,
        version: listed.items.find((i) => i.id === item)?.version,
      });
      imported[item] = version.id;
    }
    await h.drain();
    for (const id of Object.values(imported)) {
      await h.run("add-evidence", "requester", {
        project_id: h.organization.projectId,
        case_id: started.case.id,
        kind: "document",
        document_version_id: id,
        requirement_id: "documents",
      });
    }
    // Alpha changed at its source; beta's answer is slow.
    h.ports.source.files.alpha = {
      name: "alpha.txt",
      bytes: utf8("The alpha quote, revised."),
      contentType: "text/plain",
    };
    const head = h.ports.source.head;
    const askingBeta = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    h.ports.source.head = async (input) => {
      if (input.itemId === "beta") {
        askingBeta.resolve();
        await answered.promise;
      }
      return head(input);
    };
    let draining: Promise<unknown> = Promise.resolve();
    let closed = "";
    try {
      h.clock.set(nextSourceCheckAt(h.clock.now()));
      draining = h.drain();
      await askingBeta.promise;
      // Alpha is checked and found changed; a command that emits events must not wait for beta.
      let timer: NodeJS.Timeout | undefined;
      closed = await Promise.race([
        h
          .run<{ case: { final_state: string } }>("close-case", "admin", {
            project_id: h.organization.projectId,
            case_id: other.case.id,
            reason: "Not needed",
          })
          .then((r) => r.case.final_state),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("The command waited for the source.")), 5000);
        }),
      ]).finally(() => clearTimeout(timer));
    } finally {
      answered.resolve();
      await draining;
      h.ports.source.head = head;
    }
    expect(closed).toBe("closed");
    // The change is still recorded once the run finishes, with its events.
    const marked = await h.sql("admin", (tx) =>
      rows<{ id: string; source_changed_at: Date | null }>(
        tx,
        sql`SELECT id, source_changed_at FROM document_versions WHERE id IN (${imported.alpha}, ${imported.beta}) ORDER BY id`,
      ),
    );
    expect(marked.map((v) => [v.id, v.source_changed_at !== null])).toEqual([
      [imported.alpha, true],
      [imported.beta, false],
    ]);
    const events = await h.sql("admin", (tx) =>
      rows<{ subject_id: string }>(
        tx,
        sql`SELECT subject_id FROM events WHERE type = 'document_version.stale' AND case_id = ${started.case.id}`,
      ),
    );
    expect(events.map((e) => e.subject_id)).toEqual([imported.alpha]);
  });

  it("records a change when the item is gone from its source", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Vanished vendor" });
    h.ports.source.files.gone = {
      name: "gone.txt",
      bytes: utf8("A quote about to vanish."),
      contentType: "text/plain",
    };
    const document = await h.run<{ id: string }>("create-document", "requester", {
      project_id: h.organization.projectId,
      document_type_slug: "quote",
      name: "Gone quote",
    });
    const listed = await h.run<{ items: { id: string; version?: string }[] }>(
      "list-source-items",
      "requester",
      { provider: "memory" },
    );
    const imported = await h.run<{ id: string }>("import-source-item", "requester", {
      document_id: document.id,
      provider: "memory",
      item_id: "gone",
      version: listed.items.find((i) => i.id === "gone")?.version,
    });
    await h.drain();
    await h.run("add-evidence", "requester", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      kind: "document",
      document_version_id: imported.id,
      requirement_id: "documents",
    });
    delete h.ports.source.files.gone;
    await nextSlot(h);
    const marked = await h.sql("admin", (tx) =>
      rows<{ source_changed_at: Date | null }>(
        tx,
        sql`SELECT source_changed_at FROM document_versions WHERE id = ${imported.id}`,
      ),
    );
    expect(marked).toEqual([{ source_changed_at: h.clock.now() }]);
    const events = await h.sql("admin", (tx) =>
      rows<{ reason: string }>(
        tx,
        sql`SELECT payload->>'reason' AS reason FROM events WHERE type = 'document_version.stale' AND subject_id = ${imported.id}`,
      ),
    );
    expect(events).toEqual([{ reason: "source_changed" }]);
  });

  it("leaves a Version that stopped being current while its source was asked", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Superseded vendor" });
    const item = { name: "moved.txt", contentType: "text/plain" };
    h.ports.source.files.moved = { ...item, bytes: utf8("A quote, first edition.") };
    const document = await h.run<{ id: string }>("create-document", "requester", {
      project_id: h.organization.projectId,
      document_type_slug: "quote",
      name: "Moved quote",
    });
    const importNow = async () => {
      const listed = await h.run<{ items: { id: string; version?: string }[] }>(
        "list-source-items",
        "requester",
        { provider: "memory" },
      );
      return h.run<{ id: string }>("import-source-item", "requester", {
        document_id: document.id,
        provider: "memory",
        item_id: "moved",
        version: listed.items.find((i) => i.id === "moved")?.version,
      });
    };
    const first = await importNow();
    await h.drain();
    await h.run("add-evidence", "requester", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      kind: "document",
      document_version_id: first.id,
      requirement_id: "documents",
    });
    h.ports.source.files.moved = { ...item, bytes: utf8("A quote, second edition.") };
    // While the check asks about the first Version, the second is imported and made current.
    const head = h.ports.source.head;
    let newer: Promise<unknown> | undefined;
    h.ports.source.head = async (input) => {
      if (input.itemId === "moved") newer ??= importNow().then(() => h.drain());
      await newer;
      return head(input);
    };
    try {
      await nextSlot(h);
    } finally {
      h.ports.source.head = head;
    }
    expect(newer).toBeDefined();
    const marked = await h.sql("admin", (tx) =>
      rows<{ source_changed_at: Date | null }>(
        tx,
        sql`SELECT source_changed_at FROM document_versions WHERE id = ${first.id}`,
      ),
    );
    expect(marked).toEqual([{ source_changed_at: null }]);
    const events = await h.sql("admin", (tx) =>
      rows<{ reason: string }>(
        tx,
        sql`SELECT payload->>'reason' AS reason FROM events WHERE type = 'document_version.stale' AND subject_id = ${first.id}`,
      ),
    );
    expect(events).toEqual([{ reason: "newer_version" }]);
  });
});

describe.skipIf(!hasDatabase())("source change polling with nothing bound", () => {
  let h: Harness;
  let looseVersionId: string;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  it("stops the chain when the only source-backed Document is bound to no open Case", async () => {
    h.ports.source.files.loose = {
      name: "loose.txt",
      bytes: new TextEncoder().encode("A quote nobody attached."),
      contentType: "text/plain",
    };
    const document = await h.run<{ id: string }>("create-document", "requester", {
      project_id: h.organization.projectId,
      document_type_slug: "quote",
      name: "Loose quote",
    });
    const listed = await h.run<{ items: { id: string; version?: string }[] }>(
      "list-source-items",
      "requester",
      { provider: "memory" },
    );
    const imported = await h.run<{ id: string }>("import-source-item", "requester", {
      document_id: document.id,
      provider: "memory",
      item_id: "loose",
      version: listed.items.find((i) => i.id === "loose")?.version,
    });
    looseVersionId = imported.id;
    await h.drain();
    expect(await pendingChecks(h)).toHaveLength(1);
    await nextSlot(h);
    expect(await pendingChecks(h)).toEqual([]);
  });

  it("starts the chain again when a source-backed Version is bound to an open Case", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Late binding vendor" });
    await h.run("add-evidence", "requester", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      kind: "document",
      document_version_id: looseVersionId,
      requirement_id: "documents",
    });
    expect((await pendingChecks(h)).map((c) => c.run_at)).toEqual([
      nextSourceCheckAt(h.clock.now()),
    ]);
    // The next run finds it bound and keeps the chain going.
    await nextSlot(h);
    expect((await pendingChecks(h)).map((c) => c.run_at)).toEqual([
      nextSourceCheckAt(h.clock.now()),
    ]);
  });

  it("continues a run that stops at the batch size from where it stopped", async () => {
    // One more bound Version than a run takes, each the current Version of its own Document and
    // from an item gone from the source, added as rows rather than one import at a time.
    const versions = Array.from({ length: SOURCE_CHECK_BATCH + 1 }, () => uuidv7());
    const documents = versions.map(() => uuidv7());
    await h.sql("admin", async (tx) => {
      const bound = await one<{
        case_id: string;
        case_requirement_id: string;
        history_id: string;
        file_id: string;
      }>(
        tx,
        sql`SELECT e.case_id, e.case_requirement_id, e.history_id, v.file_id
              FROM evidence e JOIN document_versions v ON v.id = e.document_version_id
             WHERE e.document_version_id = ${looseVersionId}`,
      );
      if (!bound) throw new Error("The loose Version is not bound.");
      const org = h.organization.organizationId;
      const project = h.organization.projectId;
      const actor = h.people.admin.id;
      const ids = sql`unnest(${uuidArray(documents)}, ${uuidArray(versions)}) AS t(document_id, version_id)`;
      await tx.execute(
        sql`INSERT INTO documents (id, organization_id, project_id, document_type_slug, name, created_by_actor_id)
            SELECT document_id, ${org}, ${project}, 'quote', 'Batch quote', ${actor} FROM ${ids}`,
      );
      await tx.execute(
        sql`INSERT INTO document_versions (id, organization_id, project_id, document_id, version_number, file_id, status, ready_at, source, source_item_id, source_version, source_account, channel, original_name, created_by_actor_id)
            SELECT version_id, ${org}, ${project}, document_id, 1, ${bound.file_id}, 'ready', ${h.clock.now()}, 'memory', 'batch', 'v1', ${actor}, 'api', 'batch.txt', ${actor} FROM ${ids}`,
      );
      await tx.execute(
        sql`UPDATE documents SET current_version_id = t.version_id FROM ${ids} WHERE documents.id = t.document_id`,
      );
      await tx.execute(
        sql`INSERT INTO evidence (id, organization_id, project_id, case_id, case_requirement_id, kind, document_version_id, document_id, channel, history_id, created_by_actor_id)
            SELECT gen_random_uuid(), ${org}, ${project}, ${bound.case_id}, ${bound.case_requirement_id}, 'document', version_id, document_id, 'api', ${bound.history_id}, ${actor} FROM ${ids}`,
      );
    });
    const changedAt = async (id: string) =>
      (
        await h.sql("admin", (tx) =>
          rows<{ source_changed_at: Date | null }>(
            tx,
            sql`SELECT source_changed_at FROM document_versions WHERE id = ${id}`,
          ),
        )
      )[0]?.source_changed_at;
    const last = versions.at(-1) as string;
    const slot = nextSourceCheckAt(h.clock.now());
    h.clock.set(slot);
    await h.worker.runOnce();
    // The run took the first `SOURCE_CHECK_BATCH` by id and goes on at once after the last of them.
    const stoppedAt = [looseVersionId, ...versions].sort()[SOURCE_CHECK_BATCH - 1];
    expect(await pendingChecks(h)).toEqual([
      {
        run_at: slot,
        key: `${SOURCE_CHECK_JOB}:${nextSourceCheckAt(slot).toISOString()}:${stoppedAt}`,
      },
    ]);
    expect(await changedAt(last)).toBeNull();
    await h.worker.runOnce();
    expect(await changedAt(last)).toEqual(slot);
    // Only the loose Version is left to check, unchanged, so the chain goes on at the next slot.
    expect((await pendingChecks(h)).map((c) => c.run_at)).toEqual([nextSourceCheckAt(slot)]);
  });

  it("refuses a folder or an item the source no longer has", async () => {
    await expect(
      h.run("list-source-items", "requester", { provider: "memory", parent_id: "gone-folder" }),
    ).rejects.toSatisfy(refusedWith("source-missing"));
    const document = await h.run<{ id: string }>("create-document", "requester", {
      project_id: h.organization.projectId,
      document_type_slug: "quote",
      name: "Missing quote",
    });
    await expect(
      h.run("import-source-item", "requester", {
        document_id: document.id,
        provider: "memory",
        item_id: "gone-item",
        version: "v-1",
      }),
    ).rejects.toSatisfy(refusedWith("source-missing"));
  });
});
