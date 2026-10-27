import { uuidv7 } from "@ofrecord/db/ids";
import type {
  CommandResult,
  CaseDetail as Detail,
  EvidenceItem,
  CaseListItem as ListedCase,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import {
  applyMigration,
  createHarness,
  type Harness,
  hasDatabase,
  isClean,
} from "../testing/harness.ts";
import { projectionReport, repairProjections } from "./projections.ts";
import { caseTitleSearch } from "./reads.ts";

/**
 * The web client's reads (docs/api-surface.md): the one Case representation that `get-case`, every
 * command, and a 409 answer; Evidence items with their Documents and standing; Assignments with
 * their names and Role; and the Case list's summary, sorts, and keyset pages.
 */
type Answer = z.infer<typeof CommandResult>;
type Page<T> = { items: T[]; next_cursor: string | null };
type Counted<T> = Page<T> & { total: number | null };
type Grouped = Counted<ListedCase> & {
  group_totals: { key: string; name: string; total: number }[] | null;
};

// The command's own fields, and what a decision did to the decider's Inbox row (review R2-S4).
const withoutCommand = ({
  history_id: _h,
  xid: _x,
  difference: _d,
  inbox: _i,
  ...detail
}: Answer) => detail;

describe.skipIf(!hasDatabase())("case reads for the web", () => {
  let h: Harness;
  let projectId: string;
  let caseId: string;
  const getCase = (person: Parameters<Harness["run"]>[1], extra: Record<string, unknown> = {}) =>
    h.run<Detail>("get-case", person, { project_id: projectId, case_id: caseId, ...extra });

  beforeAll(async () => {
    h = await createHarness();
    projectId = (await h.installPurchaseRequest()).projectId;
  });
  afterAll(async () => {
    await h?.close();
  });

  it("answers start-case and get-case with the same Case: title, process, facts, named Assignments, and Evidence", async () => {
    const started = await h.startPurchase({
      amount: "30000",
      item: "Laptops",
      vendor: "Contoso",
      reason: "Replacement laptops",
    });
    caseId = started.case.id;
    const read = await getCase("requester");
    expect(withoutCommand(started)).toEqual(read);
    // What is bought names the request (OWN-4), so its fact is not repeated; the vendor's is.
    expect(read.title).toBe("Laptops");
    expect(read.process_name).toBe("Purchase request");
    expect(read.facts.map((f) => f.slug)).not.toContain("item");
    expect(read.facts.map((f) => f.slug)).toContain("vendor");
    expect(read.facts).toContainEqual({
      slug: "reason",
      label: "Reason for the purchase",
      text: "Replacement laptops",
    });
    expect(read.assignments).toEqual([
      expect.objectContaining({
        requirement_id: "documents",
        requirement_name: "Quote",
        requirement_kind: "submission",
        assignee_actor_id: null,
        assignee_role: "Requester",
        case_number: read.case.number,
        case_title: "Laptops",
        project_id: projectId,
        overdue: false,
      }),
    ]);
    const [intake] = read.evidence;
    expect(intake).toMatchObject({
      kind: "form_response",
      document_id: null,
      document_name: null,
      version_status: null,
      form_name: "Purchase request",
      stale: null,
      superseded_by_evidence_id: null,
    });
    expect(intake?.form_id).toBeTruthy();
  });

  it("leaves out only the fact the title came from, not another with the same text", async () => {
    const started = await h.startPurchase({
      amount: "10",
      item: "Same text",
      vendor: "Same text",
      reason: "Same text",
    });
    const read = await h.run<Detail>("get-case", "requester", {
      project_id: projectId,
      case_id: started.case.id,
    });
    expect(read.title).toBe("Same text");
    expect(read.facts.map((f) => f.slug)).toEqual(["amount", "vendor", "reason"]);
    const listed = await h.run<{ items: { case_id: string; facts: { label: string }[] }[] }>(
      "list-assignments",
      "requester",
      { case_id: started.case.id },
    );
    expect(listed.items[0]?.facts.map((f) => f.label)).toEqual(["Amount", "Vendor"]);
  });

  it("answers decide with the Case as get-case reads it right after, and a 409 with the same Case", async () => {
    await h.bindQuoteAndJustification(caseId);
    // More entries follow version 1 than a conflict lists, so the list is cut to the latest five.
    const addendum = await h.seedDocument({
      name: "Addendum",
      typeSlug: "quote",
      projectId,
      versions: 3,
    });
    for (const v of addendum.versionIds)
      await h.run("add-evidence", "requester", {
        project_id: projectId,
        case_id: caseId,
        kind: "document",
        document_version_id: v,
        requirement_id: "documents",
      });
    const submitted = await h.decide<Answer>("requester", caseId, "documents", "Submit");
    expect(submitted.history_id).toBeTruthy();
    expect(withoutCommand(submitted)).toEqual(await getCase("requester"));
    const refused = h.decide("reviewer", caseId, "budget", "Approve", { expected_version: 1 });
    await expect(refused).rejects.toSatisfy((e) => isServiceError(e, "conflict"));
    const current = await getCase("reviewer");
    await expect(refused).rejects.toHaveProperty("details.current", current);
    expect(current.case.version).toBe(submitted.case.version);
    // What changed since the version the client sent, as the history tells it to the reader.
    const history = await h.run<{ items: { sequence: number; sentence: string }[] }>(
      "get-case-history",
      "reviewer",
      { project_id: projectId, case_id: caseId, limit: 200 },
    );
    const changes = history.items
      .filter((e) => e.sequence > 1)
      .slice(-5)
      .map((e) => e.sentence);
    await expect(refused).rejects.toHaveProperty("details.changes", changes);
    expect(changes).toHaveLength(5);
    expect(changes.at(-1)).toBe("Riley Requester chose Submit on Quote through the API.");
  });

  it("names the way out of a requirement no one can act on: why to a manager, who may to anyone else", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Nobody able" });
    const at = { project_id: projectId, case_id: started.case.id };
    // Asked of an App the organization has not installed, so no one is able to act on it.
    await h.run("add-requirement", "admin", {
      ...at,
      reason: "The vendor sends a site report first.",
      requirement: {
        id: "site-report",
        name: "Site report",
        kind: "submission",
        satisfiedBy: { any: true },
        assignment: { app: "absent-app" },
      },
    });
    const read = (person: Parameters<Harness["run"]>[1]) =>
      h.run<Detail>("get-case", person, at).then((d) => d.no_one_able);
    const project = (
      await h.run<{ name: string }>("get-project", "admin", { project_id: projectId })
    ).name;
    const who = `Someone who manages assignments in ${project} can reassign Site report.`;
    expect(await read("admin")).toEqual([
      { requirement_id: "site-report", reason: expect.stringMatching(/\.$/), who_may_fix: who },
    ]);
    expect(await read("requester")).toEqual([
      { requirement_id: "site-report", reason: null, who_may_fix: who },
    ]);
  });

  it("says each decision to its reader in the engine's sentence", async () => {
    const [mine] = (await getCase("requester")).decisions;
    expect(mine?.sentence).toMatch(/^You chose Submit on \d{1,2} [A-Z][a-z]+ \d{4}\.$/);
    const [theirs] = (await getCase("reviewer")).decisions;
    expect(theirs?.sentence).toBe(mine?.sentence.replace(/^You/, "Riley Requester"));
  });

  it("names each Evidence item's Document and standing: stale for a newer version or a change at its source, and superseded", async () => {
    const plan = await h.seedDocument({
      name: "Plan",
      typeSlug: "quote",
      projectId,
      versions: 2,
    });
    // Toward Budget review, so by the reviewer it is asked of.
    const first = await h.run<Answer>("add-evidence", "reviewer", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: plan.versionIds[0],
      requirement_id: "budget",
    });
    const firstItem = first.evidence.find((e) => e.document_id === plan.documentId) as EvidenceItem;
    expect(firstItem).toMatchObject({
      document_name: "Plan",
      document_type_name: "Quote",
      version_number: 1,
      current_version_id: plan.versionIds[1],
      version_status: "ready",
      content_type: "text/plain",
      original_name: "Plan-1.txt",
      has_text: true,
      form_id: null,
      stale: "newer_version",
      superseded_by_evidence_id: null,
    });
    expect(firstItem.size_bytes).toBe(new TextEncoder().encode("Plan version 1").byteLength);
    // A stale first version is shown with its number, and the file by its kind and size.
    expect(firstItem).toMatchObject({
      file_text: "Text, 14 bytes",
      version_text: "Version 1",
      superseded_sentence: null,
    });
    const boundAt = h.clock.now();
    h.clock.advance(60_000);
    const second = await h.run<Answer>("add-evidence", "reviewer", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: plan.versionIds[1],
      requirement_id: "budget",
    });
    const secondItem = second.evidence.find(
      (e) => e.document_id === plan.documentId && e.version_number === 2,
    ) as EvidenceItem;
    // Replaced by a bound newer version, it is superseded and no longer stale.
    expect(second.evidence.find((e) => e.id === firstItem.id)).toMatchObject({
      stale: null,
      stale_sentence: null,
      superseded_by_evidence_id: secondItem.id,
    });
    expect(secondItem).toMatchObject({
      stale: null,
      superseded_by_evidence_id: null,
      version_text: "Version 2, replaces version 1",
    });
    expect(second.evidence.find((e) => e.id === firstItem.id)?.superseded_sentence).toBe(
      "Plan was replaced by a newer version.",
    );
    // As of before the second binding, nothing had superseded the first yet.
    const earlier = await getCase("requester", { as_of: boundAt.toISOString() });
    expect(earlier.evidence.find((e) => e.id === firstItem.id)).toMatchObject({
      stale: "newer_version",
      superseded_by_evidence_id: null,
    });
    expect(earlier.evidence.some((e) => e.id === secondItem.id)).toBe(false);

    // A Version from a source that changed there after it was fetched.
    h.ports.source.files.memo = {
      name: "memo.txt",
      bytes: new TextEncoder().encode("Memo"),
      contentType: "text/plain",
    };
    const memo = await h.run<{ id: string }>("create-document", "requester", {
      project_id: projectId,
      document_type_slug: "justification",
      name: "Memo",
    });
    const listed = await h.run<{ items: { id: string; version?: string }[] }>(
      "list-source-items",
      "requester",
      { provider: "memory" },
    );
    const imported = await h.run<{ id: string }>("import-source-item", "requester", {
      document_id: memo.id,
      provider: "memory",
      item_id: "memo",
      version: listed.items.find((i) => i.id === "memo")?.version,
    });
    await h.drain();
    const bound = await h.run<Answer>("add-evidence", "requester", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: imported.id,
    });
    const memoItem = bound.evidence.find((e) => e.document_id === memo.id) as EvidenceItem;
    expect(memoItem.stale).toBeNull();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE document_versions SET source_changed_at = ${h.clock.now()} WHERE id = ${imported.id}`,
      ),
    );
    const listedEvidence = await h.run<Page<EvidenceItem>>("list-evidence", "requester", {
      project_id: projectId,
      case_id: caseId,
    });
    expect(listedEvidence.items.find((e) => e.id === memoItem.id)?.stale).toBe("source_changed");
    const one = await h.run<EvidenceItem>("get-evidence", "requester", {
      evidence_id: memoItem.id,
    });
    expect(one.stale).toBe("source_changed");
  });

  it("names no Document for a caller who cannot see it", async () => {
    const elsewhere = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
            VALUES (${elsewhere}, ${h.organization.organizationId}, 'Legal hold', ${`hold-${elsewhere.slice(-6)}`}, ${h.people.admin.id})`,
      ),
    );
    const hidden = await h.seedDocument({
      name: "Hold notice",
      typeSlug: "quote",
      projectId: elsewhere,
      by: "admin",
    });
    const bound = await h.run<Answer>("add-evidence", "admin", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: hidden.versionIds[0],
    });
    const item = bound.evidence.find((e) => e.document_id === hidden.documentId) as EvidenceItem;
    expect(item.document_name).toBe("Hold notice");
    const seen = await h.run<EvidenceItem>("get-evidence", "requester", { evidence_id: item.id });
    expect(seen).toMatchObject({
      id: item.id,
      kind: "document",
      document_id: null,
      document_name: null,
      document_type_slug: null,
      document_type_name: null,
      version_number: null,
      current_version_id: null,
      version_status: null,
      content_type: null,
      size_bytes: null,
      original_name: null,
      has_text: null,
      stale: null,
    });
    const listed = await getCase("requester");
    expect(listed.evidence.find((e) => e.id === item.id)?.document_name).toBeNull();
  });

  it("summarises each listed Case from the projections, a Requirement added by command and a Role pool included", async () => {
    await h.run("add-requirement", "admin", {
      project_id: projectId,
      case_id: caseId,
      reason: "Security review needed.",
      requirement: {
        id: "security",
        name: "Security review",
        kind: "review",
        dependsOn: ["documents"],
        satisfiedBy: { any: true },
        assignment: { role: "Legal" },
      },
    });
    await h.run("reassign", "admin", {
      project_id: projectId,
      case_id: caseId,
      requirement_id: "budget",
      assignee_actor_ids: [h.people.reviewer.id],
    });
    const listed = await h.run<Page<ListedCase>>("list-cases", "reviewer", {
      project_id: projectId,
    });
    const row = listed.items.find((c) => c.id === caseId) as ListedCase;
    expect(row.title).toBe("Laptops");
    expect(row.summary.active_stages).toEqual([{ id: "review", name: "Review" }]);
    expect(row.summary.open_requirements).toEqual([
      {
        id: "budget",
        name: "Budget review",
        due_at: expect.any(String),
        due_text: expect.stringMatching(/^Due \d{1,2} [A-Z][a-z]+ \d{4}$/),
        overdue: false,
        waiting_on_actor_ids: [h.people.reviewer.id],
        waiting_on_role: null,
        waiting_on_you: true,
        waiting_on: "waiting on you",
        due_short: expect.stringMatching(/^\d{1,2} [A-Z][a-z]{2}( \d{4})?$/),
        waiting_on_short: "You",
        no_one_able: false,
        no_one_able_reason: null,
      },
      {
        id: "legal",
        name: "Legal review",
        // Five business days, every day one before the Organization confirms a calendar.
        due_at: expect.any(String),
        due_text: expect.stringMatching(/^Due \d{1,2} [A-Z][a-z]+ \d{4}$/),
        overdue: false,
        waiting_on_actor_ids: [],
        waiting_on_role: "Legal",
        waiting_on_you: true,
        waiting_on: "waiting on you or anyone else with the Legal role",
        due_short: expect.stringMatching(/^\d{1,2} [A-Z][a-z]{2}( \d{4})?$/),
        waiting_on_short: "You or the Legal role",
        no_one_able: false,
        no_one_able_reason: null,
      },
      {
        id: "security",
        name: "Security review",
        due_at: null,
        due_text: null,
        due_short: null,
        overdue: false,
        waiting_on_actor_ids: [],
        waiting_on_role: "Legal",
        waiting_on_you: true,
        waiting_on: "waiting on you or anyone else with the Legal role",
        waiting_on_short: "You or the Legal role",
        no_one_able: false,
        no_one_able_reason: null,
      },
    ]);
    // A pool of a Role the reader holds waits on them, as the inbox decides it; one that bars
    // them, or whose Role they do not hold, does not.
    const rowFor = async (person: Parameters<Harness["run"]>[1]) =>
      (
        await h.run<Page<ListedCase>>("list-cases", person, { project_id: projectId, limit: 200 })
      ).items.find((c) => c.id === caseId) as ListedCase;
    const waitsOn = (row: ListedCase) =>
      Object.fromEntries(row.summary.open_requirements.map((r) => [r.id, r.waiting_on_you]));
    expect(waitsOn(await rowFor("approver"))).toEqual({
      budget: false,
      legal: false,
      security: false,
    });
    // Named for another reader as the case page names them, from one read of the page's Actors.
    expect((await rowFor("approver")).summary.open_requirements.map((r) => r.waiting_on)).toEqual([
      "waiting on Rowan Reviewer",
      "waiting on anyone with the Legal role",
      "waiting on anyone with the Legal role",
    ]);
    const legalPool = sql`FROM case_requirements cr WHERE cr.id = a.case_requirement_id AND a.case_id = ${caseId}
           AND cr.requirement_id = 'legal' AND a.status = 'open'`;
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE assignments a SET barred_actor_ids = array_append(a.barred_actor_ids, ${h.people.reviewer.id}::uuid) ${legalPool}`,
      ),
    );
    expect(waitsOn(await rowFor("reviewer"))).toEqual({
      budget: true,
      legal: false,
      security: true,
    });
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE assignments a SET barred_actor_ids = array_remove(a.barred_actor_ids, ${h.people.reviewer.id}::uuid) ${legalPool}`,
      ),
    );
    // `me` is the caller.
    const mine = await h.run<Counted<ListedCase>>("list-cases", "reviewer", {
      project_id: projectId,
      assignee_actor_id: "me",
    });
    expect(mine.items.map((c) => c.id)).toEqual([caseId]);
    expect(mine.total).toBe(1);
    // The count reads the same filters, those on the active Stage and reached Milestones too.
    for (const filter of [{ stage_id: "review" }, { milestone_id: "reviewed" }, {}]) {
      const found = await h.run<Counted<ListedCase>>("list-cases", "admin", {
        project_id: projectId,
        limit: 200,
        ...filter,
      });
      expect(found.total, JSON.stringify(filter)).toBe(found.items.length);
    }
    const theirs = await h.run<Page<ListedCase>>("list-cases", "approver", {
      project_id: projectId,
      assignee_actor_id: "me",
    });
    expect(theirs.items).toEqual([]);
  });

  it("searches by a case's number or by text in its title, whatever its case, with the count", async () => {
    const mark = `Zq${uuidv7().slice(-6)}`;
    const first = await h.startPurchase({ amount: "10", vendor: `${mark} Northwind` });
    const second = await h.startPurchase({
      amount: "10",
      item: `Tailspin ${mark.toLowerCase()}`,
      vendor: `Tailspin ${mark.toLowerCase()}`,
      reason: `${mark}reason`,
    });
    const found = (q: string, filters: Record<string, unknown> = {}) =>
      h.run<Counted<ListedCase>>("list-cases", "admin", { project_id: projectId, q, ...filters });
    const both = await found(mark.toUpperCase());
    expect(both.items.map((c) => c.id).sort()).toEqual([first.case.id, second.case.id].sort());
    expect(both.total).toBe(2);
    const byNumber = await found(String(first.case.number));
    expect(byNumber.items.map((c) => c.id)).toEqual([first.case.id]);
    expect(byNumber.total).toBe(1);
    // Its words in any order find it too, as OfRecord's own search finds a closed case (A7).
    expect((await found(`${mark.toLowerCase()} tailspin`)).items.map((c) => c.id)).toEqual([
      second.case.id,
    ]);
    // A search composes with every filter, and reads the title alone.
    expect((await found(mark, { final_state: "approved" })).total).toBe(0);
    expect((await found(`${mark}reason`)).total).toBe(0);
    // A wildcard typed is a character to find.
    for (const q of ["%", "_", "\\"]) expect((await found(q)).total, q).toBe(0);
    for (const q of ["", "x".repeat(101)]) {
      await expect(found(q)).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    }
  });

  it("retitles every case of a renamed record, the ended one too", async () => {
    const was = `Zw${uuidv7().slice(-6)}`;
    const mark = `Zr${uuidv7().slice(-6)}`;
    const open = await h.startPurchase({ amount: "10", vendor: `${was} Fabrikam` });
    const ended = await h.startPurchase({ amount: "10", vendor: `${was} Fabrikam` });
    await h.run("close-case", "admin", {
      project_id: projectId,
      case_id: ended.case.id,
      reason: "Withdrawn.",
    });
    const updatedAt = async () =>
      (
        await h.sql("admin", (tx) =>
          rows<{ updated_at: Date }>(
            tx,
            sql`SELECT updated_at FROM cases WHERE id = ${ended.case.id}`,
          ),
        )
      )[0]?.updated_at.getTime();
    const before = await updatedAt();
    for (const c of [open, ended]) {
      await h.run("update-record", "admin", {
        record_id: c.case.record_id,
        values: { item: `${mark} Renamed` },
      });
    }
    await h.drain();
    const found = (q: string) =>
      h.run<Counted<ListedCase>>("list-cases", "admin", { project_id: projectId, q });
    const renamed = await found(mark);
    expect(renamed.items.map((c) => [c.id, c.title]).sort()).toEqual(
      [
        [open.case.id, `${mark} Renamed`],
        [ended.case.id, `${mark} Renamed`],
      ].sort(),
    );
    expect((await found(was)).total).toBe(0);
    const retitled = await updatedAt();
    expect(retitled).not.toBe(before);
    // A change that leaves the title as it was leaves the case as it was.
    await h.run("update-record", "admin", {
      record_id: ended.case.record_id,
      values: { amount: { amount: "20", currency: "USD" } },
    });
    await h.drain();
    expect(await updatedAt()).toBe(retitled);
  });

  it("searches the stored title without reading each record", async () => {
    const plan = await h.sql("admin", (tx) =>
      rows<{ "QUERY PLAN": unknown }>(
        tx,
        sql`EXPLAIN (FORMAT JSON) SELECT c.id FROM cases c WHERE ${caseTitleSearch("north")}`,
      ),
    );
    const text = JSON.stringify(plan);
    expect(text).toContain("title ~~*");
    // Building each title per row ran a subquery over the record's values for every case.
    expect(text).not.toMatch(/SubPlan|attribute_values/);
  });

  it("counts each group on the first page of a grouped list, in group order", async () => {
    const list = (input: Record<string, unknown>) =>
      h.run<Grouped>("list-cases", "admin", { project_id: projectId, ...input });
    const names: Record<string, string> = {
      active: "Active",
      approved: "Approved",
      closed: "Closed",
      rejected: "Rejected",
    };
    const keyOf = {
      process: (c: ListedCase) => ({ key: c.process_id, name: c.process_name }),
      final_state: (c: ListedCase) => {
        const key = c.final_state ?? "active";
        return { key, name: names[key] as string };
      },
    };
    for (const group of ["process", "final_state"] as const) {
      const all = await list({ group, limit: 200 });
      const expected: { key: string; name: string; total: number; shared: number }[] = [];
      for (const c of all.items) {
        const { key, name } = keyOf[group](c);
        const last = expected.at(-1);
        if (last?.key === key) last.total++;
        else expected.push({ key, name, total: 1, shared: 0 });
      }
      expect(all.group_totals, group).toEqual(expected);
      expect(all.total).toBe(all.items.length);
      const firstPage = await list({ group, limit: 1 });
      expect(firstPage.group_totals).toEqual(expected);
      const next = await list({ group, limit: 1, cursor: firstPage.next_cursor });
      expect([next.total, next.group_totals]).toEqual([null, null]);
    }
    expect((await list({})).group_totals).toBeNull();
  });

  it("says what each assignment asks of the reader, the case's lead facts, when it opened and is due, with how many match", async () => {
    type Listed = {
      requirement_id: string;
      ask: string | null;
      facts: { label: string; text: string }[];
      since: string;
      due_sentence: string | null;
    };
    const all = await h.run<Counted<Listed>>("list-assignments", "reviewer", {
      mine: true,
      case_id: caseId,
    });
    const detail = await getCase("reviewer");
    const { requirements } = detail.evaluation;
    const entries = await h.run<{ items: { occurred_at: string }[] }>(
      "get-case-history",
      "reviewer",
      { project_id: projectId, case_id: caseId, limit: 200 },
    );
    expect(all.items.map((a) => a.requirement_id).sort()).toEqual(["budget", "legal", "security"]);
    for (const a of all.items) {
      const evaluated = requirements.find((r) => r.id === a.requirement_id);
      expect(a.ask).toBe(`Decide on ${evaluated?.name}.`);
      expect(a.due_sentence).toBe(evaluated?.dueSentence);
      // The facts as the case page names them, the first two.
      expect(a.facts).toEqual(detail.facts.slice(0, 2).map(({ label, text }) => ({ label, text })));
      expect(a.facts).toHaveLength(2);
      // Opened at the instant of the entry that created it, as a read as of an instant counts it.
      expect(entries.items.map((e) => e.occurred_at)).toContain(a.since);
    }
    expect(all.items.find((a) => a.requirement_id === "budget")?.due_sentence).toMatch(
      /^It is due on /,
    );
    const first = await h.run<Counted<unknown>>("list-assignments", "reviewer", {
      mine: true,
      case_id: caseId,
      limit: 1,
    });
    expect(first.items).toHaveLength(1);
    expect(first.total).toBe(3);
    // The next page is read by cursor, which counts nothing.
    const next = await h.run<Counted<unknown>>("list-assignments", "reviewer", {
      mine: true,
      case_id: caseId,
      limit: 1,
      cursor: first.next_cursor,
    });
    expect(next.items).toHaveLength(1);
    expect(next.total).toBeNull();
    // A page is at most 25, since each case on it is read whole.
    await expect(
      h.run("list-assignments", "reviewer", { mine: true, limit: 26 }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("pages by last change across rows with equal instants, each row once, and refuses a cursor from another sort", async () => {
    for (const vendor of ["Alpha", "Beta", "Gamma", "Delta"])
      await h.startPurchase({ amount: "10", vendor });
    // One statement changes every Case of the Project, so they share one `updated_at`.
    await h.sql("admin", (tx) =>
      tx.execute(sql`UPDATE cases SET final_state = final_state WHERE project_id = ${projectId}`),
    );
    const instants = await h.sql("admin", (tx) =>
      rows<{ n: number }>(
        tx,
        sql`SELECT count(DISTINCT updated_at)::int AS n FROM cases WHERE project_id = ${projectId}`,
      ),
    );
    expect(instants[0]?.n).toBe(1);
    const all = await h.run<Page<ListedCase>>("list-cases", "admin", {
      project_id: projectId,
      limit: 200,
    });
    const pages = await h.runAll<Counted<ListedCase>>("list-cases", "admin", {
      project_id: projectId,
      sort: "updated",
      direction: "desc",
      limit: 2,
    });
    expect(pages.map((p) => p.total)).toEqual(pages.map((_, i) => (i ? null : all.items.length)));
    const firstCursor = pages[0]?.next_cursor;
    const seen = pages.flatMap((p) => p.items.map((c) => c.id));
    expect(seen).toHaveLength(all.items.length);
    expect(new Set(seen)).toEqual(new Set(all.items.map((c) => c.id)));
    // Equal instants fall back to the id, descending.
    expect(seen).toEqual([...seen].sort().reverse());
    const byNumber = await h.run<Page<ListedCase>>("list-cases", "admin", {
      project_id: projectId,
      direction: "desc",
      limit: 200,
    });
    expect(byNumber.items.map((c) => c.number)).toEqual(
      all.items.map((c) => c.number).sort((a, b) => b - a),
    );
    for (const other of [{ sort: "created" }, { sort: "updated", direction: "asc" }]) {
      await expect(
        h.run("list-cases", "admin", { project_id: projectId, cursor: firstCursor, ...other }),
      ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    }
    await expect(
      h.run("list-cases", "admin", { project_id: projectId, cursor: "bm90IGEgY3Vyc29y" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    // An id the database cannot read as one is a request that is not valid, not a failure.
    await expect(
      h.run("list-cases", "admin", { project_id: projectId, process_id: "not-an-id" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("lists mine as one query: Assignments naming me and pools of my Roles, past five hundred rows and for a Requirement added by command", async () => {
    const budgetRow = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM case_requirements WHERE case_id = ${caseId} AND requirement_id = 'budget'`,
      ),
    );
    // Five hundred and one open Assignments that are not the reviewer's, older than a pool one.
    const others = Array.from({ length: 501 }, () => uuidv7());
    const pool = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO assignments (id, organization_id, project_id, case_id, case_requirement_id, assignee_actor_id, assignee_role, status, created_by_actor_id)
            SELECT x.id, ${h.organization.organizationId}, ${projectId}, ${caseId}, ${budgetRow[0]?.id}, ${h.people.approver.id}, NULL, 'open', ${h.people.admin.id}
              FROM unnest(${uuidArray(others)}) AS x(id)`,
      ),
    );
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO assignments (id, organization_id, project_id, case_id, case_requirement_id, assignee_actor_id, assignee_role, status, created_by_actor_id)
            VALUES (${pool}, ${h.organization.organizationId}, ${projectId}, ${caseId}, ${budgetRow[0]?.id}, NULL, 'Finance', 'open', ${h.people.admin.id})`,
      ),
    );
    const mine = (
      await h.runAll<Page<Detail["assignments"][number]>>("list-assignments", "reviewer", {
        mine: true,
      })
    ).flatMap((p) => p.items);
    const ids = mine.map((a) => a.id);
    expect(ids).toContain(pool);
    expect(ids.some((id) => others.includes(id))).toBe(false);
    expect(mine.find((a) => a.requirement_id === "security")).toMatchObject({
      requirement_name: "Security review",
      requirement_kind: "review",
      assignee_role: "Legal",
      case_title: "Laptops",
    });
    expect(mine.find((a) => a.id === pool)).toMatchObject({
      requirement_name: "Budget review",
      assignee_role: "Finance",
    });
    // The approver holds no Finance or Legal: none of those pools is theirs, but their own rows are.
    const theirs = await h.run<Page<{ id: string }>>("list-assignments", "approver", {
      mine: true,
    });
    expect(theirs.items.some((a) => a.id === pool)).toBe(false);
    expect(theirs.items.filter((a) => others.includes(a.id))).toHaveLength(25);
    // The rows added above are not what the Case projects; a repair closes them again.
    await h.inContext("admin", (ctx) =>
      repairProjections(
        ctx,
        {
          organizationId: h.organization.organizationId,
          actorId: h.people.admin.id,
          now: h.clock.now(),
        },
        caseId,
      ),
    );
  }, 120_000);

  it("gives an open pool Assignment written without its Role the Role its policy names", async () => {
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE assignments SET assignee_role = NULL WHERE case_id = ${caseId} AND status = 'open' AND assignee_actor_id IS NULL`,
      ),
    );
    await applyMigration(h, "0042_pool_roles.sql");
    const roles = await h.sql("admin", (tx) =>
      rows<{ assignee_role: string | null }>(
        tx,
        sql`SELECT assignee_role FROM assignments WHERE case_id = ${caseId} AND status = 'open' AND assignee_actor_id IS NULL ORDER BY id`,
      ),
    );
    expect(roles.map((r) => r.assignee_role)).toEqual(["Legal", "Legal"]);
    const after = await h.sql("admin", (tx) =>
      projectionReport(tx, { caseId, now: h.clock.now() }),
    );
    expect(isClean(after), JSON.stringify(after)).toBe(true);
  });

  // Last, since it saves a version every later start would run under.
  it("names the version a case runs under, as of an instant the one in force then, and lists a version's cases", async () => {
    const started = await h.startPurchase({ amount: "1000", vendor: "Pens", reason: "Pens" });
    const { process_id, process_version_id: v1 } = started.case;
    expect(started.process_version_number).toBe(1);
    const { current_version } = await h.run<{
      current_version: {
        definition: { requirements: unknown[]; milestones: { id: string; requires: string[] }[] };
      };
    }>("get-process", "admin", { project_id: projectId, process_id });
    const v2 = await h.run<{ id: string }>("save-process-version", "admin", {
      project_id: projectId,
      process_id,
      definition: {
        ...current_version.definition,
        requirements: [
          ...current_version.definition.requirements,
          {
            id: "inventory",
            name: "Inventory check",
            kind: "review",
            satisfiedBy: { any: true },
            assignment: { role: "Finance" },
          },
        ],
        milestones: current_version.definition.milestones.map((m) =>
          m.id === "reviewed" ? { ...m, requires: [...m.requires, "inventory"] } : m,
        ),
      },
    });
    const listed = async (versionId: string) =>
      (
        await h.run<Counted<ListedCase>>("list-cases", "admin", {
          project_id: projectId,
          process_version_id: versionId,
          limit: 50,
        })
      ).items.map((c) => c.id);
    expect(await listed(v1)).toContain(started.case.id);
    expect(await listed(v2.id)).toEqual([]);
    h.clock.advance(60_000);
    const before = h.clock.now();
    h.clock.advance(60_000);
    const migrated = await h.run<Answer>("migrate-case", "admin", {
      project_id: projectId,
      case_id: started.case.id,
      process_version_id: v2.id,
    });
    expect(migrated.process_version_number).toBe(2);
    const read = (extra: Record<string, unknown> = {}) =>
      h.run<Answer>("get-case", "admin", {
        project_id: projectId,
        case_id: started.case.id,
        ...extra,
      });
    expect((await read()).process_version_number).toBe(2);
    expect((await read({ as_of: before.toISOString() })).process_version_number).toBe(1);
    expect(await listed(v1)).not.toContain(started.case.id);
    expect(await listed(v2.id)).toEqual([started.case.id]);
  });
});
