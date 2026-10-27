import { uuidv7 } from "@ofrecord/db/ids";
import { byCodeUnit, canonical } from "@ofrecord/engine";
import { pdfTextOf } from "@ofrecord/ports/testing";
import type { AuditBundle } from "@ofrecord/schemas";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { writeCitation } from "@ofrecord/schemas/page-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadCase } from "../cases/load-state.ts";
import { rows } from "../session/index.ts";
import {
  type AuditScenario,
  auditScenario,
  readZip,
  storedPackage,
  unsealed,
} from "../testing/audit-scenario.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { type PartyFixture, partyFixture, submitReports } from "../testing/participants.ts";
import { buildBundle, packageBundle } from "./bundle.ts";
import { assemblePackage } from "./job.ts";

/**
 * Determinism (docs/audit-package.md): the same inputs give the same `package.json`, CSVs, HTML, ZIP
 * bytes, and PDF text layer; a later generation of the same inputs changes only what records the
 * generation; and a package as of an instant shows nothing recorded after it.
 */
const MINUTE = 60_000;

describe.skipIf(!hasDatabase())("audit package determinism", () => {
  let h: Harness;
  let s: AuditScenario;

  const bundleAt = (caseId: string, asOf: Date, projectId = s.projectId) =>
    h.sql("admin", (tx) => buildBundle(tx, { caseId, projectId, asOf }));
  const stale = (b: AuditBundle) =>
    b.cases[0]?.requirements_as_of.find((r) => r.id === "documents")?.evidence.stale;
  const assemble = (bundle: AuditBundle, generatedAt: Date) =>
    assemblePackage({
      bundle,
      formats: ["json", "pdf", "csv"],
      generatedAt,
      generatedBy: { actor_id: h.people.admin.id, display_name: "Avery Admin" },
      pdfRenderer: h.ports.staticPdf,
    });

  type Assembled = Awaited<ReturnType<typeof assemble>>;

  beforeAll(async () => {
    h = await createHarness();
    s = await auditScenario(h);
  });
  afterAll(async () => {
    await h?.close();
  });

  it("gives identical files for the same inputs at the same instant", async () => {
    const at = h.clock.now();
    const first = await assemble(await bundleAt(s.caseId, s.at.approved), at);
    const second = await assemble(await bundleAt(s.caseId, s.at.approved), at);
    expect(second.packageJson).toBe(first.packageJson);
    expect(second.csv).toEqual(first.csv);
    expect(second.html).toBe(first.html);
    expect(second.manifestJson).toBe(first.manifestJson);
    expect(Buffer.from(second.zip).equals(Buffer.from(first.zip))).toBe(true);
    expect(await pdfTextOf(second.pdf as Uint8Array)).toEqual(
      await pdfTextOf(first.pdf as Uint8Array),
    );
    expect(first.packageJson).toBe(`${canonical(JSON.parse(first.packageJson), 2)}\n`);
  });

  it("changes only the generation record at a later instant", async () => {
    const bundle = await bundleAt(s.caseId, s.at.approved);
    const first = await assemble(bundle, h.clock.now());
    const later = await assemble(bundle, new Date(h.clock.now().getTime() + 90 * MINUTE));
    expect(later.packageJson).toBe(first.packageJson);
    expect(later.csv).toEqual(first.csv);
    // The HTML differs only in the cover's generation line.
    const withoutGeneration = (html: string | null) =>
      (html ?? "").replace(/<dt>Generated<\/dt><dd>[^<]*<\/dd>/, "");
    expect(later.html).not.toBe(first.html);
    expect(withoutGeneration(later.html)).toBe(withoutGeneration(first.html));
    const { generated_at: a, files: fa, ...restFirst } = first.manifest;
    const { generated_at: b, files: fb, ...restLater } = later.manifest;
    expect(a).not.toBe(b);
    expect(restLater).toEqual(restFirst);
    // package.json and the CSVs keep their hashes; only the HTML and the PDF, whose cover says when, differ.
    const differing = fb.filter((f, i) => f.sha256 !== fa[i]?.sha256).map((f) => f.path);
    expect(differing).toEqual(["package.html", "package.pdf"]);
    expect(later.manifest.package_hash).toBe(first.manifest.package_hash);
    expect(Buffer.from(later.zip).equals(Buffer.from(first.zip))).toBe(false);
    expect(readZip(later.zip).map((e) => e.path)).toEqual(readZip(first.zip).map((e) => e.path));
  });

  it("generates two requests at one instant into the same bytes and one File", async () => {
    const ask = () =>
      h.run<{ id: string }>("generate-audit-package", "admin", {
        project_id: s.projectId,
        case_id: s.caseId,
        as_of: s.at.approved.toISOString(),
      });
    const first = await ask();
    const second = await ask();
    await h.drain();
    const read = (id: string) =>
      h.run<{ status: string; package_hash: string; file_id: string }>(
        "get-audit-package",
        "admin",
        { project_id: s.projectId, audit_package_id: id },
      );
    const [a, b] = [await read(first.id), await read(second.id)];
    expect(a.status).toBe("ready");
    expect(b.package_hash).toBe(a.package_hash);
    // The same bytes but for the two signatures, which ECDSA makes anew each time.
    expect(unsealed(await storedPackage(h, b.file_id))).toEqual(
      unsealed(await storedPackage(h, a.file_id)),
    );
  });

  it("gives a package of two cases the same bytes twice, whichever order they were named in", async () => {
    const other = (await h.purchaseToApproval({ vendor: "Tailspin Toys" })).case.id;
    h.clock.advance(MINUTE);
    const at = h.clock.now();
    const pair = [s.caseId, other].sort(byCodeUnit);
    const ask = (case_ids: string[]) =>
      h.run<{ id: string }>("generate-cases-audit-package", "admin", {
        project_id: s.projectId,
        case_ids,
        as_of: at.toISOString(),
      });
    const asked = [await ask(pair), await ask(pair.toReversed())];
    await h.drain();
    const [a, b] = await Promise.all(
      asked.map((p) =>
        h.run<{ status: string; package_hash: string; file_id: string }>(
          "get-audit-package",
          "admin",
          { project_id: s.projectId, audit_package_id: p.id },
        ),
      ),
    );
    expect(a?.status).toBe("ready");
    expect(b?.package_hash).toBe(a?.package_hash);
    expect(unsealed(await storedPackage(h, b?.file_id ?? null))).toEqual(
      unsealed(await storedPackage(h, a?.file_id ?? null)),
    );

    // Built twice from each case's bundle, every file agrees, the PDF's text layer too.
    const twice = await Promise.all(
      [1, 2].map(async () =>
        assemble(packageBundle(await Promise.all(pair.map((id) => bundleAt(id, at))), null), at),
      ),
    );
    const [first, second] = twice as [Assembled, Assembled];
    expect(JSON.parse(first.packageJson).cases.map((c: { id: string }) => c.id)).toEqual(pair);
    expect(second.packageJson).toBe(first.packageJson);
    expect(second.csv).toEqual(first.csv);
    expect(second.html).toBe(first.html);
    expect(await pdfTextOf(second.pdf as Uint8Array)).toEqual(
      await pdfTextOf(first.pdf as Uint8Array),
    );
  });

  it("prints a cited reason by its labels, lists what it cites by kind, id, version, and span, and gives the same bytes twice", async () => {
    const policy = await h.run<{ id: string }>("create-policy", "admin", {
      name: "Quote rule",
      slug: `quote-rule-${uuidv7().slice(-6)}`,
    });
    const version = await h.run<{ id: string }>("save-policy-version", "admin", {
      policy_id: policy.id,
      text: "Two quotes above the threshold.",
      effective_from: "2024-01-01",
    });
    const started = await h.purchaseToApproval({ vendor: "Cited" });
    const target = {
      target_kind: "policy_version" as const,
      target_id: version.id,
      target_version: 1,
      target_block_id: null,
      target_start: 0,
      target_end: 10,
    };
    await h.decide("approver", started.case.id, "approval", "Approve", {
      rationale: `Within budget, as ${writeCitation("Quote rule, version 1", target)} asks.`,
    });
    h.clock.advance(MINUTE);
    const at = h.clock.now();
    const first = await assemble(await bundleAt(started.case.id, at), at);
    const second = await assemble(await bundleAt(started.case.id, at), at);
    expect(Buffer.from(second.zip).equals(Buffer.from(first.zip))).toBe(true);
    expect(first.html).toContain("Within budget, as Quote rule, version 1 asks.");
    expect(first.html).toContain(
      `Quote rule, version 1 <span class="muted">Policy version ${version.id}, version 1, characters 0 to 10</span>`,
    );
    expect(first.html).not.toContain("cite:");
    const decisions = first.csv["csv/decisions.csv"] ?? "";
    expect(decisions).toContain("Within budget, as Quote rule, version 1 asks.");
    expect(decisions).toContain(`Policy version ${version.id}, version 1, characters 0 to 10`);
  });

  it("shows nothing after the as-of time: later commands, closes, supersessions, deletions, and the end", async () => {
    const started = await h.purchaseToApproval({ vendor: "Contoso" });
    const caseId = started.case.id;
    const projectId = s.projectId;
    const comment = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: caseId,
      body: "Waiting on the approver.",
    });
    h.clock.advance(MINUTE);
    const before = h.clock.now();
    h.clock.advance(MINUTE);
    // The approver first opens the approval after the as-of time.
    await h.run("record-case-open", "approver", { project_id: projectId, case_id: caseId });
    await h.run("update-record", "requester", {
      record_id: started.case.record_id,
      values: { vendor: "Contoso Ltd" },
    });
    h.clock.advance(MINUTE);
    const returned = await h.decide("approver", caseId, "approval", "Return", {
      rationale: "Needs a second quote.",
    });
    expect(returned.evaluation.requirements.find((r) => r.id === "documents")?.status).toBe("open");
    h.clock.advance(MINUTE);
    await h.run("delete-comment", "requester", { comment_id: comment.id });
    h.clock.advance(MINUTE);
    await h.run("close-case", "admin", {
      project_id: projectId,
      case_id: caseId,
      reason: "Withdrawn by the requester.",
    });
    h.clock.advance(MINUTE);

    const then = (await bundleAt(caseId, before)).cases[0];
    const now = (await bundleAt(caseId, h.clock.now())).cases[0];
    if (!then || !now) throw new Error("no case");
    // History and Decisions stop at the as-of time.
    expect(now.history.length).toBeGreaterThan(then.history.length);
    expect(then.history.every((e) => new Date(e.occurred_at) <= before)).toBe(true);
    expect(then.decisions.some((d) => d.outcome === "Return")).toBe(false);
    // The end.
    expect(now.final_state).toBe("closed");
    expect(now.ended_at).not.toBeNull();
    expect(then.final_state).toBeNull();
    expect(then.ended_at).toBeNull();
    // Supersession by the Return.
    const submitted = (c: typeof then) =>
      c.decisions.find((d) => d.requirement_id === "documents" && d.outcome === "Submit");
    expect(submitted(now)?.superseded_by_history_id).not.toBeNull();
    expect(submitted(now)?.superseded_by_sequence).not.toBeNull();
    expect(submitted(then)?.superseded_by_history_id).toBeNull();
    expect(submitted(then)?.superseded_by_sequence).toBeNull();
    // The value changed later reads as still active.
    const vendor = (c: typeof then) =>
      c.attribute_history
        .filter((v) => v.attribute === "vendor")
        .map((v) => [v.value_text, v.active_until]);
    expect(vendor(then)).toEqual([["Contoso", null]]);
    expect(vendor(now)).toEqual([
      ["Contoso", expect.any(String)],
      ["Contoso Ltd", null],
    ]);
    // The Comment deleted later reads as it was.
    expect(then.comments.map((c) => [c.body, c.deleted_at])).toEqual([
      ["Waiting on the approver.", null],
    ]);
    expect(now.comments.map((c) => c.body)).toEqual([null]);
    // Assignments closed later read as open then.
    const approval = (c: typeof then) =>
      c.assignments.filter((a) => a.requirement_id === "approval").map((a) => a.status);
    expect(approval(then)).toEqual(["open"]);
    expect(approval(now)).not.toContain("open");
    // The Requirements at the time.
    expect(then.requirements_as_of.find((r) => r.id === "documents")?.status).toBe("satisfied");
    // An open after the as-of time is not in the package.
    const opened = (c: typeof then) => c.opens.filter((o) => o.actor_id === h.people.approver.id);
    expect(opened(then)).toEqual([]);
    expect(opened(now)).toHaveLength(1);
  });

  it("gives a case with runs the same bytes twice, and a case without runs none of their keys, columns, or files", async () => {
    // The scenario's quote is checked by a job once added.
    await h.drain();
    const at = h.clock.now();
    const first = await assemble(await bundleAt(s.caseId, at), at);
    const second = await assemble(await bundleAt(s.caseId, at), at);
    expect(first.packageJson).toContain('"check_runs"');
    expect(Object.keys(first.csv)).toContain("csv/check_runs.csv");
    expect(Buffer.from(second.zip).equals(Buffer.from(first.zip))).toBe(true);

    const caseId = (await h.startPurchase({ amount: "10", vendor: "No checks" })).case.id;
    h.clock.advance(MINUTE);
    const none = await assemble(await bundleAt(caseId, h.clock.now()), h.clock.now());
    for (const key of ["check_runs", "check_run_ids", "check_overrides", "asks", "returned_asks"])
      expect(none.packageJson).not.toContain(`"${key}"`);
    expect(Object.keys(none.csv)).not.toContain("csv/check_runs.csv");
    expect(none.html).not.toContain("Automated checks");
  });

  it("writes the history and decisions columns auditors parse", async () => {
    // The CSV columns are the export's contract with whoever reads it; pinned here once.
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Columns" })).case.id;
    h.clock.advance(MINUTE);
    const none = await assemble(await bundleAt(caseId, h.clock.now()), h.clock.now());
    const header = (path: string) => none.csv[path]?.split("\r\n")[0]?.slice(1);
    expect(header("csv/history.csv")).toBe(
      "case_number,sequence,id,occurred_at,command,sentence,state_after,requirement_id,requirement_name,actor_id,actor_name,on_behalf_of_actor_id,on_behalf_of_name,authority,channel,reason,process_version_id,process_version_name,decision_id,attribute_value_id,evidence_ids,policy_version_ids,open_requirements_after,milestone_names_after,xid",
    );
    expect(header("csv/decisions.csv")).toBe(
      "case_number,sequence,id,occurred_at,requirement_id,requirement_name_snapshot,outcome,effect,actor_id,actor_name,actor_display_name_snapshot,authority,on_behalf_of_actor_id,on_behalf_of_name,channel,rationale,evidence_ids,policy_version_ids,due_at_snapshot,deadline_met,superseded_by_sequence,reconfirms_decision_id,identification_method,identity_provider,sign_in_factors,signed_in_at,identified_by,rationale_text,citations",
    );
  });

  it("gives a reopened case the same bytes twice, its summary listing each end and reopening, and a case never reopened none of it", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Reopened" })).case.id;
    const at = { project_id: s.projectId, case_id: caseId };
    h.clock.advance(MINUTE);
    await h.run("close-case", "admin", { ...at, reason: "Paused." });
    h.clock.advance(MINUTE);
    const closed = h.clock.now();
    const never = await assemble(await bundleAt(caseId, closed), closed);
    h.clock.advance(MINUTE);
    await h.run("reopen-case", "admin", { ...at, reason: "Resumed." });
    h.clock.advance(MINUTE);
    await h.run("close-case", "admin", { ...at, reason: "Done." });
    h.clock.advance(MINUTE);
    const now = h.clock.now();
    const bundle = await bundleAt(caseId, now);
    const first = await assemble(bundle, now);
    const second = await assemble(await bundleAt(caseId, now), now);
    expect(second.packageJson).toBe(first.packageJson);
    expect(second.csv).toEqual(first.csv);
    expect(second.html).toBe(first.html);
    expect(Buffer.from(second.zip).equals(Buffer.from(first.zip))).toBe(true);
    expect(bundle.cases[0]?.reopenings).toEqual([
      expect.objectContaining({ reason: "Resumed.", final_state: "closed" }),
    ]);
    const summary = (html: string | null) =>
      /<h2>2\. Summary<\/h2>\s*<dl>(.*?)<\/dl>/s.exec(html ?? "")?.[1] ?? "";
    const terms = (html: string | null) =>
      [...summary(html).matchAll(/<dt>([^<]*)<\/dt>/g)].map((m) => m[1]);
    expect(terms(first.html).slice(0, 4)).toEqual(["Started", "Ended", "Reopened", "Ended"]);
    expect(summary(first.html)).toContain(": Resumed.");
    // As of before the reopening the case was never reopened: none of it, and the same bytes.
    const again = await assemble(await bundleAt(caseId, closed), closed);
    expect(never.packageJson).not.toContain('"reopenings"');
    expect(terms(never.html).slice(0, 3)).toEqual(["Started", "Ended", "Decisions"]);
    expect(again.packageJson).toBe(never.packageJson);
    expect(again.csv).toEqual(never.csv);
    expect(again.html).toBe(never.html);
  });

  it("prints an edited comment's earlier bodies, and gives a package with no edit the same bytes", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Edits" })).case.id;
    const posted = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: caseId,
      body: `As first written for ${mentionMarkdown("Ada Approver", h.people.approver.id)}.`,
    });
    h.clock.advance(MINUTE);
    const before = h.clock.now();
    const unedited = await assemble(await bundleAt(caseId, before), before);
    h.clock.advance(MINUTE);
    await h.run("update-comment", "requester", { comment_id: posted.id, body: "As changed." });
    h.clock.advance(MINUTE);
    const again = await assemble(await bundleAt(caseId, before), before);
    expect(again.packageJson).toBe(unedited.packageJson);
    expect(again.csv).toEqual(unedited.csv);
    expect(again.html).toBe(unedited.html);
    expect(unedited.packageJson).not.toContain('"edited_at"');
    expect(Object.keys(unedited.csv).filter((f) => f.includes("comment_versions"))).toEqual([]);
    const now = h.clock.now();
    const bundle = await bundleAt(caseId, now);
    // Named only in an earlier body, the person mentioned is still among the actors.
    expect(bundle.actors.map((a) => a.id)).toContain(h.people.approver.id);
    const edited = await assemble(bundle, now);
    const twice = await assemble(await bundleAt(caseId, now), now);
    expect(twice.packageJson).toBe(edited.packageJson);
    expect(twice.csv).toEqual(edited.csv);
    const versions = edited.csv["csv/comment_versions.csv"] ?? "";
    expect(
      versions
        .split("\r\n")
        .slice(1, 3)
        .map((l) => l.split(",").at(-1)),
    ).toEqual([
      `As first written for @[Ada Approver](actor:${h.people.approver.id}).`,
      "As changed.",
    ]);
    expect(edited.html).toContain("Edited at ");
    expect(edited.html).toContain("As first written for");
  });

  it("shows a migrated case as of before its migration under the first version only", async () => {
    const started = await h.startPurchase({ amount: "1000", vendor: "Pens" });
    const caseId = started.case.id;
    h.clock.advance(MINUTE);
    const before = h.clock.now();
    h.clock.advance(MINUTE);
    const { case: row } = await h.run<{ case: { process_id: string } }>("get-case", "admin", {
      project_id: s.projectId,
      case_id: caseId,
    });
    const processId = row.process_id;
    const current = await h.run<{
      current_version: { definition: { requirements: unknown[]; milestones: unknown[] } };
    }>("get-process", "admin", { project_id: s.projectId, process_id: processId });
    const definition = current.current_version.definition;
    const v2 = await h.run<{ id: string }>("save-process-version", "admin", {
      project_id: s.projectId,
      process_id: processId,
      definition: {
        ...definition,
        requirements: [
          ...definition.requirements,
          {
            id: "inventory",
            name: "Inventory check",
            kind: "review",
            dependsOn: ["documents"],
            satisfiedBy: { any: true },
            assignment: { role: "Finance" },
          },
        ],
      },
    });
    await h.run("migrate-case", "admin", {
      project_id: s.projectId,
      case_id: caseId,
      process_version_id: v2.id,
    });
    h.clock.advance(MINUTE);
    const then = await bundleAt(caseId, before);
    const now = await bundleAt(caseId, h.clock.now());
    expect(then.process_versions.map((v) => v.version_number)).toEqual([1]);
    expect(then.cases[0]?.process_version_id).toBe(started.case.process_version_id);
    expect(then.cases[0]?.requirements_as_of.map((r) => r.id)).not.toContain("inventory");
    expect(then.cases[0]?.migrations).toEqual([]);
    expect(now.process_versions.map((v) => v.id)).toEqual([started.case.process_version_id, v2.id]);
    expect(now.cases[0]?.requirements_as_of.map((r) => r.id)).toContain("inventory");
    expect(now.cases[0]?.migrations).toEqual([
      expect.objectContaining({
        from_process_version_id: started.case.process_version_id,
        to_process_version_id: v2.id,
        added: ["inventory"],
      }),
    ]);
    const read = await h.run<{ case: { process_version_id: string; version: number } }>(
      "get-case",
      "admin",
      { project_id: s.projectId, case_id: caseId, as_of: before.toISOString() },
    );
    expect(read.case.process_version_id).toBe(started.case.process_version_id);
    expect(read.case.version).toBe(1);
  });
  it("reads each document's current version as of the instant, so a later version changes nothing before it", async () => {
    const started = await h.startPurchase({ amount: "30000", vendor: "Tailspin" });
    const caseId = started.case.id;
    const { quote } = await h.bindQuoteAndJustification(caseId);
    await h.decide("requester", caseId, "documents", "Submit");
    h.clock.advance(MINUTE);
    const at = h.clock.now();
    const before = canonical(await bundleAt(caseId, at));
    h.clock.advance(MINUTE);
    await h.seedDocument({
      name: "Quote revised",
      typeSlug: "quote",
      projectId: s.projectId,
      documentId: quote.documentId,
      by: "admin",
    });
    h.clock.advance(MINUTE);
    expect(canonical(await bundleAt(caseId, at))).toBe(before);
    // Read now, the newer version marks the bound quote stale; as of before it, nothing is.
    expect(stale(await bundleAt(caseId, at))).toEqual([]);
    expect(stale(await bundleAt(caseId, h.clock.now()))).toHaveLength(1);
  });

  it("leaves out an attribute added after the as-of time", async () => {
    const started = await h.startPurchase({ amount: "500", vendor: "Litware" });
    const caseId = started.case.id;
    h.clock.advance(MINUTE);
    const at = h.clock.now();
    const objectId = (await bundleAt(caseId, at)).cases[0]?.record.object.id;
    h.clock.advance(MINUTE);
    const added = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Cost centre",
      slug: "cost_centre",
      type: "text",
    });
    // A later entry, so a package read now reaches past the new Attribute.
    await h.bindQuoteAndJustification(caseId);
    h.clock.advance(MINUTE);
    const then = await bundleAt(caseId, at);
    expect(then.cases[0]?.attributes.map((a) => a.id)).not.toContain(added.id);
    expect(JSON.stringify(then)).not.toContain(added.id);
    const now = await bundleAt(caseId, h.clock.now());
    expect(now.cases[0]?.attributes.map((a) => a.id)).toContain(added.id);
  });

  it("cuts the history as a prefix even when entry times run backwards", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Adatum" });
    const caseId = started.case.id;
    const base = h.clock.now();
    const after = (minutes: number) => new Date(base.getTime() + minutes * MINUTE);
    // Two entries written directly, the third recorded a minute before the second; each marks
    // an Attribute changed, so the state shows which entries it read.
    await h.sql("admin", async (tx) => {
      for (const [sequence, when] of [
        [2, after(2)],
        [3, after(1)],
      ] as const) {
        await tx.execute(
          sql`INSERT INTO case_history (id, organization_id, project_id, case_id, process_version_id, sequence, command, actor_id, subject_actor_id, authority, channel,
                requirement_statuses_before, requirement_statuses_after, milestones_before, milestones_after, occurred_at, detail, created_by_actor_id)
              SELECT ${uuidv7()}, organization_id, project_id, case_id, process_version_id, ${sequence}, 'reevaluate', actor_id, actor_id, 'system', 'system',
                     requirement_statuses_after, requirement_statuses_after, milestones_after, milestones_after, ${when},
                     ${JSON.stringify({ changes: [], changed_attributes: [`seen${sequence}`] })}::jsonb, ${h.people.admin.id}
                FROM case_history WHERE case_id = ${caseId} AND sequence = 1`,
        );
      }
    });
    h.clock.advance(5 * MINUTE);
    const asOf = new Date(base.getTime() + 90_000);
    const loaded = await h.sql("admin", (tx) =>
      loadCase({ tx, now: asOf }, { caseId, projectId: s.projectId, asOf }),
    );
    expect(loaded.state.lastSequence).toBe(3);
    // The state holds the second entry too, though it was recorded after the instant.
    expect(loaded.state.factChanges.map((f) => f.sequence)).toEqual([2, 3]);
    const bundle = await bundleAt(caseId, asOf);
    const c = bundle.cases[0];
    expect(c?.history.map((e) => e.sequence)).toEqual([1, 2, 3]);
    expect(c?.integrity).toMatchObject({ last_sequence: 3, contiguous: true });
    const history = await h.run<{ items: { sequence: number }[] }>("get-case-history", "admin", {
      project_id: s.projectId,
      case_id: caseId,
      as_of: asOf.toISOString(),
    });
    expect(history.items.map((e) => e.sequence)).toEqual([1, 2, 3]);
    const read = await h.run<{
      case: { version: number };
      evaluation: { requirements: { id: string; status: string }[] };
    }>("get-case", "admin", {
      project_id: s.projectId,
      case_id: caseId,
      as_of: asOf.toISOString(),
    });
    expect(read.case.version).toBe(3);
    expect(read.evaluation.requirements.map((r) => [r.id, r.status])).toEqual(
      c?.requirements_as_of.map((r) => [r.id, r.status]),
    );
  });

  it("gives one package for an instant while a Version's processing and its checks, begun before it, still run", async () => {
    const started = await h.startPurchase({ amount: "30000", vendor: "Interleaved" });
    const caseId = started.case.id;
    const { quote } = await h.bindQuoteAndJustification(caseId);
    const bytes = new TextEncoder().encode("Quote version 2, interleaved");
    const upload = await h.run<{ file_id: string }>("create-document-version", "admin", {
      document_id: quote.documentId,
      content_type: "text/plain",
      size_bytes: bytes.byteLength,
    });
    await h.ports.storage.put(
      `${h.organization.organizationId}/${upload.file_id}`,
      bytes,
      "text/plain",
    );
    // Its text could not be read in the request, so the processing job reads it.
    h.ports.documentProcessing.failing = true;
    await h
      .run("confirm-document-version", "admin", {
        document_id: quote.documentId,
        file_id: upload.file_id,
        original_name: "Quote-interleaved.txt",
      })
      .finally(() => {
        h.ports.documentProcessing.failing = false;
      });
    // Processing starts at T0 and waits in its extraction, and its checks wait for the model.
    const entered = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    let first = true;
    const model = h.deps.ports.model;
    if (!model) throw new Error("The harness answers with a model.");
    const answer = model.answer.bind(model);
    h.useModel({
      describe: model.describe.bind(model),
      answer: async (input) => {
        await answered.promise;
        return answer(input);
      },
    });
    h.ports.documentProcessing.hold = async () => {
      if (!first) return;
      first = false;
      entered.resolve();
      await released.promise;
    };
    const ask = (asOf: Date) =>
      h.run<{ id: string }>("generate-audit-package", "admin", {
        project_id: s.projectId,
        case_id: caseId,
        as_of: asOf.toISOString(),
      });
    const hashOf = async (id: string) =>
      (
        await h.run<{ status: string; package_hash: string | null }>("get-audit-package", "admin", {
          project_id: s.projectId,
          audit_package_id: id,
        })
      ).package_hash;
    let draining: Promise<number> = Promise.resolve(0);
    let asOf = h.clock.now();
    let before: string | null = null;
    try {
      draining = h.drain();
      await entered.promise;
      // At T0 + 1 s a package is asked for and generated by another worker meanwhile.
      h.clock.advance(1000);
      asOf = h.clock.now();
      const asked = await ask(asOf);
      const other = h.service.worker({ id: `other-${h.slug}`, concurrency: 8 });
      for (let i = 0; i < 5 && before === null; i++) {
        await other.runOnce();
        before = await hashOf(asked.id);
      }
      // The model answers, and the processing finishes, later.
      h.clock.advance(1000);
    } finally {
      h.ports.documentProcessing.hold = null;
      answered.resolve();
      released.resolve();
      await draining;
      h.useModel(model);
    }
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    const again = await ask(asOf);
    await h.drain();
    expect(await hashOf(again.id)).toBe(before);
    // The checks answered after the instant record a later one, so neither package shows them.
    const runs = await h.sql("admin", (tx) =>
      rows<{ at: Date }>(
        tx,
        sql`SELECT created_at AS at FROM check_runs WHERE case_id = ${caseId}`,
      ),
    );
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.filter((r) => r.at <= asOf)).toEqual([]);
    // The new Version did become current, after the instant.
    expect(stale(await bundleAt(caseId, asOf))).toEqual([]);
    expect(stale(await bundleAt(caseId, h.clock.now()))).toHaveLength(1);
  });

  it("records one instant per entry: the end, the entry, its events, and a read as of now agree", async () => {
    const started = await h.startPurchase({ amount: "800", vendor: "Stepped" });
    const first = h.clock.now();
    // The clock steps back an hour before the close.
    h.clock.set(new Date(first.getTime() - 60 * MINUTE));
    try {
      await h.run("close-case", "admin", {
        project_id: s.projectId,
        case_id: started.case.id,
        reason: "Stepped back.",
      });
    } finally {
      h.clock.set(new Date(first.getTime() + MINUTE));
    }
    const read = (asOf?: Date) =>
      h.run<{ case: { ended_at: string | null } }>("get-case", "admin", {
        project_id: s.projectId,
        case_id: started.case.id,
        ...(asOf ? { as_of: asOf.toISOString() } : {}),
      });
    const history = await h.run<{ items: { sequence: number; occurred_at: string }[] }>(
      "get-case-history",
      "admin",
      { project_id: s.projectId, case_id: started.case.id },
    );
    const events = await h.sql("admin", (tx) =>
      rows<{ type: string; occurred_at: Date; payload: { occurred_at?: string } }>(
        tx,
        sql`SELECT type, occurred_at, payload FROM events
             WHERE case_id = ${started.case.id} AND type IN ('case.command_applied', 'case.ended')
             ORDER BY id`,
      ),
    );
    const instant = first.toISOString();
    expect(history.items.at(-1)?.occurred_at).toBe(instant);
    expect((await read()).case.ended_at).toBe(instant);
    expect((await read(h.clock.now())).case.ended_at).toBe(instant);
    const closing = events.slice(-2);
    expect(closing.map((e) => e.type).sort()).toEqual(["case.command_applied", "case.ended"]);
    expect(closing.map((e) => e.occurred_at.toISOString())).toEqual([instant, instant]);
    expect(closing.find((e) => e.type === "case.command_applied")?.payload.occurred_at).toBe(
      instant,
    );
  });

  it("never records an entry earlier than the one before it", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Proseware" });
    const first = h.clock.now();
    // The clock steps back an hour before the next command.
    h.clock.set(new Date(first.getTime() - 60 * MINUTE));
    try {
      await h.bindQuoteAndJustification(started.case.id);
    } finally {
      h.clock.set(new Date(first.getTime() + MINUTE));
    }
    const history = await h.run<{ items: { sequence: number; occurred_at: string }[] }>(
      "get-case-history",
      "admin",
      { project_id: s.projectId, case_id: started.case.id },
    );
    const times = history.items.map((e) => new Date(e.occurred_at).getTime());
    expect(times.length).toBeGreaterThan(1);
    expect(times.every((t, i) => i === 0 || t >= (times[i - 1] as number))).toBe(true);
    expect(times[1]).toBe(first.getTime());
  });

  it("names a record a value refers to as the record read at the instant, as the case's facts do", async () => {
    const supplier = await h.run<{ id: string }>("create-object", "admin", {
      project_id: s.projectId,
      name: "Supplier",
      plural_name: "Suppliers",
      slug: "supplier",
    });
    await h.run("create-attribute", "admin", {
      object_id: supplier.id,
      name: "Name",
      slug: "name",
      type: "text",
    });
    const fabrikam = await h.run<{ id: string }>("create-record", "admin", {
      object_id: supplier.id,
      values: { name: "Fabrikam" },
    });
    const started = await h.startPurchase({ amount: "40", vendor: "Fabrikam" });
    const objectId = (await bundleAt(started.case.id, h.clock.now())).cases[0]?.record.object.id;
    await h.run("create-attribute", "admin", {
      object_id: objectId,
      name: "Supplier",
      slug: "supplier",
      type: "record_reference",
      config: { object_id: supplier.id },
    });
    await h.run("update-record", "admin", {
      record_id: started.case.record_id,
      values: { supplier: { record_id: fabrikam.id } },
    });
    // And a fact of the case's own, whose change the case's history tells.
    const { case: row } = await h.run<{ case: { process_id: string } }>("get-case", "admin", {
      project_id: s.projectId,
      case_id: started.case.id,
    });
    await h.run("create-attribute", "admin", {
      process_id: row.process_id,
      name: "Contractor",
      slug: "contractor",
      type: "record_reference",
      config: { object_id: supplier.id },
    });
    await h.run("set-fact", "admin", {
      project_id: s.projectId,
      case_id: started.case.id,
      attribute: "contractor",
      value: { record_id: fabrikam.id },
    });
    h.clock.advance(MINUTE);
    const at = h.clock.now();
    h.clock.advance(MINUTE);
    await h.run("update-record", "admin", {
      record_id: fabrikam.id,
      values: { name: "Fabrikam Ltd" },
    });
    const supplierText = async (asOf: Date) =>
      (await bundleAt(started.case.id, asOf)).cases[0]?.attribute_history.find(
        (v) => v.attribute === "supplier",
      )?.value_text;
    expect(await supplierText(at)).toBe("Fabrikam");
    expect(await supplierText(h.clock.now())).toBe("Fabrikam Ltd");
    const read = await h.run<{ facts: { slug: string; text: string }[] }>("get-case", "admin", {
      project_id: s.projectId,
      case_id: started.case.id,
    });
    expect(read.facts.find((f) => f.slug === "supplier")?.text).toBe("Fabrikam Ltd");
    const readThen = await h.run<{ facts: { slug: string; text: string }[] }>("get-case", "admin", {
      project_id: s.projectId,
      case_id: started.case.id,
      as_of: at.toISOString(),
    });
    expect(readThen.facts.find((f) => f.slug === "supplier")?.text).toBe("Fabrikam");
    // The name as of the instant stays when the attribute that gave it is archived later, in the
    // package and in the case's history read as of the instant.
    const names = await h.run<{ items: { id: string; slug: string }[] }>(
      "list-attribute-definitions",
      "admin",
      { object_id: supplier.id },
    );
    await h.run("archive-attribute", "admin", {
      attribute_id: names.items.find((a) => a.slug === "name")?.id,
    });
    expect(await supplierText(at)).toBe("Fabrikam");
    const told = async (asOf?: Date) =>
      (
        await h.run<{ items: { sentence: string }[] }>("get-case-history", "admin", {
          project_id: s.projectId,
          case_id: started.case.id,
          ...(asOf ? { as_of: asOf.toISOString() } : {}),
        })
      ).items
        .map((e) => e.sentence)
        .join("\n");
    expect(await told(at)).toContain("Fabrikam");
    expect(await told()).not.toContain("Fabrikam");
  });

  it("names a record titled by a reference as the referenced record read at the instant, the same twice", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Audit years" });
    const enabled = await h.enable("single-audit-follow-up", project.id);
    const party = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Fabrikam" },
    });
    const started = await h.run<{ case: { id: string } }>("start-case", "admin", {
      project_id: project.id,
      process_id: enabled.process.id,
      intake_values: {
        party: { record_id: party.id },
        entity_type: { option_id: "nonprofit" },
        fiscal_year_end: "2025-12-31",
      },
    });
    h.clock.advance(MINUTE);
    const at = h.clock.now();
    h.clock.advance(MINUTE);
    await h.run("update-record", "admin", {
      record_id: party.id,
      values: { name: "Fabrikam Ltd" },
    });
    await h.drain();
    const bundle = () => bundleAt(started.case.id, at, project.id);
    expect((await bundle()).cases[0]?.record.display_name).toBe("Fabrikam");
    const now = (await bundleAt(started.case.id, h.clock.now(), project.id)).cases[0];
    expect(now?.record.display_name).toBe("Fabrikam Ltd");
    const [first, second] = [
      await assemble(await bundle(), at),
      await assemble(await bundle(), at),
    ];
    expect(second.packageJson).toBe(first.packageJson);
    expect(second.html).toBe(first.html);
    const title = async (asOf?: Date) =>
      (
        await h.run<{ title: string }>("get-case", "admin", {
          project_id: project.id,
          case_id: started.case.id,
          ...(asOf ? { as_of: asOf.toISOString() } : {}),
        })
      ).title;
    expect([await title(at), await title()]).toEqual(["Fabrikam", "Fabrikam Ltd"]);
  });

  it("names the record by the rule every read as of an instant names it, so an attribute archived by then titles nothing", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Untitled" });
    const enabled = await h.enable("purchase-request", project.id);
    const started = await h.run<{ case: { id: string; number: number } }>("start-case", "admin", {
      project_id: project.id,
      process_id: enabled.process.id,
      intake_values: {
        amount: { amount: "5", currency: "USD" },
        item: "Contoso",
        vendor: "Contoso",
        reason: "R",
      },
    });
    h.clock.advance(MINUTE);
    const titled = h.clock.now();
    // The intake form stops setting Item and Vendor, the two text attributes that could title the
    // record, so nothing uses them and they can be archived.
    type Field = { slug: string; attribute?: string };
    const { current_version: form } = await h.run<{
      current_version: { id: string; schema: { schemaVersion: 1; fields: Field[] } };
    }>("get-form", "admin", { form_id: enabled.form_id });
    await h.run("save-form-version", "admin", {
      form_id: enabled.form_id,
      base_version_id: form.id,
      schema: {
        ...form.schema,
        fields: form.schema.fields.map(({ attribute, ...f }) =>
          attribute === "item" || attribute === "vendor" || attribute === undefined
            ? f
            : { ...f, attribute },
        ),
      },
    });
    const { items } = await h.run<{ items: { id: string; slug: string }[] }>(
      "list-attribute-definitions",
      "admin",
      { object_id: enabled.object_id },
    );
    h.clock.advance(MINUTE);
    for (const slug of ["item", "vendor"])
      await h.run("archive-attribute", "admin", {
        attribute_id: items.find((a) => a.slug === slug)?.id,
      });
    h.clock.advance(MINUTE);
    const untitled = h.clock.now();
    const recordName = async (asOf: Date) =>
      (await bundleAt(started.case.id, asOf, project.id)).cases[0]?.record.display_name;
    expect(await recordName(titled)).toBe("Contoso");
    expect(await recordName(untitled)).toBe(`Case ${started.case.number}`);
  });
});

