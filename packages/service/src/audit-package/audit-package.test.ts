import { uuidv7 } from "@ofrecord/db/ids";
import { formatInstant } from "@ofrecord/engine";
import {
  AssignmentRow,
  AuditBundle,
  AuditManifest,
  CommentRow,
  DecisionRow,
  EvidenceRow,
  EvidenceStatus,
  FileInfo,
  FormResponseRow,
  type getAuditPackage,
  HistoryEntryPublic,
  PolicyVersionRow,
  ProcessVersionRow,
  RequirementEvaluation,
  ValueRow,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { isServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { recordJobFailure } from "../jobs/record-failure.ts";
import { rows } from "../session/index.ts";
import {
  type AuditScenario,
  auditScenario,
  unresolvedIds,
  zipText,
} from "../testing/audit-scenario.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { buildBundle } from "./bundle.ts";
import {
  AUDIT_PACKAGE_FAILED_REASON,
  AUDIT_PACKAGE_JOB,
  AUDIT_PACKAGE_REVOKED_REASON,
} from "./job.ts";

type PackageRow = z.infer<typeof getAuditPackage.output>;

const HOUR = 3_600_000;

describe.skipIf(!hasDatabase())("audit packages", () => {
  let h: Harness;
  let s: AuditScenario;

  const generate = (
    input: Record<string, unknown> = {},
    person: "approver" | "requester" = "approver",
  ) =>
    h.runFull("generate-audit-package", person, {
      project_id: s.projectId,
      case_id: s.caseId,
      ...input,
    });
  const get = (id: string, person: Parameters<Harness["run"]>[1] = "approver") =>
    h.run<PackageRow>("get-audit-package", person, {
      project_id: s.projectId,
      audit_package_id: id,
    });
  /** Runs jobs until none is due, moving the clock past every retry's backoff. */
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await h.drain();
      h.clock.advance(HOUR);
    }
    await h.drain();
  };
  /** The failure the stream announced for a package, as its case's page reads it. */
  const failedEvents = (id: string) =>
    h.sql("admin", (tx) =>
      rows<{ project_id: string; case_id: string; payload: { failure_reason: string } }>(
        tx,
        sql`SELECT project_id, case_id, payload FROM events WHERE type = 'audit_package.failed' AND subject_id = ${id}`,
      ),
    );
  const zipOf = async (fileId: string) => {
    const file = await h.sql("admin", (tx) =>
      rows<{ storage_key: string }>(tx, sql`SELECT storage_key FROM files WHERE id = ${fileId}`),
    );
    const stored = h.ports.storage.objects.get(file[0]?.storage_key ?? "");
    if (!stored) throw new Error("The package is not in storage.");
    return stored.bytes;
  };

  beforeAll(async () => {
    h = await createHarness();
    s = await auditScenario(h);
    await h.grantRole("approver", "Viewer");
    await h.drain();
  });
  afterAll(async () => {
    await h.close();
  });

  it("refuses a Contributor and queues a Viewer's request, with the requester recorded", async () => {
    await expect(generate({}, "requester")).rejects.toSatisfy((e) =>
      isServiceError(e, "not_permitted"),
    );
    const queued = await generate({ as_of: s.at.approved.toISOString() });
    expect(queued.status).toBe(202);
    const row = queued.body as PackageRow;
    expect(row).toMatchObject({
      case_id: s.caseId,
      status: "queued",
      formats: ["json", "pdf", "csv"],
      as_of: s.at.approved.toISOString(),
      generated_by_actor_id: h.people.approver.id,
      file_id: null,
      package_hash: null,
      generator_version: null,
    });
    expect(await get(row.id)).toMatchObject({
      status: "queued",
      file: null,
      download_url: null,
      download_url_expires_at: null,
    });

    await settle();
    const ready = await get(row.id);
    expect(ready).toMatchObject({
      status: "ready",
      failure_reason: null,
      generator_version: "ofrecord-audit-package/6",
      file: {
        content_type: "application/zip",
        original_name: `case-${s.caseNumber}-audit-${s.at.approved.toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "")}.zip`,
      },
    });
    expect(ready.package_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(ready.manifest_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(ready.download_url).toBeTruthy();
    // The link says when it stops working: five minutes from the clock's whole second.
    const second = Math.floor(h.clock.now().getTime() / 1000) * 1000;
    expect(ready.download_url_expires_at).toBe(new Date(second + 5 * 60_000).toISOString());

    const zip = await zipOf(ready.file_id as string);
    // The row's package hash is package.json's, as the manifest prints it; the ZIP's is the File's.
    expect(ready.file?.sha256).toBe(sha256Hex(zip));
    const files = zipText(zip);
    expect(ready.package_hash).toBe(sha256Hex(files["package.json"] as string));
    expect(ready.manifest_hash).toBe(sha256Hex(files["manifest.json"] as string));
    expect(Object.keys(files)).toEqual([
      "manifest.json",
      "package.json",
      "package.pdf",
      "csv/actors.csv",
      "csv/assignments.csv",
      "csv/attribute_history.csv",
      "csv/cases.csv",
      "csv/comments.csv",
      "csv/decisions.csv",
      "csv/evidence.csv",
      "csv/history.csv",
      "csv/policy_versions.csv",
      "csv/requirements.csv",
      "csv/shares.csv",
    ]);
    const manifest = AuditManifest.parse(JSON.parse(files["manifest.json"] as string));
    expect(manifest.package_hash).toBe(ready.package_hash);
    expect(manifest.generated_by).toEqual({
      actor_id: h.people.approver.id,
      display_name: "Ada Approver",
    });
    expect(manifest.files.map((f) => f.path)).toEqual(Object.keys(files).slice(1));
    const bundle = AuditBundle.parse(JSON.parse(files["package.json"] as string));
    expect(bundle.cases[0]?.id).toBe(s.caseId);

    // The requester and any Member who reads the Project may download it.
    const other = await get(row.id, "reviewer");
    expect(other.file?.id).toBe(ready.file_id);
    const visible = await h.sql("reviewer", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM files WHERE id = ${ready.file_id}`),
    );
    expect(visible).toHaveLength(1);

    const audits = await h.sql("admin", (tx) =>
      rows<{ actor_id: string; detail: Record<string, unknown> }>(
        tx,
        sql`SELECT actor_id, detail FROM audit_events WHERE kind = 'audit_package.generated' AND subject_id = ${row.id}`,
      ),
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]?.actor_id).toBe(h.people.approver.id);
    expect(audits[0]?.detail).toMatchObject({
      package_hash: ready.package_hash,
      manifest_hash: ready.manifest_hash,
      file_sha256: ready.file?.sha256,
    });
    const events = await h.sql("admin", (tx) =>
      rows<{ case_id: string; payload: Record<string, unknown> }>(
        tx,
        sql`SELECT case_id, payload FROM events WHERE type = 'audit_package.generated' AND subject_id = ${row.id}`,
      ),
    );
    expect(events).toEqual([
      expect.objectContaining({
        case_id: s.caseId,
        payload: expect.objectContaining({
          audit_package_id: row.id,
          file_id: ready.file_id,
          package_hash: ready.package_hash,
          file_sha256: ready.file?.sha256,
        }),
      }),
    ]);
  });

  it("always includes json, in the order json, pdf, csv", async () => {
    const pdfOnly = (await generate({ formats: ["pdf"] })).body as PackageRow;
    expect(pdfOnly.formats).toEqual(["json", "pdf"]);
    const csvJson = (await generate({ formats: ["csv", "json"] })).body as PackageRow;
    expect(csvJson.formats).toEqual(["json", "csv"]);
    await expect(generate({ formats: [] })).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await expect(generate({ formats: ["docx"] })).rejects.toSatisfy((e) =>
      isServiceError(e, "invalid"),
    );
    await settle();
    const csv = zipText(await zipOf((await get(csvJson.id)).file_id as string));
    expect(Object.keys(csv).filter((p) => !p.startsWith("csv/"))).toEqual([
      "manifest.json",
      "package.json",
    ]);
  });

  it("refuses an as-of time in the future or before the case started", async () => {
    const future = new Date(h.clock.now().getTime() + HOUR).toISOString();
    await expect(generate({ as_of: future })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "Choose a time no later than now.",
    );
    const before = new Date(s.at.started.getTime() - HOUR).toISOString();
    await expect(generate({ as_of: before })).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        e.message === `Choose a time after the case started on ${formatInstant(s.at.started)}.`,
    );
    await expect(generate({ as_of: "yesterday" })).rejects.toSatisfy((e) =>
      isServiceError(e, "invalid"),
    );
  });

  it("replays a request with the same idempotency key and enqueues one job", async () => {
    const key = `audit-${uuidv7()}`;
    const count = async () =>
      (
        await h.sql("admin", (tx) =>
          rows<{ id: string }>(tx, sql`SELECT id FROM audit_packages WHERE case_id = ${s.caseId}`),
        )
      ).length;
    const before = await count();
    const first = await h.runFull(
      "generate-audit-package",
      "approver",
      { project_id: s.projectId, case_id: s.caseId },
      { idempotencyKey: key },
    );
    const again = await h.runFull(
      "generate-audit-package",
      "approver",
      { project_id: s.projectId, case_id: s.caseId },
      { idempotencyKey: key },
    );
    expect(again.replayed).toBe(true);
    expect(again.status).toBe(202);
    const id = (first.body as PackageRow).id;
    expect((again.body as PackageRow).id).toBe(id);
    const jobs = await h.sql("admin", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM jobs WHERE key = ${`audit-package:${id}`}`),
    );
    expect(jobs).toHaveLength(1);
    expect(await count()).toBe(before + 1);
    await settle();
  });

  it("lists the packages of a project and of one case", async () => {
    const made: string[] = [];
    for (let i = 0; i < 4; i++) made.push(((await generate()).body as PackageRow).id);
    const all = await h.run<{ items: PackageRow[] }>("list-audit-packages", "reviewer", {
      project_id: s.projectId,
    });
    expect(all.items.map((p) => p.id)).toEqual(expect.arrayContaining(made));
    expect(all.items.every((p) => p.case_id === s.caseId)).toBe(true);
    const list = (input: Record<string, unknown>) =>
      h.run<{ items: PackageRow[]; next_cursor: string | null }>(
        "list-audit-packages",
        "reviewer",
        {
          project_id: s.projectId,
          case_id: s.caseId,
          ...input,
        },
      );
    // Newest first, a page at a time; a cursor from one order is refused by the other.
    const newest = await list({ direction: "desc", limit: 2 });
    expect(newest.items.map((p) => p.id)).toEqual(made.slice(-2).reverse());
    const next = await list({ direction: "desc", limit: 2, cursor: newest.next_cursor });
    expect(next.items.map((p) => p.id)).toEqual(made.slice(-4, -2).reverse());
    await expect(list({ cursor: newest.next_cursor })).rejects.toSatisfy((e) =>
      isServiceError(e, "invalid"),
    );
    const other = await h.startPurchase({ amount: "100" });
    const none = await h.run<{ items: PackageRow[] }>("list-audit-packages", "reviewer", {
      project_id: s.projectId,
      case_id: other.case.id,
    });
    expect(none.items).toEqual([]);
    await settle();
  });

  it("answers not found from another project and another organization", async () => {
    const id = (
      await h.run<{ items: PackageRow[] }>("list-audit-packages", "admin", {
        project_id: s.projectId,
      })
    ).items[0]?.id as string;
    const otherProject = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
            VALUES (${otherProject}, ${h.organization.organizationId}, 'Travel', ${`travel-${otherProject.slice(-6)}`}, ${h.people.admin.id})`,
      ),
    );
    await expect(
      h.run("get-audit-package", "admin", { project_id: otherProject, audit_package_id: id }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    await expect(
      h.run("generate-audit-package", "admin", { project_id: otherProject, case_id: s.caseId }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    const elsewhere = await createHarness();
    try {
      await expect(
        elsewhere.run("get-audit-package", "admin", {
          project_id: s.projectId,
          audit_package_id: id,
        }),
      ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
      await expect(
        elsewhere.run("get-audit-package", "admin", {
          project_id: elsewhere.organization.projectId,
          audit_package_id: id,
        }),
      ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    } finally {
      await elsewhere.close();
    }
  });

  it("fails a package whose PDF cannot be rendered after three attempts, tells the requester, and adds nothing to the case", async () => {
    const requirementsBefore = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM case_requirements WHERE case_id = ${s.caseId} ORDER BY id`,
      ),
    );
    h.ports.staticPdf.failing = true;
    let failing: PackageRow;
    let jsonAndCsv: PackageRow;
    try {
      failing = (await generate()).body as PackageRow;
      jsonAndCsv = (await generate({ formats: ["json", "csv"] })).body as PackageRow;
      await settle();
    } finally {
      h.ports.staticPdf.failing = false;
    }
    expect(await get(failing.id)).toMatchObject({
      status: "failed",
      failure_reason: AUDIT_PACKAGE_FAILED_REASON,
      file: null,
      download_url: null,
      package_hash: null,
    });
    expect((await get(jsonAndCsv.id)).status).toBe("ready");
    expect(await failedEvents(failing.id)).toEqual([
      {
        project_id: s.projectId,
        case_id: s.caseId,
        payload: expect.objectContaining({ failure_reason: AUDIT_PACKAGE_FAILED_REASON }),
      },
    ]);
    expect(await failedEvents(jsonAndCsv.id)).toEqual([]);
    const audits = await h.sql("admin", (tx) =>
      rows<{ detail: { kind: string; attempts: number } }>(
        tx,
        sql`SELECT a.detail FROM audit_events a JOIN jobs j ON j.id = a.subject_id
             WHERE a.kind = 'job_failed' AND j.payload->>'audit_package_id' = ${failing.id}`,
      ),
    );
    expect(audits.map((a) => [a.detail.kind, a.detail.attempts])).toEqual([
      ["generate-audit-package", 3],
    ]);
    const notices = await h.sql("admin", (tx) =>
      rows<{ actor_id: string; kind: string }>(
        tx,
        sql`SELECT n.actor_id, n.kind FROM notifications n
             JOIN jobs j ON n.key = 'job_failed:' || j.id || ':' || n.actor_id
             WHERE j.payload->>'audit_package_id' = ${failing.id}`,
      ),
    );
    expect(notices).toEqual([{ actor_id: h.people.approver.id, kind: "job_failed" }]);
    // The row and the notice say one thing: that it failed, and where the error is read.
    expect(AUDIT_PACKAGE_FAILED_REASON).toBe(
      "The package could not be generated. An administrator can read the error in the audit log.",
    );
    const [notice] = (await h.mailTo("approver")).filter((m) =>
      m.text.includes(`generate the audit package for Case ${s.caseNumber}`),
    );
    expect(notice?.text).toContain("An administrator can read the error in the audit log.");
    const requirementsAfter = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM case_requirements WHERE case_id = ${s.caseId} ORDER BY id`,
      ),
    );
    expect(requirementsAfter).toEqual(requirementsBefore);
  });

  it("leaves a package that is no longer queued as it is, and announces no failure", async () => {
    const ready = (await generate()).body as PackageRow;
    await settle();
    const [job] = await h.sql("admin", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM jobs WHERE key = ${`audit-package:${ready.id}`}`),
    );
    // The generate job's attempts run out after another run made the package ready.
    await h.sql("admin", (tx) =>
      recordJobFailure.enqueue(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: h.people.admin.id,
          now: h.clock.now(),
        },
        {
          job_id: job?.id as string,
          job_kind: AUDIT_PACKAGE_JOB,
          attempts: 3,
          error: "Sentinel render failed.",
          payload: { audit_package_id: ready.id },
        },
      ),
    );
    await h.drain();
    const audited = await h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'job_failed' AND subject_id = ${job?.id}`,
      ),
    );
    expect(audited).toHaveLength(1);
    expect(audited[0]?.detail).not.toHaveProperty("on_failed_error");
    expect((await get(ready.id)).status).toBe("ready");
    expect(await failedEvents(ready.id)).toEqual([]);
  });

  it("fails at once, without retrying, when the requester lost the permission", async () => {
    const queued = (await generate()).body as PackageRow;
    await h.revokeGrants("approver", { role: "Viewer" });
    try {
      await h.drain();
      const row = await h.sql("admin", (tx) =>
        rows<{ status: string; failure_reason: string }>(
          tx,
          sql`SELECT status, failure_reason FROM audit_packages WHERE id = ${queued.id}`,
        ),
      );
      expect(row).toEqual([{ status: "failed", failure_reason: AUDIT_PACKAGE_REVOKED_REASON }]);
      expect(AUDIT_PACKAGE_REVOKED_REASON).toBe(
        "The person who asked for this package may no longer generate one.",
      );
      expect(await failedEvents(queued.id)).toEqual([
        {
          project_id: s.projectId,
          case_id: s.caseId,
          payload: expect.objectContaining({ failure_reason: AUDIT_PACKAGE_REVOKED_REASON }),
        },
      ]);
      const attempts = await h.sql("admin", (tx) =>
        rows<{ attempts: number; completed_at: Date | null }>(
          tx,
          sql`SELECT attempts, completed_at FROM jobs WHERE key = ${`audit-package:${queued.id}`}`,
        ),
      );
      expect(attempts[0]?.attempts).toBe(1);
      expect(attempts[0]?.completed_at).toBeTruthy();
    } finally {
      await h.grantRole("approver", "Viewer");
    }
  });

  it("builds a bundle whose every id has a name in it, and whose items parse as the public rows", async () => {
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, {
        caseId: s.caseId,
        projectId: s.projectId,
        asOf: s.at.approved,
      }),
    );
    expect(unresolvedIds(bundle)).toEqual([]);
    const c = bundle.cases[0];
    if (!c) throw new Error("no case");
    /** The public row schema parses the item's fields of that schema. */
    const drift = (schema: z.ZodObject, items: readonly object[]) => {
      expect(items.length, "the scenario has items of this kind").toBeGreaterThan(0);
      for (const item of items) {
        const picked = Object.fromEntries(
          Object.keys(schema.shape).map((k) => [k, (item as Record<string, unknown>)[k]]),
        );
        schema.parse(picked);
      }
    };
    // The package prints each entry's sentence in its timeline, not beside the entry.
    drift(HistoryEntryPublic.omit({ sentence: true }), c.history);
    // The package names each cited Policy version once, in `policy_versions`, not beside each
    // Decision, and prints each Decision's sentence in its timeline.
    drift(DecisionRow.omit({ policy_versions: true, sentence: true }), c.decisions);
    drift(EvidenceRow, c.evidence);
    // The package prints a value's text as `value_text` and names each Case once, in `cases`.
    drift(ValueRow.omit({ text: true, case_number: true, project_id: true }), c.attribute_history);
    // The package names a Case, a Requirement, and a Role once, elsewhere, so its Assignments carry
    // the table's columns without the names a public list adds beside them.
    drift(
      AssignmentRow.omit({
        project_id: true,
        case_number: true,
        case_title: true,
        requirement_name: true,
        requirement_kind: true,
        assignee_role: true,
        overdue: true,
      }),
      c.assignments,
    );
    // A deleted Comment has no body here, as in the public read; an unedited one leaves out
    // `edited_at`, so a package with no edits keeps its bytes.
    drift(CommentRow.omit({ edited_at: true }), c.comments);
    drift(FormResponseRow, c.form_responses);
    drift(PolicyVersionRow, bundle.policy_versions);
    drift(ProcessVersionRow.omit({ sentences: true, changes: true }), bundle.process_versions);
    // Without what a page for a reader adds, and with each Outcome's name and effect alone.
    drift(
      RequirementEvaluation.omit({
        eligible: true,
        barred: true,
        waitingOn: true,
        stageId: true,
        whyYouMayAct: true,
        dueSentence: true,
        reasonHelp: true,
        outcomes: true,
      }).extend({ evidence: EvidenceStatus.omit({ accepts: true }) }),
      c.requirements_as_of,
    );
    // What a file may still be added as, and what it would replace, is a page's, not the record's.
    const documents = c.requirements_as_of.find((r) => r.id === "documents");
    expect(documents?.evidence.missing).toBeDefined();
    expect(documents?.evidence).not.toHaveProperty("accepts");
    drift(
      FileInfo,
      c.evidence.flatMap((x) => (x.document ? [x.document.file] : [])),
    );
    expect(c.comments.filter((x) => x.body === null)).toHaveLength(1);
  });
  it("prints a list-valued form answer as its labels joined by commas", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Contoso" });
    const form = await h.run<{ form: { id: string } }>("create-form", "admin", {
      project_id: s.projectId,
      name: "Delivery",
      slug: "delivery",
      schema: {
        schemaVersion: 1,
        fields: [
          {
            slug: "days",
            label: "Delivery days",
            type: "multi_select",
            options: [
              { id: "mon", label: "Monday" },
              { id: "wed", label: "Wednesday" },
              { id: "fri", label: "Friday" },
            ],
          },
        ],
      },
    });
    const response = await h.run<{ id: string }>("submit-form", "requester", {
      form_id: form.form.id,
      project_id: s.projectId,
      values: { days: [{ option_id: "mon" }, { option_id: "fri" }] },
    });
    await h.run("add-evidence", "requester", {
      project_id: s.projectId,
      case_id: started.case.id,
      kind: "form_response",
      form_response_id: response.id,
    });
    h.clock.advance(60_000);
    const queued = await h.runFull("generate-audit-package", "approver", {
      project_id: s.projectId,
      case_id: started.case.id,
      formats: ["json", "csv"],
    });
    await settle();
    const ready = await get((queued.body as PackageRow).id);
    expect(ready.status).toBe("ready");
    const files = zipText(await zipOf(ready.file_id as string));
    const bundle = AuditBundle.parse(JSON.parse(files["package.json"] as string));
    const answered = bundle.cases[0]?.form_responses.find((r) => r.id === response.id);
    expect(answered?.fields).toEqual([
      { slug: "days", label: "Delivery days", value_text: "Monday, Friday" },
    ]);
  });

  it("prints a number grouped for people and ungrouped in the CSV", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Contoso" });
    const { processId } = await h.installPurchaseRequest();
    await h.run("create-attribute", "admin", {
      process_id: processId,
      name: "Quantity",
      slug: "quantity",
      type: "number",
    });
    await h.run("set-fact", "requester", {
      project_id: s.projectId,
      case_id: started.case.id,
      attribute: "quantity",
      value: 12500,
    });
    h.clock.advance(60_000);
    const queued = await h.runFull("generate-audit-package", "approver", {
      project_id: s.projectId,
      case_id: started.case.id,
      formats: ["json", "csv"],
    });
    await settle();
    const ready = await get((queued.body as PackageRow).id);
    const files = zipText(await zipOf(ready.file_id as string));
    const bundle = AuditBundle.parse(JSON.parse(files["package.json"] as string));
    const held = bundle.cases[0]?.attribute_history.find((v) => v.attribute === "quantity");
    expect(held?.value_text).toBe("12,500");
    // A spreadsheet that reads a comma as the decimal mark would take "12,500" for 12.5.
    const row = (files["csv/attribute_history.csv"] as string)
      .split("\r\n")
      .find((line) => line.includes(",quantity,"));
    expect(row).toContain(",quantity,Quantity,case,12500,");
  });

  it("holds no lock on the case or its record while the PDF renders", async () => {
    const open = await h.purchaseToApproval({ vendor: "Fabrikam" });
    const asked = (
      await h.runFull("generate-audit-package", "admin", {
        project_id: s.projectId,
        case_id: open.case.id,
      })
    ).body as PackageRow;
    let entered: () => void = () => {};
    const rendering = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.ports.staticPdf.hold = async () => {
      entered();
      await released;
    };
    let draining: Promise<number> = Promise.resolve(0);
    try {
      draining = h.drain();
      await rendering;
      // The rows a command locks are free while the render waits.
      await h.sql("admin", async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
        await tx.execute(sql`SELECT id FROM cases WHERE id = ${open.case.id} FOR UPDATE`);
        await tx.execute(sql`SELECT id FROM records WHERE id = ${open.case.record_id} FOR UPDATE`);
      });
      let timer: NodeJS.Timeout | undefined;
      const decided = await Promise.race([
        h.run<{ case: { final_state: string | null } }>("decide", "approver", {
          project_id: s.projectId,
          case_id: open.case.id,
          requirement_id: "approval",
          outcome: "Approve",
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("The decision waited for the render.")), 5000);
        }),
      ]).finally(() => clearTimeout(timer));
      expect(decided.case.final_state).toBe("approved");
    } finally {
      h.ports.staticPdf.hold = null;
      release();
      await draining;
    }
    const ready = await get(asked.id, "admin");
    expect(ready.status).toBe("ready");
    // The package is the case as it stood when it was asked for, before the decision.
    const bundle = AuditBundle.parse(
      JSON.parse(zipText(await zipOf(ready.file_id as string))["package.json"] as string),
    );
    expect(bundle.cases[0]?.final_state).toBeNull();
  });

  it("locks the record before the case, as a record change does, so the two never deadlock", async () => {
    const open = await h.purchaseToApproval({ vendor: "Wingtip" });
    let recordLocked: () => void = () => {};
    const holding = new Promise<void>((resolve) => {
      recordLocked = resolve;
    });
    let proceed: () => void = () => {};
    const proceeding = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    // A record change: the Record, then its open Cases, as `update-record` locks them.
    const change = h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT id FROM records WHERE id = ${open.case.record_id} FOR UPDATE`);
      recordLocked();
      await proceeding;
      await tx.execute(sql`SELECT id FROM cases WHERE id = ${open.case.id} FOR UPDATE`);
    });
    await holding;
    const bundle = h.sql("admin", (tx) =>
      buildBundle(tx, {
        caseId: open.case.id,
        projectId: s.projectId,
        asOf: h.clock.now(),
      }),
    );
    // The package waits on the Record, holding nothing the change still needs.
    const early = await Promise.race([
      bundle.then(() => "finished"),
      new Promise((resolve) => setTimeout(() => resolve("waiting"), 300)),
    ]);
    proceed();
    const [changed, read] = await Promise.allSettled([change, bundle]);
    expect(early).toBe("waiting");
    expect(changed.status).toBe("fulfilled");
    expect(read.status).toBe("fulfilled");
    if (read.status === "fulfilled") expect(read.value.cases[0]?.id).toBe(open.case.id);
  });

  it("removes the stored ZIP when marking the package ready fails", async () => {
    // A later instant, so the ZIP is new bytes that must be stored.
    h.clock.advance(HOUR);
    const asked = (await generate({ as_of: s.at.approved.toISOString() })).body as PackageRow;
    const keys = () => [...h.ports.storage.objects.keys()].sort();
    const before = keys();
    const renders = h.ports.staticPdf.calls;
    // The test database's owner refuses this one package's move to ready.
    await h.db.execute(
      sql.raw(`CREATE OR REPLACE FUNCTION test_refuse_ready() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'The package cannot be marked ready.'; END $$`),
    );
    await h.db.execute(
      sql.raw(`CREATE TRIGGER test_refuse_ready BEFORE UPDATE ON audit_packages FOR EACH ROW
        WHEN (NEW.status = 'ready' AND NEW.id = '${asked.id}') EXECUTE FUNCTION test_refuse_ready()`),
    );
    try {
      await h.drain();
    } finally {
      await h.db.execute(sql.raw("DROP TRIGGER IF EXISTS test_refuse_ready ON audit_packages"));
      await h.db.execute(sql.raw("DROP FUNCTION IF EXISTS test_refuse_ready()"));
    }
    expect(h.ports.staticPdf.calls).toBeGreaterThan(renders);
    expect(keys()).toEqual(before);
    expect((await get(asked.id)).status).toBe("queued");
    const job = await h.sql("admin", (tx) =>
      rows<{ last_error: string | null; attempts: number }>(
        tx,
        sql`SELECT last_error, attempts FROM jobs WHERE key = ${`audit-package:${asked.id}`}`,
      ),
    );
    expect(job[0]?.attempts).toBe(1);
    expect(job[0]?.last_error).toContain("UPDATE audit_packages SET status = 'ready'");
    // The next attempt stores it once and marks it ready.
    await settle();
    const ready = await get(asked.id);
    expect(ready.status).toBe("ready");
    expect(keys()).toHaveLength(before.length + 1);
  });

  it("meets a deadline decided at its instant, misses one after, and names the roles of this project alone", async () => {
    // Grants carry the database's time, so the clock moves past it for them to be in force.
    h.clock.set(new Date(Math.max(Date.now(), h.clock.now().getTime())));
    const otherProject = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
            VALUES (${otherProject}, ${h.organization.organizationId}, 'Fleet', ${`fleet-${otherProject.slice(-6)}`}, ${h.people.admin.id})`,
      ),
    );
    await h.grantRole("reviewer", "Approver", otherProject);
    const budgetDecision = async (late: number) => {
      const started = await h.startPurchase({ amount: "100" });
      const caseId = started.case.id;
      await h.bindQuoteAndJustification(caseId);
      await h.decide("requester", caseId, "documents", "Submit");
      h.clock.set(new Date(h.clock.now().getTime() + 72 * HOUR + late));
      await h.decide("reviewer", caseId, "budget", "Approve");
      const bundle = await h.sql("admin", (tx) =>
        buildBundle(tx, { caseId, projectId: s.projectId, asOf: h.clock.now() }),
      );
      const decision = bundle.cases[0]?.decisions.find((d) => d.requirement_id === "budget");
      return { bundle, decision };
    };
    const onTime = await budgetDecision(0);
    expect(onTime.decision?.occurred_at).toBe(onTime.decision?.due_at_snapshot);
    expect(onTime.decision?.deadline_met).toBe(true);
    expect((await budgetDecision(1000)).decision?.deadline_met).toBe(false);
    const reviewer = onTime.bundle.actors.find((a) => a.id === h.people.reviewer.id);
    expect(reviewer?.roles_as_of).toContain("Finance");
    expect(reviewer?.roles_as_of).not.toContain("Approver");
  });
});
