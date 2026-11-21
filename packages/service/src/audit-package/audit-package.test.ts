import { createPublicKey, randomBytes, verify } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { uuidv7 } from "@ofrecord/db/ids";
import { askText, formatInstant } from "@ofrecord/engine";
import { readDer, tokenInfo } from "@ofrecord/ports";
import {
  AuditBundle,
  AuditManifest,
  CommentRow,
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
import { formatNumber } from "@ofrecord/schemas/number-format";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { isServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { recordJobFailure } from "../jobs/record-failure.ts";
import { ERROR_IN_AUDIT_LOG } from "../notifications/templates.ts";
import { rows } from "../session/index.ts";
import {
  type AuditScenario,
  auditScenario,
  packageOf,
  readZip,
  storedPackage,
  unresolvedIds,
  zipText,
} from "../testing/audit-scenario.ts";
import {
  answersOnTerms,
  bindQuote,
  purchaseWithChecks,
  sampledText,
  terms,
  yesNoCheck,
} from "../testing/checks.ts";
import { setDecimalPlaces } from "../testing/decimal-places.ts";
import {
  asOwner,
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  isNotPermitted,
  type Person,
} from "../testing/harness.ts";
import { memoryKms } from "../testing/ports.ts";
import { zipEntries } from "../testing/zip-entries.ts";
import { MAX_ZIP_BYTES } from "../zip.ts";
import { buildBundle } from "./bundle.ts";
import {
  AUDIT_PACKAGE_FAILED_REASON,
  AUDIT_PACKAGE_JOB,
  AUDIT_PACKAGE_REVOKED_REASON,
  AUDIT_PACKAGE_TOO_LARGE_REASON,
  assembleSealed,
  packageLimits,
} from "./job.ts";
import { packageSealer } from "./seal.ts";

type PackageRow = z.infer<typeof getAuditPackage.output>;

const HOUR = 3_600_000;

/**
 * Brings a package's archive timestamp within its renewal: staged by the owner, the append-only
 * guard on the renewals lifted around the one update.
 */
const nearExpiry = (h: Harness, packageId: string) =>
  asOwner(
    h,
    ["audit_package_renewals"],
    sql.raw(`ALTER TABLE audit_package_renewals DISABLE TRIGGER USER;
      UPDATE audit_package_renewals SET valid_until = now() + interval '30 days'
       WHERE audit_package_id = '${packageId}';
      ALTER TABLE audit_package_renewals ENABLE TRIGGER USER`),
  );

describe.skipIf(!hasDatabase())("audit packages", () => {
  let h: Harness;
  let s: AuditScenario;

  const generate = (input: Record<string, unknown> = {}, person: Person = "approver") =>
    h.runFull<PackageRow>("generate-audit-package", person, {
      project_id: s.projectId,
      case_id: s.caseId,
      ...input,
    });
  const get = (id: string, person: Person = "approver") =>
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
  beforeAll(async () => {
    h = await createHarness();
    s = await auditScenario(h);
    await h.grantRole("approver", "Viewer");
    await h.drain();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("refuses a Contributor and queues a Viewer's request, with the requester recorded", async () => {
    await expect(generate({}, "requester")).rejects.toSatisfy(isNotPermitted);
    const queued = await generate({ as_of: s.at.approved.toISOString() });
    expect(queued.status).toBe(202);
    const row = queued.body;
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
      generator_version: "ofrecord-audit-package/13",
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

    const zip = await storedPackage(h, ready.file_id as string);
    // The row's package hash is package.json's, as the manifest prints it; the ZIP's is the File's.
    expect(ready.file?.sha256).toBe(sha256Hex(zip));
    const files = zipText(zip);
    const cited = Object.keys(files).filter((p) => p.startsWith("files/"));
    expect(cited.length).toBeGreaterThan(0);
    expect(ready.package_hash).toBe(sha256Hex(files["package.json"] as string));
    expect(ready.manifest_hash).toBe(sha256Hex(files["manifest.json"] as string));
    expect(Object.keys(files)).toEqual([
      "manifest.json",
      "manifest.sig",
      "signing-key.pem",
      "package.json",
      "package.tsr",
      "package.html",
      "package.pdf",
      "csv/actors.csv",
      "csv/assignments.csv",
      "csv/attribute_history.csv",
      "csv/cases.csv",
      "csv/comments.csv",
      "csv/decisions.csv",
      "csv/evidence.csv",
      "csv/history.csv",
      "csv/notices.csv",
      "csv/opens.csv",
      "csv/policy_versions.csv",
      "csv/requirements.csv",
      "csv/shares.csv",
      ...cited,
    ]);
    // The HTML the PDF was rendered from is in the package, the same bytes, readable without OfRecord.
    expect(files["package.html"]).toBe(h.ports.staticPdf.lastHtml);
    const manifest = AuditManifest.parse(JSON.parse(files["manifest.json"] as string));
    expect(manifest.package_hash).toBe(ready.package_hash);
    expect(manifest.generated_by).toEqual({
      actor_id: h.people.approver.id,
      display_name: "Ada Approver",
    });
    expect(manifest.files.map((f) => f.path)).toEqual(Object.keys(files).slice(2));
    // Sealed: manifest.sig is the key's signature of manifest.json, the key's fingerprint is its id
    // and the row's, and the PDF carries the seal (docs/audit-package.md, The seal).
    const zipped = new Map(readZip(zip).map((e) => [e.path, e.data]));
    const key = createPublicKey(files["signing-key.pem"] as string);
    expect(
      verify(
        "sha256",
        zipped.get("manifest.json") as Uint8Array,
        { key, dsaEncoding: "der" },
        zipped.get("manifest.sig") as Uint8Array,
      ),
    ).toBe(true);
    expect(manifest.signing?.key_id).toBe(sha256Hex(key.export({ type: "spki", format: "der" })));
    expect(ready.signing_key_id).toBe(manifest.signing?.key_id);
    expect(manifest.signing?.keys_at).toMatch(/\/verify\/keys$/);
    // Timestamped (PAdES B-T): the authority's response stamps the package hash, and the row and
    // the manifest say when and by whom.
    expect(manifest.signing?.timestamp).toEqual({
      authority: "timestamp.test",
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      response: "package.tsr",
    });
    expect(ready.timestamped_at).toBe(manifest.signing?.timestamp?.at);
    expect(ready.timestamp_authority).toBe("timestamp.test");
    const tsr = zipped.get("package.tsr") as Uint8Array;
    expect(
      Buffer.from(
        tokenInfo(readDer(tsr) && tsr.subarray(readDer(tsr, readDer(tsr).contentStart).end)).digest,
      ).toString("hex"),
    ).toBe(ready.package_hash);
    expect(Buffer.from(zipped.get("package.pdf") as Uint8Array).toString("latin1")).toMatch(
      /\/SubFilter \/ETSI\.CAdES\.detached[\s\S]*<pdfaid:part>|<pdfaid:part>[\s\S]*\/SubFilter \/ETSI\.CAdES\.detached/,
    );
    const bundle = AuditBundle.parse(JSON.parse(files["package.json"] as string));
    expect(bundle.cases[0]?.id).toBe(s.caseId);
    // Each cited Version's bytes are in the package once, under files/, named by their SHA-256
    // (ADR 0017, Evidence bytes first), and each Document says where.
    expect(manifest.inputs.include_file_content).toBe(true);
    const documents = bundle.cases.flatMap((c) => c.evidence.flatMap((x) => x.document ?? []));
    expect(documents.length).toBeGreaterThan(0);
    for (const d of documents) {
      expect(d).toMatchObject({ bytes_included: true, bytes_left_out: null });
      expect(d.bytes_path).toBe(`files/${d.file.sha256}-${d.file.original_name}`);
      expect(sha256Hex(files[d.bytes_path as string] as string)).toBe(d.file.sha256);
    }
    expect(cited).toEqual([...new Set(documents.map((d) => d.bytes_path as string))].sort());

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
    const pdfOnly = (await generate({ formats: ["pdf"] })).body;
    expect(pdfOnly.formats).toEqual(["json", "pdf"]);
    const csvJson = (await generate({ formats: ["csv", "json"], include_file_content: false }))
      .body;
    expect(csvJson.formats).toEqual(["json", "csv"]);
    expect(csvJson.include_file_content).toBe(false);
    await expect(generate({ formats: [] })).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await expect(generate({ formats: ["docx"] })).rejects.toSatisfy((e) =>
      isServiceError(e, "invalid"),
    );
    await settle();
    const csv = zipText(await storedPackage(h, (await get(csvJson.id)).file_id as string));
    expect(Object.keys(csv).filter((p) => !p.startsWith("csv/"))).toEqual([
      "manifest.json",
      "manifest.sig",
      "signing-key.pem",
      "package.json",
      "package.tsr",
    ]);
    // Asked for without files, each Document says so, and the manifest records the choice.
    const unfiled = AuditBundle.parse(JSON.parse(csv["package.json"] as string));
    const documents = unfiled.cases.flatMap((c) => c.evidence.flatMap((x) => x.document ?? []));
    expect(documents.length).toBeGreaterThan(0);
    for (const d of documents) {
      expect(d).toMatchObject({
        bytes_included: false,
        bytes_path: null,
        bytes_left_out: "not_asked",
      });
    }
    expect(
      AuditManifest.parse(JSON.parse(csv["manifest.json"] as string)).inputs.include_file_content,
    ).toBe(false);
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
    const first = await h.runFull<PackageRow>(
      "generate-audit-package",
      "approver",
      { project_id: s.projectId, case_id: s.caseId },
      { idempotencyKey: key },
    );
    const again = await h.runFull<PackageRow>(
      "generate-audit-package",
      "approver",
      { project_id: s.projectId, case_id: s.caseId },
      { idempotencyKey: key },
    );
    expect(again.replayed).toBe(true);
    expect(again.status).toBe(202);
    const id = first.body.id;
    expect(again.body.id).toBe(id);
    const jobs = await h.sql("admin", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM jobs WHERE key = ${`audit-package:${id}`}`),
    );
    expect(jobs).toHaveLength(1);
    expect(await count()).toBe(before + 1);
    await settle();
  });

  it("lists the packages of a project and of one case", async () => {
    const made: string[] = [];
    for (let i = 0; i < 4; i++) made.push((await generate()).body.id);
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
    const otherProject = (
      await h.run<{ id: string }>("create-project", "admin", { name: "Travel" })
    ).id;
    await expect(
      h.run("get-audit-package", "admin", { project_id: otherProject, audit_package_id: id }),
    ).rejects.toSatisfy(isNotFound);
    await expect(
      h.run("generate-audit-package", "admin", { project_id: otherProject, case_id: s.caseId }),
    ).rejects.toSatisfy(isNotFound);
    const elsewhere = await createHarness();
    try {
      await expect(
        elsewhere.run("get-audit-package", "admin", {
          project_id: s.projectId,
          audit_package_id: id,
        }),
      ).rejects.toSatisfy(isNotFound);
      await expect(
        elsewhere.run("get-audit-package", "admin", {
          project_id: elsewhere.organization.projectId,
          audit_package_id: id,
        }),
      ).rejects.toSatisfy(isNotFound);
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
      failing = (await generate()).body;
      jsonAndCsv = (await generate({ formats: ["json", "csv"] })).body;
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
    const notices = await h.sql("system", (tx) =>
      rows<{ actor_id: string; kind: string }>(
        tx,
        sql`SELECT n.actor_id, n.kind FROM notifications n
             JOIN jobs j ON n.key = 'job_failed:' || j.id || ':' || n.actor_id
             WHERE j.payload->>'audit_package_id' = ${failing.id}`,
      ),
    );
    expect(notices).toEqual([{ actor_id: h.people.approver.id, kind: "job_failed" }]);
    // The row and the notice say one thing: that it failed, and where the error is read.
    const [notice] = (await h.mailTo("approver")).filter((m) =>
      m.text.includes(`generate the audit package for Case ${s.caseNumber}`),
    );
    expect(notice?.text).toContain(ERROR_IN_AUDIT_LOG);
    const requirementsAfter = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM case_requirements WHERE case_id = ${s.caseId} ORDER BY id`,
      ),
    );
    expect(requirementsAfter).toEqual(requirementsBefore);
  });

  it("leaves a package that is no longer queued as it is, and announces no failure", async () => {
    const ready = (await generate()).body;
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
    const queued = (await generate()).body;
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
    // The package prints each entry's sentence in its timeline, not beside the entry, and names each
    // client once, in `clients`.
    drift(HistoryEntryPublic.omit({ sentence: true, client_name: true }), c.history);
    // The package prints a value's text as `value_text` and names each Case once, in `cases`; a
    // reference's link, the import that wrote a value, and the connected client's name it came
    // through are the reader's (wave 7, web-12b), not part of what the package keeps.
    drift(
      ValueRow.omit({
        text: true,
        case_number: true,
        project_id: true,
        reference: true,
        import: true,
        client_name: true,
      }),
      c.attribute_history,
    );
    // A deleted Comment has no body here, as in the public read.
    drift(CommentRow, c.comments);
    drift(FormResponseRow, c.form_responses);
    // Which earlier version one was restored from, and why it was published (wave 7, AU-3 and
    // AU-13), is how it was authored, as its changes are, not what the case was decided under.
    drift(
      PolicyVersionRow.omit({ restored_from_version_id: true, reason: true }),
      bundle.policy_versions,
    );
    drift(
      ProcessVersionRow.omit({
        sentences: true,
        changes: true,
        restored_from_version_id: true,
        reason: true,
      }),
      bundle.process_versions,
    );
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

  it("carries every list of a case that has none of them, empty, never left out (quality B-11)", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Nothing else" })).case.id;
    await h.run("create-comment", "requester", { case_id: caseId, body: "Never edited." });
    h.clock.advance(60_000);
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, { caseId, projectId: s.projectId, asOf: h.clock.now() }),
    );
    const c = bundle.cases[0];
    if (!c) throw new Error("no case");
    expect(c).toMatchObject({
      reopenings: [],
      check_runs: [],
      returned_asks: {},
      meetings: [],
      legal_holds: [],
      disposals: [],
    });
    for (const entry of c.history)
      expect(entry).toMatchObject({ check_run_ids: [], check_overrides: [] });
    expect(c.history.length).toBeGreaterThan(0);
    expect(c.comments).toHaveLength(1);
    expect(c.comments[0]).toMatchObject({ edited_at: null, versions: [], resolutions: [] });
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
    const queued = await h.runFull<PackageRow>("generate-audit-package", "approver", {
      project_id: s.projectId,
      case_id: started.case.id,
      formats: ["json", "csv"],
    });
    await settle();
    const ready = await get(queued.body.id);
    expect(ready.status).toBe("ready");
    const files = zipText(await storedPackage(h, ready.file_id as string));
    const bundle = AuditBundle.parse(JSON.parse(files["package.json"] as string));
    const answered = bundle.cases[0]?.form_responses.find((r) => r.id === response.id);
    expect(answered?.fields).toEqual([
      { slug: "days", label: "Delivery days", value_text: "Monday, Friday" },
    ]);
  });

  it("names each resolve and reopen of a thread, by people found nowhere else in it (review B2, S8)", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Resolutions" });
    const first = await h.run<{ id: string }>("create-comment", "requester", {
      id: uuidv7(),
      case_id: started.case.id,
      body: "Is this the only quote?",
    });
    await h.run("resolve-comment", "reviewer", { comment_id: first.id, resolved: true });
    h.clock.advance(60_000);
    await h.run("resolve-comment", "approver", { comment_id: first.id, resolved: false });
    h.clock.advance(60_000);
    const queued = await h.runFull<PackageRow>("generate-audit-package", "admin", {
      project_id: s.projectId,
      case_id: started.case.id,
      formats: ["json", "csv"],
    });
    await settle();
    const files = zipText(await storedPackage(h, (await get(queued.body.id)).file_id as string));
    const bundle = AuditBundle.parse(JSON.parse(files["package.json"] as string));
    expect(unresolvedIds(bundle)).toEqual([]);
    const thread = bundle.cases[0]?.comments.find((c) => c.id === first.id);
    expect(thread?.resolutions?.map((r) => [r.resolved, r.by_actor_id])).toEqual([
      [true, h.people.reviewer.id],
      [false, h.people.approver.id],
    ]);
    const lines = (files["csv/comment_resolutions.csv"] as string).trim().split("\r\n");
    expect(lines[0]).toBe("case_number,comment_id,resolved,at,by_actor_id,by_name");
    expect(lines.slice(1).map((l) => l.split(",").at(-1))).toEqual([
      "Rowan Reviewer",
      "Ada Approver",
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
    const queued = await h.runFull<PackageRow>("generate-audit-package", "approver", {
      project_id: s.projectId,
      case_id: started.case.id,
      formats: ["json", "csv"],
    });
    await settle();
    const ready = await get(queued.body.id);
    const files = zipText(await storedPackage(h, ready.file_id as string));
    const bundle = AuditBundle.parse(JSON.parse(files["package.json"] as string));
    const held = bundle.cases[0]?.attribute_history.find((v) => v.attribute === "quantity");
    expect(held?.value_text).toBe("12,500");
    // A spreadsheet that reads a comma as the decimal mark would take "12,500" for 12.5.
    const row = (files["csv/attribute_history.csv"] as string)
      .split("\r\n")
      .find((line) => line.includes(",quantity,"));
    expect(row).toContain(",quantity,Quantity,case,12500,");
  });

  it("keeps money exact and shows a number at its decimal places, in every file (I18-2)", async () => {
    const { processId, objectId } = await h.installPurchaseRequest();
    await setDecimalPlaces(h, objectId, "amount", 0);
    try {
      const started = await h.startPurchase({ amount: "1250.5", vendor: "Weighbridge" });
      await h.run("create-attribute", "admin", {
        process_id: processId,
        name: "Weight",
        slug: "weight",
        type: "number",
        config: { decimal_places: 1 },
      });
      await h.run("set-fact", "requester", {
        project_id: s.projectId,
        case_id: started.case.id,
        attribute: "weight",
        value: 2.25,
      });
      const form = await h.run<{ form: { id: string } }>("create-form", "admin", {
        project_id: s.projectId,
        name: "Weighing",
        slug: "weighing",
        schema: {
          schemaVersion: 1,
          fields: [{ slug: "weight", label: "Weight", type: "number", attribute: "weight" }],
        },
      });
      const response = await h.run<{ id: string }>("submit-form", "requester", {
        form_id: form.form.id,
        project_id: s.projectId,
        values: { weight: 2.25 },
      });
      await h.run("add-evidence", "requester", {
        project_id: s.projectId,
        case_id: started.case.id,
        kind: "form_response",
        form_response_id: response.id,
      });
      h.clock.advance(60_000);
      const queued = await h.runFull<PackageRow>("generate-audit-package", "approver", {
        project_id: s.projectId,
        case_id: started.case.id,
        formats: ["json", "csv", "pdf"],
      });
      await settle();
      const files = zipText(await storedPackage(h, (await get(queued.body.id)).file_id as string));
      const bundle = AuditBundle.parse(JSON.parse(files["package.json"] as string));
      const c = bundle.cases[0];
      const money = formatNumber("1250.5", { currency: "USD" });
      const weight = formatNumber(2.25, { decimal_places: 1 });
      const held = (slug: string) => c?.attribute_history.find((v) => v.attribute === slug);
      expect(held("amount")).toMatchObject({
        value: { amount: "1250.5", currency: "USD" },
        value_text: money,
      });
      expect(held("weight")).toMatchObject({ value: 2.25, value_text: weight });
      const weighed = c?.form_responses.find((r) => r.id === response.id);
      expect(weighed?.fields).toEqual([{ slug: "weight", label: "Weight", value_text: weight }]);
      const intake = c?.form_responses.flatMap((r) => r.fields).find((f) => f.slug === "amount");
      expect(intake?.value_text).toBe(money);
      const csv = (files["csv/attribute_history.csv"] as string).split("\r\n");
      expect(csv.find((line) => line.includes(",amount,"))).toContain(`,Amount,record,"${money}",`);
      expect(csv.find((line) => line.includes(",weight,"))).toContain(",weight,Weight,case,2.25,");
      const html = files["package.html"] as string;
      expect(html).toContain(money);
      expect(html).not.toContain(formatNumber("1250.5", { currency: "USD", decimal_places: 0 }));
      expect(html).toContain(`>${weight}<`);
    } finally {
      await setDecimalPlaces(h, objectId, "amount", null);
    }
  });

  it("holds no lock on the case or its record while the PDF renders", async () => {
    const open = await h.purchaseToApproval({ vendor: "Fabrikam" });
    const asked = (
      await h.runFull<PackageRow>("generate-audit-package", "admin", {
        project_id: s.projectId,
        case_id: open.case.id,
      })
    ).body;
    const rendering = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    h.ports.staticPdf.hold = async () => {
      rendering.resolve();
      await released.promise;
    };
    let draining: Promise<number> = Promise.resolve(0);
    try {
      draining = h.drain();
      await rendering.promise;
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
      released.resolve();
      await draining;
    }
    const ready = await get(asked.id, "admin");
    expect(ready.status).toBe("ready");
    // The package is the case as it stood when it was asked for, before the decision.
    const bundle = AuditBundle.parse(
      JSON.parse(
        zipText(await storedPackage(h, ready.file_id as string))["package.json"] as string,
      ),
    );
    expect(bundle.cases[0]?.final_state).toBeNull();
  });

  it("locks the record before the case, as a record change does, so the two never deadlock", async () => {
    const open = await h.purchaseToApproval({ vendor: "Wingtip" });
    const holding = Promise.withResolvers<void>();
    const proceeding = Promise.withResolvers<void>();
    // A record change: the Record, then its open Cases, as `update-record` locks them.
    const change = h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT id FROM records WHERE id = ${open.case.record_id} FOR UPDATE`);
      holding.resolve();
      await proceeding.promise;
      await tx.execute(sql`SELECT id FROM cases WHERE id = ${open.case.id} FOR UPDATE`);
    });
    await holding.promise;
    const bundle = h.sql("admin", (tx) =>
      buildBundle(tx, {
        caseId: open.case.id,
        projectId: s.projectId,
        asOf: h.clock.now(),
      }),
    );
    // The package waits on the Record, holding nothing the change still needs.
    const early = await Promise.race([bundle.then(() => "finished"), sleep(300, "waiting")]);
    proceeding.resolve();
    const [changed, read] = await Promise.allSettled([change, bundle]);
    expect(early).toBe("waiting");
    expect(changed.status).toBe("fulfilled");
    expect(read.status).toBe("fulfilled");
    if (read.status === "fulfilled") expect(read.value.cases[0]?.id).toBe(open.case.id);
  });

  it("reserves the package's place before storing it, so bytes a dead worker stored are swept, never orphaned", async () => {
    const storage = h.ports.storage;
    const put = storage.put.bind(storage);
    const before = new Set(storage.objects.keys());
    // The worker stores the bytes, then dies before its last commit.
    storage.put = async (...args: Parameters<typeof put>) => {
      await put(...args);
      throw new Error("The worker died.");
    };
    try {
      // A later instant, so the ZIP is new bytes that must be stored.
      h.clock.advance(HOUR);
      await generate({ as_of: s.at.approved.toISOString() });
      await h.drain();
    } finally {
      storage.put = put;
    }
    const left = [...storage.objects.keys()].filter((k) => !before.has(k));
    expect(left).toHaveLength(1);
    const [reservation] = await h.sql("system", (tx) =>
      rows<{ confirmed_at: Date | null }>(
        tx,
        sql`SELECT confirmed_at FROM pending_uploads WHERE storage_key = ${left[0] ?? ""}`,
      ),
    );
    expect(reservation).toEqual({ confirmed_at: null });
    // Once the reservation lapses, the sweep deletes them.
    await asOwner(
      h,
      ["pending_uploads"],
      sql.raw(`ALTER TABLE pending_uploads DISABLE TRIGGER USER;
        UPDATE pending_uploads SET expires_at = now() - interval '1 minute' WHERE storage_key = '${left[0] ?? ""}';
        ALTER TABLE pending_uploads ENABLE TRIGGER USER`),
    );
    await h.worker.maintenance();
    expect(storage.objects.has(left[0] ?? "")).toBe(false);
    await settle();
  });

  it("seals with the new key at once when the key is retired while the package renders (N9)", async () => {
    const kms = memoryKms();
    let rotated = false;
    // The deployment rotates its key between the sealer reading it and the first signature.
    const rotating = {
      ...kms,
      async sign(input: Parameters<typeof kms.sign>[0]) {
        if (!rotated) {
          rotated = true;
          await kms.rotate(h.clock.now());
        }
        return kms.sign(input);
      },
    };
    const assembled = await assembleSealed(
      {
        bundle: await h.sql("admin", (tx) =>
          buildBundle(tx, {
            caseId: s.caseId,
            projectId: h.organization.projectId,
            asOf: s.at.approved,
          }),
        ),
        formats: ["json"],
        generatedAt: h.clock.now(),
        generatedBy: { actor_id: h.people.admin.id, display_name: "Avery Admin" },
        pdfRenderer: h.ports.staticPdf,
      },
      () => packageSealer(rotating, null),
    );
    const [inUse] = (await kms.signingKeys()).filter((k) => k.retiredAt === null);
    expect(assembled.manifest.signing?.key_id).toBe(inUse?.id);
    expect(
      verify(
        "sha256",
        new TextEncoder().encode(assembled.manifestJson),
        {
          key: createPublicKey({
            key: Buffer.from(inUse?.publicKey ?? []),
            format: "der",
            type: "spki",
          }),
          dsaEncoding: "der",
        },
        assembled.signature ?? new Uint8Array(),
      ),
    ).toBe(true);
  });

  it("records the archive timestamp a package's PDF ends with, and renews it before its certificate ends (B-LTA)", async () => {
    h.clock.advance(HOUR);
    const asked = (await generate({ as_of: s.at.approved.toISOString() })).body;
    await settle();
    const ready = await get(asked.id);
    const renewals = () =>
      h.sql("system", (tx) =>
        rows<{ sequence: number; file_id: string | null; valid_until: Date; authority: string }>(
          tx,
          sql`SELECT sequence, file_id, valid_until, authority FROM audit_package_renewals
               WHERE audit_package_id = ${asked.id} ORDER BY sequence`,
        ),
      );
    // 0: the document timestamp the package's own PDF ends with, until its signer's certificate
    // ends, naming that PDF as a File of its own.
    expect(await renewals()).toEqual([
      {
        sequence: 0,
        file_id: expect.any(String),
        valid_until: new Date("2036-01-01T00:00:00Z"),
        authority: "timestamp.test",
      },
    ]);
    // Nothing is due while the certificate has years left.
    expect((await h.worker.maintenance())?.renewals).toBe(0);
    // Half a year before it ends, the worker renews it.
    await nearExpiry(h, asked.id);
    expect((await h.worker.maintenance())?.renewals).toBe(1);
    // Queued once a day at most, however often maintenance runs.
    expect((await h.worker.maintenance())?.renewals).toBe(0);
    await h.drain();
    const [, renewed] = await renewals();
    expect(renewed).toMatchObject({ sequence: 1, authority: "timestamp.test" });
    // The copy begins with the package's own PDF byte for byte, so the manifest's hash still holds
    // for that prefix, then adds the last timestamp's validation data and a new one.
    const original = readZip(await storedPackage(h, ready.file?.id as string)).find(
      (e) => e.path === "package.pdf",
    )?.data;
    const bytes = await storedPackage(h, renewed?.file_id ?? null);
    if (!original) throw new Error("A PDF is missing.");
    expect(Buffer.from(bytes.subarray(0, original.byteLength)).equals(Buffer.from(original))).toBe(
      true,
    );
    const added = Buffer.from(bytes.subarray(original.byteLength)).toString("latin1");
    expect(added).toMatch(/\/Type \/DSS \/Certs \[[^\]]+\] \/OCSPs \[[^\]]+\]/);
    expect(added).toContain("/T (Archive timestamp 2)");
    expect(added).toContain("/Type /DocTimeStamp");
    expect(await h.auditDetails("audit_package.renewed", asked.id)).toEqual([
      expect.objectContaining({
        sequence: 1,
        file_id: renewed?.file_id,
        authority: "timestamp.test",
      }),
    ]);
    // The package's reader is offered the renewed copy.
    expect((await get(asked.id)).archive).toMatchObject({
      renewals: 1,
      valid_until: "2036-01-01T00:00:00.000Z",
      file: { id: renewed?.file_id, content_type: "application/pdf" },
      download_url: expect.any(String),
    });
  });

  it("removes the stored ZIP when marking the package ready fails", async () => {
    // A later instant, so the ZIP is new bytes that must be stored.
    h.clock.advance(HOUR);
    const asked = (await generate({ as_of: s.at.approved.toISOString() })).body;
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
    expect(job[0]?.last_error).toBeTruthy();
    // The next attempt stores it once and marks it ready.
    await settle();
    const ready = await get(asked.id);
    expect(ready.status).toBe("ready");
    // The ZIP, and its sealed PDF kept apart (B-4).
    expect(keys()).toHaveLength(before.length + 2);
  });

  it("meets a deadline decided at its instant, misses one after, and names the roles of this project alone", async () => {
    // Grants carry the database's time, so the clock moves past it for them to be in force.
    h.clock.set(new Date(Math.max(Date.now(), h.clock.now().getTime())));
    const otherProject = (await h.run<{ id: string }>("create-project", "admin", { name: "Fleet" }))
      .id;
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

  it("prints a Decision's reserved high-assurance fields only when they are set (quality schemas D-15)", async () => {
    const started = await h.startPurchase({ amount: "100" });
    const caseId = started.case.id;
    await h.bindQuoteAndJustification(caseId);
    await h.decide("requester", caseId, "documents", "Submit");
    // Nothing writes them yet (docs/security.md, Identification at decision), so they are staged
    // as the owner, past the guards that keep a recorded Decision as it was.
    const signed = "2026-10-01T09:00:00.000Z";
    await asOwner(
      h,
      ["decisions"],
      sql.raw(`ALTER TABLE decisions DISABLE TRIGGER USER;
        UPDATE decisions SET reauthenticated_at = '${signed}', signature_meaning = 'Approved as finance'
         WHERE case_id = '${caseId}';
        ALTER TABLE decisions ENABLE TRIGGER USER`),
    );
    await h.decide("reviewer", caseId, "budget", "Approve");
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, { caseId, projectId: s.projectId, asOf: h.clock.now() }),
    );
    const decisions = bundle.cases[0]?.decisions ?? [];
    expect(decisions.find((d) => d.requirement_id === "documents")).toMatchObject({
      reauthenticated_at: signed,
      signature_meaning: "Approved as finance",
    });
    const unset = decisions.find((d) => d.requirement_id === "budget");
    expect(unset).not.toHaveProperty("reauthenticated_at");
    expect(unset).not.toHaveProperty("signature_meaning");
  });
});

/**
 * Every run is stored with its record, and the Audit package prints stored results without
 * calling a model (A8): checks run on a scripted model, then an adapter that throws on any call.
 */
describe.skipIf(!hasDatabase())("audit packages of a case with check runs", () => {
  let h: Harness;
  let projectId: string;
  let caseId: string;

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId } = await purchaseWithChecks(h, {
      quote: [
        yesNoCheck("quote-signed", [{ document: "quote" }, { field: "vendor" }], {
          name: "Quote signed",
        }),
      ],
      requirements: [terms],
    }));
    h.useModel(answersOnTerms(1));
    caseId = (await h.startPurchase({ amount: "100" })).case.id;
    await bindQuote(h, caseId, "A signed and dated quote.");
    const justification = await h.seedDocument({
      name: "Justification",
      typeSlug: "justification",
      projectId,
    });
    await h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: justification.versionIds[0],
      requirement_id: "documents",
    });
    // A quote toward Terms acknowledged that the sample holds for a person, its result hidden.
    const sampled = await h.seedDocument({
      name: "Terms quote",
      typeSlug: "quote",
      projectId,
      text: sampledText(caseId, "A signed and dated quote.", true),
      by: "admin",
    });
    await h.run("add-evidence", "admin", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: sampled.versionIds[0],
      requirement_id: "terms",
    });
    await h.drain();
    await h.decide("requester", caseId, "documents", "Submit");
    await h.decide("reviewer", caseId, "budget", "Return", {
      rationale: "The quote is old.",
      asks: [
        { about: { document: "quote" }, origin: "named" },
        { about: { other: true }, origin: "named", text: "Say who signs." },
      ],
    });
    h.clock.advance(HOUR);
  });
  afterAll(async () => {
    await h?.close();
  });

  it("A8: prints the stored runs, the hidden one not shown, and asks no model", async () => {
    let calls = 0;
    const away = () => {
      calls += 1;
      throw new Error("No model is asked to build a package.");
    };
    h.useModel({ answer: away, describe: away });
    const { row: ready } = await packageOf<PackageRow>(h, "generate-audit-package", "admin", {
      project_id: projectId,
      case_id: caseId,
    });
    expect(calls).toBe(0);
    const files = zipText(await storedPackage(h, ready.file_id));
    expect(Object.keys(files)).toContain("csv/check_runs.csv");
    const bundle = AuditBundle.parse(JSON.parse(files["package.json"] as string));
    const c = bundle.cases[0];
    const runs = c?.check_runs ?? [];
    // Every id resolves, a run that read a field of the intake Form included.
    expect(unresolvedIds(bundle)).toEqual([]);
    expect(runs.some((r) => r.inputs.some((i) => i.ref.form_response_id))).toBe(true);
    expect(runs.map((r) => r.check_id).sort()).toEqual(
      ["quote-signed", "quote-signed", "terms-dated", "terms-signed"].sort(),
    );
    // The submit's entry names its runs, and the run the entry first named carries its sequence.
    const submit = c?.history.find(
      (e) => e.requirement_id === "documents" && e.command === "decide",
    );
    expect(submit?.check_run_ids?.length).toBe(1);
    expect(runs.find((r) => r.id === submit?.check_run_ids?.[0])?.sequence).toBe(submit?.sequence);
    expect(runs.find((r) => r.check_id === "terms-signed")).toMatchObject({
      sampled: true,
      result: null,
      answers: null,
      confidence: null,
      compared: null,
    });
    const ret = c?.decisions.find((d) => d.outcome === "Return");
    expect(ret?.asks?.map((a) => a.text)).toEqual([
      askText({ document: "Quote", bound: true }),
      "Say who signs.",
    ]);
    expect(Object.keys(c?.returned_asks ?? {})).toEqual(["documents"]);
    const html = h.ports.staticPdf.lastHtml ?? "";
    // The headings and the stored-results notice are html.test.ts's to pin.
    expect(html).toContain("Named by the reviewer");
  });
});

/**
 * Quality B-3: a package's cited files go from storage into its stored ZIP a chunk at a time, so
 * no file is held whole and no size of file is left out; past the 4 GiB a ZIP without ZIP64 holds
 * the package fails at once; and a renewal reads the package's PDF from its own File, never the ZIP (B-4).
 */
describe.skipIf(!hasDatabase())("an audit package streamed to storage", () => {
  let h: Harness;
  let projectId: string;
  const MINUTE = 60_000;
  const CHUNK = 64 * 1024;

  beforeAll(async () => {
    h = await createHarness();
    projectId = (await h.installPurchaseRequest()).projectId;
    await h.drain();
  });
  afterAll(async () => {
    await h?.close();
  });

  /** Makes a cited File these bytes, as an upload of them would: its row and its stored bytes. */
  const stage = async (fileId: string, bytes: Uint8Array) => {
    const [file] = await h.sql("system", (tx) =>
      rows<{ storage_key: string }>(tx, sql`SELECT storage_key FROM files WHERE id = ${fileId}`),
    );
    const key = file?.storage_key ?? "";
    await asOwner(
      h,
      ["files"],
      sql.raw(`ALTER TABLE files DISABLE TRIGGER USER;
        UPDATE files SET sha256 = '${sha256Hex(bytes)}', size_bytes = ${bytes.byteLength},
               content_type = 'application/octet-stream' WHERE id = '${fileId}';
        ALTER TABLE files ENABLE TRIGGER USER`),
    );
    await h.ports.storage.put(key, bytes, "application/octet-stream");
    return key;
  };

  /**
   * A Case at approval whose two cited files are each about `size` bytes: random bytes, which are
   * stored, and their hex, which deflates.
   */
  const largeCase = async (vendor: string, size: number) => {
    const started = await h.purchaseToApproval({ vendor });
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, { caseId: started.case.id, projectId, asOf: h.clock.now() }),
    );
    const ids = [
      ...new Set(bundle.cases[0]?.evidence.flatMap((x) => x.document?.file.id ?? [])),
    ].slice(0, 2);
    expect(ids).toHaveLength(2);
    const made = [
      new Uint8Array(randomBytes(size)),
      new Uint8Array(Buffer.from(randomBytes(size / 2).toString("hex"))),
    ];
    const keys = [];
    for (const [i, id] of ids.entries()) keys.push(await stage(id, made[i] as Uint8Array));
    h.clock.advance(MINUTE);
    return { caseId: started.case.id, keys, made };
  };

  /** Storage reads served a chunk at a time as they are pulled, each pull told to `onPull`. */
  const chunkedReads = (onPull: (key: string, at: number) => void) => {
    const storage = h.ports.storage;
    const read = storage.read.bind(storage);
    storage.read = async (key: string) => {
      const bytes = storage.objects.get(key)?.bytes;
      if (!bytes) return read(key);
      let at = 0;
      return new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (at >= bytes.byteLength) return controller.close();
            const chunk = bytes.slice(at, at + CHUNK);
            at += chunk.byteLength;
            onPull(key, at);
            controller.enqueue(chunk);
          },
        },
        { highWaterMark: 0 },
      );
    };
    return () => {
      storage.read = read;
    };
  };

  /** Counts the bytes a streamed put has handed to storage so far. */
  const countedPuts = () => {
    const storage = h.ports.storage;
    const put = storage.put.bind(storage);
    const counted = { delivered: 0 };
    storage.put = async (key, body, contentType) =>
      put(
        key,
        body instanceof Uint8Array
          ? body
          : body.pipeThrough(
              new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, controller) {
                  counted.delivered += chunk.byteLength;
                  controller.enqueue(chunk);
                },
              }),
            ),
        contentType,
      );
    return {
      counted,
      restore: () => {
        storage.put = put;
      },
    };
  };

  it("streams each cited file into storage as it is read, never holding one whole", async () => {
    // Fails on main, which read every cited file whole and built the ZIP before storing it.
    const { caseId, keys, made } = await largeCase("Streamed", 3 * 1024 * 1024);
    const puts = countedPuts();
    // For each read of a cited file, what had reached storage at its first and its last chunk.
    const reads = new Map<string, { first: number; last: number }[]>();
    const restore = chunkedReads((key, at) => {
      if (!keys.includes(key)) return;
      const list = reads.get(key) ?? [];
      if (at <= CHUNK) list.push({ first: puts.counted.delivered, last: puts.counted.delivered });
      const current = list.at(-1);
      if (current) current.last = puts.counted.delivered;
      reads.set(key, list);
    });
    let packaged: Awaited<ReturnType<typeof packageOf<PackageRow>>>;
    try {
      packaged = await packageOf<PackageRow>(h, "generate-audit-package", "admin", {
        project_id: projectId,
        case_id: caseId,
      });
    } finally {
      restore();
      puts.restore();
    }
    for (const [i, key] of keys.entries()) {
      // The read that goes into the ZIP: while it ran, most of the file reached storage.
      const into = reads.get(key)?.at(-1);
      expect(into && into.last - into.first).toBeGreaterThan((made[i]?.byteLength ?? 0) / 3);
    }
    const cited = [...packaged.files.entries()].filter(([path]) => path.startsWith("files/"));
    expect(cited.map(([, data]) => sha256Hex(data)).sort()).toEqual(
      made.map((m) => sha256Hex(m)).sort(),
    );
    const zip = await storedPackage(h, packaged.row.file_id);
    // The random bytes are stored, their hex deflated, by the trial of their first 64 KiB.
    const methods = new Map(zipEntries(zip).map((e) => [e.path, e.method]));
    expect(cited.map(([path]) => methods.get(path)).sort()).toEqual([0, 8]);
    expect(packaged.row.file?.sha256).toBe(sha256Hex(zip));
  });

  it("keeps a package's PDF as a File of its own, which sequence 0 names, and renews from it without reading the stored ZIP", async () => {
    const { caseId } = await largeCase("Renewed", 3 * 1024 * 1024);
    const { row } = await packageOf<PackageRow>(h, "generate-audit-package", "admin", {
      project_id: projectId,
      case_id: caseId,
    });
    const streamed = { id: row.id, fileId: row.file_id ?? "" };
    const [file] = await h.sql("system", (tx) =>
      rows<{ storage_key: string }>(
        tx,
        sql`SELECT storage_key FROM files WHERE id = ${streamed.fileId}`,
      ),
    );
    // Sequence 0 names the sealed PDF, stored apart, byte for byte the ZIP's package.pdf.
    const [first] = await h.sql("system", (tx) =>
      rows<{ file_id: string | null }>(
        tx,
        sql`SELECT file_id FROM audit_package_renewals WHERE audit_package_id = ${streamed.id} AND sequence = 0`,
      ),
    );
    expect(first?.file_id).toEqual(expect.any(String));
    const inZip = readZip(await storedPackage(h, row.file_id)).find(
      (e) => e.path === "package.pdf",
    )?.data;
    expect(
      Buffer.from(await storedPackage(h, first?.file_id ?? null)).equals(Buffer.from(inZip ?? [])),
    ).toBe(true);
    await nearExpiry(h, streamed.id);
    expect((await h.worker.maintenance())?.renewals).toBe(1);
    let pulled = 0;
    const restore = chunkedReads((key, at) => {
      if (key === file?.storage_key) pulled = Math.max(pulled, at);
    });
    try {
      await h.drain();
    } finally {
      restore();
    }
    const renewed = await h.sql("system", (tx) =>
      rows<{ sequence: number }>(
        tx,
        sql`SELECT sequence FROM audit_package_renewals WHERE audit_package_id = ${streamed.id} ORDER BY sequence`,
      ),
    );
    expect(renewed.map((r) => r.sequence)).toEqual([0, 1]);
    // The renewal read the PDF's File alone: not a byte of the ZIP.
    expect(pulled).toBe(0);
  });

  it("renews no PDF whose stored bytes no longer match its File's SHA-256 (PR 6 review, S1)", async () => {
    const { caseId } = await largeCase("Changed", 64 * 1024);
    const { row } = await packageOf<PackageRow>(h, "generate-audit-package", "admin", {
      project_id: projectId,
      case_id: caseId,
    });
    const [pdf] = await h.sql("system", (tx) =>
      rows<{ storage_key: string }>(
        tx,
        sql`SELECT f.storage_key FROM audit_package_renewals r JOIN files f ON f.id = r.file_id
             WHERE r.audit_package_id = ${row.id} AND r.sequence = 0`,
      ),
    );
    // The stored object is overwritten, as a restore of the wrong version would.
    const stored = h.ports.storage.objects.get(pdf?.storage_key ?? "")?.bytes;
    const changed = new Uint8Array(stored ?? []);
    // One byte inside the document's content, so the PDF still parses and could be renewed.
    const at = Math.floor(changed.length / 2);
    changed[at] = (changed[at] ?? 0) ^ 0x01;
    await h.ports.storage.put(pdf?.storage_key ?? "", changed, "application/pdf");
    await nearExpiry(h, row.id);
    expect((await h.worker.maintenance())?.renewals).toBe(1);
    await h.drain();
    const renewed = await h.sql("system", (tx) =>
      rows<{ sequence: number }>(
        tx,
        sql`SELECT sequence FROM audit_package_renewals WHERE audit_package_id = ${row.id} ORDER BY sequence`,
      ),
    );
    expect(renewed.map((r) => r.sequence)).toEqual([0]);
    const [job] = await h.sql("system", (tx) =>
      rows<{ last_error: string | null }>(
        tx,
        sql`SELECT last_error FROM jobs WHERE payload->>'audit_package_id' = ${row.id} AND kind = 'renew-audit-package'`,
      ),
    );
    expect(job?.last_error).toContain("The stored PDF to renew does not match its record.");
  });

  it("fails a package past the 4 GiB a ZIP holds at once, saying what to ask for, and keeps none of it", async () => {
    // A small limit stands in for 4 GiB.
    const { caseId } = await largeCase("Too large", 64 * 1024);
    const files = () =>
      h.sql("system", (tx) => rows<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM files`));
    const before = (await files())[0]?.n;
    packageLimits.bytes = 100_000;
    let asked: PackageRow;
    try {
      asked = await h.run<PackageRow>("generate-audit-package", "admin", {
        project_id: projectId,
        case_id: caseId,
      });
      await h.drain();
    } finally {
      packageLimits.bytes = MAX_ZIP_BYTES - 1;
    }
    const row = await h.run<PackageRow>("get-audit-package", "admin", {
      project_id: projectId,
      audit_package_id: asked.id,
    });
    expect(row).toMatchObject({ status: "failed", failure_reason: AUDIT_PACKAGE_TOO_LARGE_REASON });
    const [job] = await h.sql("system", (tx) =>
      rows<{ attempts: number }>(
        tx,
        sql`SELECT attempts FROM jobs WHERE key = ${`audit-package:${asked.id}`}`,
      ),
    );
    expect(job?.attempts).toBe(1);
    expect((await files())[0]?.n).toBe(before);
  });

  it("fails a package whose cited file's bytes are not its row's, and stores none of it", async () => {
    // Covering: main refused these too, reading each file whole first.
    const { caseId, keys } = await largeCase("Changed", 256 * 1024);
    await h.ports.storage.put(
      keys[0] ?? "",
      new Uint8Array(randomBytes(256 * 1024)),
      "application/octet-stream",
    );
    const files = () =>
      h.sql("system", (tx) => rows<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM files`));
    const before = (await files())[0]?.n;
    const asked = await h.run<PackageRow>("generate-audit-package", "admin", {
      project_id: projectId,
      case_id: caseId,
    });
    await h.drain();
    const [job] = await h.sql("system", (tx) =>
      rows<{ last_error: string | null }>(
        tx,
        sql`SELECT last_error FROM jobs WHERE key = ${`audit-package:${asked.id}`}`,
      ),
    );
    expect(job?.last_error).toMatch(/do not match its SHA-256/);
    expect((await files())[0]?.n).toBe(before);
  });
});