/**
 * A Case an External Participant submitted on (2; docs/audit-package.md, Actors): the same bytes
 * twice, the Decision's snapshot their name alone, and the Actors section naming their Party.
 */
describe.skipIf(!hasDatabase())("audit package determinism with an External Participant", () => {
  let h: Harness;
  let f: PartyFixture;
  beforeAll(async () => {
    h = await createHarness();
    f = await partyFixture(h);
  });
  afterAll(async () => {
    await h?.close();
  });

  it("gives the same bytes twice and names the participant's party", async () => {
    await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
    const c = await f.start(f.ferncliff);
    const { link } = await f.linkTo("dana@ferncliff.example");
    await submitReports(h, link);
    h.clock.advance(MINUTE);
    const at = h.clock.now();
    const bundle = () =>
      h.sql("admin", (tx) => buildBundle(tx, { caseId: c.id, projectId: f.projectId, asOf: at }));
    const assemble = async () =>
      assemblePackage({
        bundle: await bundle(),
        formats: ["json", "pdf", "csv"],
        generatedAt: at,
        generatedBy: { actor_id: h.people.admin.id, display_name: "Avery Admin" },
        pdfRenderer: h.ports.staticPdf,
      });
    const [first, second] = [await assemble(), await assemble()];
    expect(Buffer.from(second.zip).equals(Buffer.from(first.zip))).toBe(true);
    const actor = (await bundle()).actors.find((a) => a.kind === "external_participant");
    expect(actor).toMatchObject({
      display_name: "Dana Reyes",
      party: { id: f.ferncliff, name: "Ferncliff Housing Alliance" },
    });
    expect(first.html).toContain("External participant for Ferncliff Housing Alliance");
    expect(first.csv["csv/actors.csv"]?.split("\r\n")[0]).toMatch(/,party$/);
    const decision = (await bundle()).cases[0]?.decisions.find((d) => d.actor_id === actor?.id);
    expect(decision?.actor_display_name_snapshot).toBe("Dana Reyes");
  });
});
