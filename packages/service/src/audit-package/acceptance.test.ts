import { bannedPattern, findBannedWord } from "@ofrecord/glossary";
import { htmlText, pdfTextOf } from "@ofrecord/ports/testing";
import { AuditBundle } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import {
  type AuditScenario,
  auditScenario,
  expectCriterionTwo,
  parseCsv,
  readZip,
  uuidsIn,
} from "../testing/audit-scenario.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { evidenceLabel, timelineSentences } from "./html.ts";

/**
 * Acceptance criteria 2 and 13 (docs/phase-1-plan.md): the package of a Case that gained a
 * Requirement, had its cited quote replaced and the submission reconfirmed, and had every
 * Requirement decided holds every entry, Evidence item, and Policy version in its JSON and its PDF;
 * and no banned engine word appears anywhere in what it holds.
 */
describe.skipIf(!hasDatabase())("audit package acceptance", () => {
  let h: Harness;
  let s: AuditScenario;
  let files: Map<string, Uint8Array>;
  let bundle: AuditBundle;
  let pdfText: string;

  beforeAll(async () => {
    h = await createHarness();
    s = await auditScenario(h);
    const asked = await h.run<{ id: string }>("generate-audit-package", "admin", {
      project_id: s.projectId,
      case_id: s.caseId,
    });
    await h.drain();
    const ready = await h.run<{ status: string; file_id: string }>("get-audit-package", "admin", {
      project_id: s.projectId,
      audit_package_id: asked.id,
    });
    expect(ready.status).toBe("ready");
    const [file] = await h.sql("admin", (tx) =>
      rows<{ storage_key: string }>(
        tx,
        sql`SELECT storage_key FROM files WHERE id = ${ready.file_id}`,
      ),
    );
    const zip = h.ports.storage.objects.get(file?.storage_key ?? "")?.bytes;
    if (!zip) throw new Error("The package is not in storage.");
    files = new Map(readZip(zip).map((e) => [e.path, e.data]));
    bundle = AuditBundle.parse(JSON.parse(text("package.json")));
    pdfText = (await pdfTextOf(files.get("package.pdf") as Uint8Array))
      .join("\n")
      .replace(/\s+/g, " ");
  });
  afterAll(async () => {
    await h.close();
  });

  const text = (path: string) => new TextDecoder().decode(files.get(path));
  const flat = (t: string) => t.replace(/\s+/g, " ");

  it("criterion 2: the added Requirement, the replaced quote, the reconfirmation, and every decision are in the JSON", () => {
    const c = bundle.cases[0];
    if (!c) throw new Error("no case");
    expect(c.final_state).toBe("approved");
    expect(c.requirements_as_of.map((r) => [r.id, r.status])).toEqual([
      ["documents", "satisfied"],
      ["budget", "satisfied"],
      ["legal", "satisfied"],
      ["approval", "satisfied"],
      ["security", "satisfied"],
    ]);
    const added = c.history.find((e) => e.command === "add_requirement");
    expect(added).toMatchObject({
      requirement_id: "security",
      requirement_name: "Security review",
      reason: "Security review needed for laptops.",
    });
    expect(c.requirements_as_of.find((r) => r.id === "security")?.origin).toBe("added");
    // Quote version 2 bound over the cited version 1.
    const quotes = c.evidence.filter((x) => x.document?.id === s.quote.documentId);
    expect(quotes.map((x) => x.document?.version.version_number)).toEqual([1, 2]);
    expect(quotes[1]?.supersedes_evidence_id).toBe(quotes[0]?.id);
    const submit = c.decisions.find((d) => d.outcome === "Submit");
    expect(submit?.evidence_ids).toContain(quotes[0]?.id);
    const reconfirm = c.decisions.find((d) => d.reconfirms_decision_id === submit?.id);
    expect(reconfirm?.evidence_ids).toContain(quotes[1]?.id);
    expect(c.history.map((e) => e.command)).toEqual([
      "start_case",
      "add_evidence",
      "add_evidence",
      "decide",
      "add_requirement",
      "add_evidence",
      "reconfirm",
      "decide",
      "decide",
      "decide",
      "decide",
    ]);
    expect(c.integrity).toEqual({
      first_sequence: 1,
      last_sequence: 11,
      contiguous: true,
      missing_sequences: [],
    });
    expect(bundle.policy_versions.map((p) => p.policy.slug)).toEqual([
      "delegation-of-authority",
      "procurement-policy",
    ]);
    expect(c.comments.map((x) => x.body)).toEqual(["Delivery is expected next month.", null]);
  });

  it("criterion 2: each Decision and Evidence item is shown whole in its own section, in the PDF and the HTML", () => {
    expectCriterionTwo(bundle, pdfText);
    expectCriterionTwo(bundle, htmlText(h.ports.staticPdf.lastHtml ?? "").join("\n"));
  });

  it("criterion 2: every entry, Evidence item, and Policy version is in the PDF", () => {
    const c = bundle.cases[0];
    if (!c) throw new Error("no case");
    const sentences = timelineSentences(bundle);
    for (const entry of c.history) {
      expect(pdfText).toContain(flat(sentences.get(entry.id)?.sentence ?? "missing"));
    }
    for (const x of c.evidence) expect(pdfText).toContain(evidenceLabel(c, x));
    const compact = pdfText.replace(/\s+/g, "");
    for (const x of c.evidence) if (x.document) expect(compact).toContain(x.document.file.sha256);
    for (const p of bundle.policy_versions) {
      expect(pdfText).toContain(`${p.policy.name}, version ${p.version_number}`);
      expect(pdfText).toContain(flat(p.text));
    }
    for (let n = 1; n <= 11; n++) {
      const title = [
        "Cover",
        "Summary",
        "Timeline",
        "Decisions",
        "Evidence",
        "Attribute history",
        "Actors",
        "Policy versions",
        "Requirements",
        "Shares and comments",
        "Integrity",
      ][n - 1];
      expect(pdfText).toContain(`${n}. ${title}`);
    }
    expect(pdfText).toContain("[deleted by author at");
    expect(pdfText).toContain("This package reflects the record as of");
  });

  it("criterion 13: no banned word in package.json, any CSV, the HTML, or the PDF text", () => {
    const pattern = bannedPattern();
    const strings: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "string") strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
          strings.push(k);
          walk(v);
        }
      }
    };
    walk(JSON.parse(text("package.json")));
    expect(strings.length).toBeGreaterThan(500);
    expect(strings.filter((x) => findBannedWord(x, pattern) !== null)).toEqual([]);
    const csv = [...files.keys()].filter((p) => p.startsWith("csv/"));
    expect(csv.length).toBe(11);
    for (const path of csv) expect(findBannedWord(text(path), pattern), path).toBeNull();
    expect(findBannedWord(text("manifest.json"), pattern)).toBeNull();
    expect(findBannedWord(h.ports.staticPdf.lastHtml ?? "", pattern)).toBeNull();
    expect(h.ports.staticPdf.lastHtml).toContain("<!doctype html>");
    expect(findBannedWord(pdfText, pattern)).toBeNull();
  });
  /** Each CSV as its header and rows, by path. */
  const csvFiles = () =>
    new Map(
      [...files.keys()]
        .filter((p) => p.startsWith("csv/"))
        .map((p) => {
          // The decoder drops the byte order mark.
          const [header = [], ...rest] = parseCsv(text(p));
          return [p, { header, rows: rest }] as const;
        }),
    );
  const isIdColumn = (column: string) => column === "id" || /_ids?$/.test(column);

  it("shows no raw id in the HTML or the PDF, and ids in the CSVs only in id columns", () => {
    // Decided: the Integrity section prints file paths and hashes, never ids, so no document text
    // holds a UUID at all.
    expect(uuidsIn(h.ports.staticPdf.lastHtml ?? "")).toEqual([]);
    expect(uuidsIn(pdfText)).toEqual([]);
    for (const [path, { header, rows }] of csvFiles()) {
      for (const [i, column] of header.entries()) {
        if (isIdColumn(column)) continue;
        const found = rows.flatMap((r) => uuidsIn(r[i] ?? ""));
        expect(found, `${path} ${column}`).toEqual([]);
      }
    }
  });

  it("puts a name beside every id in the CSVs, or names a row the package lists", () => {
    /** The columns that may name each id column, in the same file. */
    const named: Record<string, string[]> = {
      case_id: ["case_number"],
      record_id: ["record_display_name"],
      process_id: ["process_name"],
      process_version_id: ["process_version_name"],
      requirement_id: ["requirement_name", "requirement_name_snapshot", "name"],
      case_requirement_id: ["name"],
      satisfied_by_decision_ids: ["satisfied_by"],
      started_by_actor_id: ["started_by_name"],
      actor_id: ["actor_name"],
      on_behalf_of_actor_id: ["on_behalf_of_name"],
      created_by_actor_id: ["created_by_name"],
      assignee_actor_id: ["assignee_name"],
      author_actor_id: ["author_name"],
      waived_by_actor_id: ["waived_by_name"],
      changed_by_actor_id: ["changed_by_name"],
      document_id: ["document_name"],
      document_version_id: ["version_number"],
      form_response_id: ["form_name"],
      attribute_id: ["attribute_name"],
      policy_id: ["policy_name"],
    };
    /** Columns that name rows the package lists by `id` in another file. */
    const references = new Set([
      "history_id",
      "decision_id",
      "attribute_value_id",
      "evidence_ids",
      "policy_version_ids",
      "supersedes_evidence_id",
      "reconfirms_decision_id",
      "completed_by_history_id",
      "parent_comment_id",
    ]);
    const all = csvFiles();
    const listed = new Set(
      [...all.values()].flatMap(({ header, rows }) => {
        const i = header.indexOf("id");
        return i < 0 ? [] : rows.map((r) => r[i] ?? "");
      }),
    );
    for (const [path, { header, rows }] of all) {
      for (const [i, column] of header.entries()) {
        if (column === "id" || !isIdColumn(column)) continue;
        if (references.has(column)) {
          const ids = rows.flatMap((r) => (r[i] ? (r[i] as string).split(";") : []));
          expect(
            ids.filter((id) => !listed.has(id)),
            `${path} ${column}`,
          ).toEqual([]);
          continue;
        }
        const partners = named[column];
        expect(partners, `${path} ${column} has no name column`).toBeDefined();
        expect(
          partners?.some((p) => header.includes(p)),
          `${path} ${column} beside ${partners?.join(" or ")}`,
        ).toBe(true);
      }
    }
    // Every person the rows name has a name in the same row.
    const assignments = all.get("csv/assignments.csv");
    const at = (column: string) => assignments?.header.indexOf(column) ?? -1;
    for (const r of assignments?.rows ?? []) {
      expect(r[at("requirement_name")]).not.toBe("");
      if (r[at("assignee_actor_id")]) expect(r[at("assignee_name")]).not.toBe("");
    }
  });
});
