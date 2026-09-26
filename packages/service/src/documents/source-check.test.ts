import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { nextSourceCheckAt, SOURCE_CHECK_INTERVAL_MS, SOURCE_CHECK_JOB } from "./source-check.ts";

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
  const pendingChecks = () =>
    h.sql("admin", (tx) =>
      rows<{ run_at: Date; key: string }>(
        tx,
        sql`SELECT run_at, key FROM jobs WHERE kind = ${SOURCE_CHECK_JOB} AND completed_at IS NULL ORDER BY run_at`,
      ),
    );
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
  /** Moves to the next slot and runs what is due. */
  const nextSlot = async () => {
    h.clock.set(nextSourceCheckAt(h.clock.now()));
    await h.drain();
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
    const checks = await pendingChecks();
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
    await nextSlot();
    expect(await changedAt()).toBeNull();
    expect(await staleEvents()).toEqual([]);
    expect((await pendingChecks()).map((c) => c.run_at)).toEqual([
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
    await nextSlot();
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
      "Signed quote changed at its source after it was attached to Quote and justification.",
    ]);
    // A read as of before the check saw the change shows nothing stale.
    expect(await staleSentences(before)).toEqual([]);
    // Nothing else of this Organization is left to check, so the chain stops.
    expect(await pendingChecks()).toEqual([]);
    await nextSlot();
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
      "Signed quote changed at its source after it was attached to Quote and justification.",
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
      await nextSlot();
      for (let i = 0; i < 12 && (await failed()).length === 0; i++) {
        h.clock.advance(15 * 60 * 1000);
        await h.drain();
      }
    } finally {
      h.ports.source.head = head;
    }
    expect(await failed()).toHaveLength(1);
    expect((await pendingChecks()).map((c) => c.run_at)).toEqual([
      nextSourceCheckAt(h.clock.now()),
    ]);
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
    let asked: () => void = () => {};
    const askingBeta = new Promise<void>((resolve) => {
      asked = resolve;
    });
    let answer: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    h.ports.source.head = async (input) => {
      if (input.itemId === "beta") {
        asked();
        await answered;
      }
      return head(input);
    };
    let draining: Promise<unknown> = Promise.resolve();
    let closed = "";
    try {
      h.clock.set(nextSourceCheckAt(h.clock.now()));
      draining = h.drain();
      await askingBeta;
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
      answer();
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

  const pendingChecks = () =>
    h.sql("admin", (tx) =>
      rows<{ run_at: Date }>(
        tx,
        sql`SELECT run_at FROM jobs WHERE kind = ${SOURCE_CHECK_JOB} AND completed_at IS NULL`,
      ),
    );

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
    expect(await pendingChecks()).toHaveLength(1);
    h.clock.set(nextSourceCheckAt(h.clock.now()));
    await h.drain();
    expect(await pendingChecks()).toEqual([]);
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
    expect((await pendingChecks()).map((c) => c.run_at)).toEqual([
      nextSourceCheckAt(h.clock.now()),
    ]);
    // The next run finds it bound and keeps the chain going.
    h.clock.set(nextSourceCheckAt(h.clock.now()));
    await h.drain();
    expect((await pendingChecks()).map((c) => c.run_at)).toEqual([
      nextSourceCheckAt(h.clock.now()),
    ]);
  });
});
