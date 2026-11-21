import { uuidv7 } from "@ofrecord/db/ids";
import { HistoryEntryPublic } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { timelineSentences } from "../audit-package/html.ts";
import { rows } from "../session/index.ts";
import { type AuditScenario, auditScenario, unresolvedIds } from "../testing/audit-scenario.ts";
import { createHarness, type Harness, hasDatabase, inlineReview } from "../testing/harness.ts";
import { loadCase } from "./load-state.ts";

/**
 * The shared reads as of an instant (docs/api-surface.md, `as_of`): what the Audit package reads is
 * what the API answers, and nothing recorded or changed later shows.
 */
type Entry = HistoryEntryPublic;

const MINUTE = 60_000;

describe.skipIf(!hasDatabase())("reads as of an instant", () => {
  let h: Harness;
  let s: AuditScenario;

  beforeAll(async () => {
    h = await createHarness();
    s = await auditScenario(h);
  });
  afterAll(async () => {
    await h?.close();
  });

  const bundleAt = (caseId: string, asOf: Date) =>
    h.sql("admin", (tx) => buildBundle(tx, { caseId, projectId: s.projectId, asOf }));
  const history = (asOf?: Date) =>
    h.run<{ items: Entry[] }>("get-case-history", "reviewer", {
      project_id: s.projectId,
      case_id: s.caseId,
      limit: 200,
      ...(asOf ? { as_of: asOf.toISOString() } : {}),
    });

  it("names each history entry by the version in force, and the event payload is the same entry", async () => {
    const { items } = await history();
    expect(items).toHaveLength(11);
    const added = items.find((e) => e.command === "add_requirement");
    expect(added).toMatchObject({
      requirement_id: "security",
      requirement_name: "Security review",
      open_requirements_after: ["Approval", "Budget review", "Legal review", "Security review"],
    });
    expect(items[0]?.requirement_name).toBeNull();
    expect(items.at(-1)?.milestone_names_after).toEqual(["Reviewed", "Approved"]);
    const payloads = await h.sql("admin", (tx) =>
      rows<{ payload: unknown }>(
        tx,
        sql`SELECT payload FROM events WHERE type = 'case.command_applied' AND case_id = ${s.caseId} ORDER BY id`,
      ),
    );
    // The payload names everyone, as a read as of an instant does; the live read calls its reader you.
    const everyone = await history(new Date(items.at(-1)?.occurred_at ?? 0));
    expect(payloads.map((p) => HistoryEntryPublic.parse(p.payload))).toEqual(everyone.items);
    expect(items.map(({ sentence: _, ...e }) => e)).toEqual(
      everyone.items.map(({ sentence: _, ...e }) => e),
    );
    const reviewed = items.find(
      (e) => e.command === "decide" && e.requirement_name === "Legal review",
    );
    expect(reviewed?.sentence).toBe("You chose Approve on Legal review through the API.");
    // One implementation: the read names each entry as the Audit package's timeline does.
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, { caseId: s.caseId, projectId: s.projectId, asOf: s.at.approved }),
    );
    const timeline = timelineSentences(bundle);
    expect(everyone.items.map((e) => e.sentence)).toEqual(
      everyone.items.map((e) => timeline.get(e.id)?.sentence),
    );
  });

  it("cuts get-case-history and get-case at the instant, with the case, assignments, and decisions as they stood", async () => {
    const then = await history(s.at.requirementAdded);
    expect(then.items.map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5]);
    const read = await h.run<{
      case: {
        version: number;
        final_state: string | null;
        ended_at: string | null;
        updated_at: string;
      };
      evaluation: { requirements: { id: string; status: string }[] };
      assignments: {
        requirement_id: string;
        status: string;
        completed_by_history_id: string | null;
      }[];
      decisions: { requirement_id: string }[];
      evidence: { id: string }[];
    }>("get-case", "reviewer", {
      project_id: s.projectId,
      case_id: s.caseId,
      as_of: s.at.requirementAdded.toISOString(),
    });
    expect(read.case).toMatchObject({ version: 5, final_state: null, ended_at: null });
    expect(read.case.updated_at).toBe(s.at.requirementAdded.toISOString());
    expect(read.decisions.map((d) => d.requirement_id)).toEqual(["documents"]);
    expect(read.evidence).toHaveLength(3);
    expect(read.evaluation.requirements.find((r) => r.id === "security")?.status).toBe("open");
    expect(read.assignments.map((a) => a.requirement_id).sort()).toEqual([
      "budget",
      "legal",
      "security",
    ]);
    expect(
      read.assignments.every((a) => a.status === "open" && a.completed_by_history_id === null),
    ).toBe(true);
    const now = await h.run<{
      case: { version: number; final_state: string | null };
      assignments: unknown[];
    }>("get-case", "reviewer", { project_id: s.projectId, case_id: s.caseId });
    expect(now.case).toMatchObject({ version: 11, final_state: "approved" });
    expect(now.assignments).toEqual([]);
  });

  it("names a decider as the decision recorded them on a read as of an instant, as the Audit package does", async () => {
    type Decided = { id: string; actor_id: string; sentence: string };
    const read = () =>
      h.run<{ decisions: Decided[] }>("get-case", "admin", {
        project_id: s.projectId,
        case_id: s.caseId,
        as_of: s.at.approved.toISOString(),
      });
    const before = await read();
    const renamed = before.decisions[0] as Decided;
    const restore = await h.updateActor(renamed.actor_id, { display_name: "Someone Renamed" });
    try {
      const after = await read();
      expect(after.decisions.map((d) => d.sentence)).toEqual(
        before.decisions.map((d) => d.sentence),
      );
      expect(after.decisions.some((d) => d.sentence.includes("Renamed"))).toBe(false);
      // A read now names the Actor as they are called today.
      const now = await h.run<{ decisions: Decided[] }>("get-case", "admin", {
        project_id: s.projectId,
        case_id: s.caseId,
      });
      expect(now.decisions.some((d) => d.sentence.includes("Renamed"))).toBe(true);
    } finally {
      await restore();
    }
  });

  it("reads comments and replies as they stood, a later deletion undone and a later post left out", async () => {
    const top = await h.run<{ items: { id: string; body: string; deleted_at: string | null }[] }>(
      "list-comments",
      "reviewer",
      { case_id: s.caseId, as_of: s.at.commented.toISOString() },
    );
    expect(top.items.map((c) => c.body)).toEqual(["Delivery is expected next month."]);
    const parent = top.items[0]?.id as string;
    const replies = (asOf: Date) =>
      h.run<{ items: { body: string; deleted_at: string | null }[] }>(
        "list-comment-replies",
        "reviewer",
        { comment_id: parent, as_of: asOf.toISOString() },
      );
    expect((await replies(s.at.commented)).items.map((c) => c.deleted_at)).toEqual([null]);
    expect((await replies(s.at.replyDeleted)).items[0]?.deleted_at).toBe(
      s.at.replyDeleted.toISOString(),
    );
    expect((await replies(s.at.reviewed)).items).toEqual([]);
    const before = await h.run<{ items: unknown[] }>("list-comments", "reviewer", {
      case_id: s.caseId,
      as_of: s.at.reviewed.toISOString(),
    });
    expect(before.items).toEqual([]);
  });

  it("titles a case by the text of the attribute created first, as it stood at the instant", async () => {
    const started = await h.startPurchase({ amount: "500", vendor: "Sentinel Before" });
    const recordId = started.case.record_id;
    const [record] = await h.sql("admin", (tx) =>
      rows<{ object_id: string }>(tx, sql`SELECT object_id FROM records WHERE id = ${recordId}`),
    );
    await h.run("create-attribute", "admin", {
      object_id: record?.object_id,
      name: "Nickname",
      slug: "nickname",
      type: "text",
    });
    const title = async (asOf?: Date) =>
      (
        await h.run<{ title: string }>("get-case", "reviewer", {
          project_id: s.projectId,
          case_id: started.case.id,
          ...(asOf ? { as_of: asOf.toISOString() } : {}),
        })
      ).title;
    // A text value set later, of an attribute created later, does not take the name.
    await h.run("update-record", "admin", {
      record_id: recordId,
      values: { nickname: "Sentinel Nick" },
    });
    expect(await title()).toBe("Sentinel Before");
    h.clock.advance(60_000);
    const between = h.clock.now();
    h.clock.advance(60_000);
    await h.run("update-record", "admin", {
      record_id: recordId,
      values: { item: "Sentinel After" },
    });
    await h.drain();
    expect(await title()).toBe("Sentinel After");
    expect(await title(between)).toBe("Sentinel Before");
  });

  it("asks a Role pool by the grants in force at the instant, as the package's requirements read", async () => {
    const started = await h.startPurchase({ amount: "500", vendor: "Pooled" });
    const fern = (await h.addMember("fern", "Fern Finance", "Finance")).actor.id;
    h.clock.advance(60_000);
    const before = h.clock.now();
    h.clock.advance(60_000);
    const [grant] = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT rg.id FROM role_grants rg JOIN members m ON m.id = rg.member_id WHERE m.actor_id = ${fern}`,
      ),
    );
    await h.run("revoke-role", "admin", { role_grant_id: grant?.id });
    const askedAt = async (asOf: Date) =>
      (
        await h.sql("admin", (tx) =>
          loadCase({ tx, now: asOf }, { caseId: started.case.id, projectId: s.projectId, asOf }),
        )
      ).state.eligibility.budget;
    expect(await askedAt(before)).toContain(fern);
    expect(await askedAt(h.clock.now())).not.toContain(fern);
  });

  it("finds no case as of an instant before it started, and the started case at its start", async () => {
    const started = await h.startPurchase({ amount: "500", vendor: "Sentinel Start" });
    const [row] = await h.sql("admin", (tx) =>
      rows<{ started_at: Date }>(
        tx,
        sql`SELECT started_at FROM cases WHERE id = ${started.case.id}`,
      ),
    );
    const at = (ms: number) =>
      h.run<{ title: string; case: { version: number }; facts: { slug: string }[] }>(
        "get-case",
        "reviewer",
        {
          project_id: s.projectId,
          case_id: started.case.id,
          as_of: new Date((row?.started_at.getTime() ?? 0) + ms).toISOString(),
        },
      );
    await expect(at(-1)).rejects.toMatchObject({
      code: "not_found",
      message: "That case was not found.",
    });
    const atStart = await at(0);
    expect(atStart.case.version).toBe(1);
    expect(atStart.title).toBe("Sentinel Start");
    expect(atStart.facts.map((f) => f.slug)).toContain("amount");
  });

  it("names an amount exactly in a case's history sentence, whatever decimal places it shows (I18-2)", async () => {
    const processId = (
      await h.run<{ case: { process_id: string } }>("get-case", "admin", {
        project_id: s.projectId,
        case_id: s.caseId,
      })
    ).case.process_id;
    await h.run("create-attribute", "admin", {
      process_id: processId,
      name: "Fee",
      slug: "fee",
      type: "currency",
      config: { currency: "USD", decimal_places: 0 },
    });
    const started = await h.startPurchase({ amount: "500", vendor: "Fee Co" });
    await h.run("set-fact", "requester", {
      project_id: s.projectId,
      case_id: started.case.id,
      attribute: "fee",
      value: { amount: "1250.50", currency: "USD" },
    });
    const told = await h.run<{ items: { sentence: string }[] }>("get-case-history", "admin", {
      project_id: s.projectId,
      case_id: started.case.id,
    });
    expect(told.items.map((e) => e.sentence)).toContainEqual(
      expect.stringContaining("set Fee to 1,250.50 USD"),
    );
  });

  it("includes a case's own values in the record's history and reads a later close as still active", async () => {
    const processId = (
      await h.run<{ case: { process_id: string; record_id: string } }>("get-case", "admin", {
        project_id: s.projectId,
        case_id: s.caseId,
      })
    ).case.process_id;
    await h.run("create-attribute", "admin", {
      process_id: processId,
      name: "Priority",
      slug: "priority",
      type: "select",
      config: {
        options: [
          { id: "high", label: "High" },
          { id: "low", label: "Low" },
        ],
      },
    });
    const started = await h.startPurchase({ amount: "500", vendor: "Paper Co" });
    const caseId = started.case.id;
    h.clock.advance(60_000);
    await h.run("set-fact", "requester", {
      project_id: s.projectId,
      case_id: caseId,
      attribute: "priority",
      value: { option_id: "high" },
    });
    h.clock.advance(60_000);
    const between = h.clock.now();
    h.clock.advance(60_000);
    await h.run("set-fact", "requester", {
      project_id: s.projectId,
      case_id: caseId,
      attribute: "priority",
      value: { option_id: "low" },
    });
    h.clock.advance(60_000);
    const read = (asOf?: Date) =>
      h.run<{
        items: {
          attribute: string;
          attribute_name: string;
          text: string;
          value: unknown;
          case_id: string | null;
          case_number: number | null;
          project_id: string | null;
          active_until: string | null;
        }[];
      }>("get-record-history", "reviewer", {
        record_id: started.case.record_id,
        limit: 200,
        ...(asOf ? { as_of: asOf.toISOString() } : {}),
      });
    const priority = (items: Awaited<ReturnType<typeof read>>["items"]) =>
      items
        .filter((v) => v.attribute === "priority")
        .map((v) => [v.value, v.case_id, v.active_until]);
    // Newest first, each named and read as text, with the case that held it.
    expect(priority((await read()).items)).toEqual([
      [{ option_id: "low" }, caseId, null],
      [{ option_id: "high" }, caseId, expect.any(String)],
    ]);
    const held = (await read()).items.find((v) => v.attribute === "priority");
    expect(held && [held.attribute_name, held.text, held.case_number, held.project_id]).toEqual([
      "Priority",
      "Low",
      started.case.number,
      s.projectId,
    ]);
    expect(priority((await read(between)).items)).toEqual([[{ option_id: "high" }, caseId, null]]);
    expect(
      (await read(between)).items
        .filter((v) => v.case_id === null)
        .map((v) => v.attribute)
        .sort(),
    ).toEqual(["amount", "item", "vendor"]);

    // The package names the fact's values by label and resolves every id it holds.
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, {
        caseId,
        projectId: s.projectId,
        asOf: h.clock.now(),
      }),
    );
    expect(unresolvedIds(bundle)).toEqual([]);
    const sentences = [...timelineSentences(bundle).values()].map((x) => x.sentence);
    expect(sentences).toContain("Riley Requester set Priority to High through the API.");
    expect(sentences).toContain("Riley Requester set Priority to Low through the API.");
  });

  it("lists open assignments and decisions now in the order a read as of now lists them", async () => {
    const c = await h.submittedPurchase();
    const target = { project_id: s.projectId, case_id: c.id };
    const open = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM assignments WHERE case_id = ${c.id} AND status = 'open' ORDER BY id`,
      ),
    );
    expect(open.length).toBeGreaterThan(1);
    const last = open.at(-1)?.id;
    // The last id opened first, as one minted on a host whose clock ran ahead would; `ofrecord_app`
    // may not write the column, so the owner does, under the Admin's session settings.
    await h.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('app.organization_id', ${h.organization.organizationId}, true),
                   set_config('app.actor_id', ${h.people.admin.id}, true)`,
      );
      await tx.execute(
        sql`UPDATE assignments SET created_at = (SELECT created_at FROM case_history WHERE case_id = ${c.id} AND sequence = 1)
             WHERE id = ${last}`,
      );
    });
    type Read = { assignments: { id: string }[]; decisions: { id: string }[] };
    const now = await h.run<Read>("get-case", "reviewer", target);
    const then = await h.run<Read>("get-case", "reviewer", {
      ...target,
      as_of: h.clock.now().toISOString(),
    });
    expect(now.assignments[0]?.id).toBe(last);
    expect(now.assignments.map((a) => a.id)).toEqual(then.assignments.map((a) => a.id));
    expect(now.decisions.map((d) => d.id)).toEqual(then.decisions.map((d) => d.id));
  });

  it("names a requirement added again under the same id by the spec in force at each entry", async () => {
    const c = await h.startPurchase({ amount: "10", vendor: "Contoso" });
    const target = { project_id: s.projectId, case_id: c.case.id };
    const add = (name: string) =>
      h.run("add-requirement", "admin", {
        ...target,
        reason: "A second look.",
        requirement: inlineReview("second-look", name, "Finance"),
      });
    await add("First look");
    await h.run("remove-requirement", "admin", {
      ...target,
      requirement_id: "second-look",
      reason: "Not needed.",
    });
    await add("Final look");
    const { items } = await h.run<{ items: Entry[] }>("get-case-history", "admin", target);
    const added = items.filter((e) => e.command === "add_requirement");
    expect(added.map((e) => e.requirement_name)).toEqual(["First look", "Final look"]);
    expect(added[0]?.sentence).toContain("First look");
    expect(added[1]?.sentence).toContain("Final look");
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
                requirement_statuses_before, requirement_statuses_after, milestones_before, milestones_after, stages_after, occurred_at, detail, created_by_actor_id)
              SELECT ${uuidv7()}, organization_id, project_id, case_id, process_version_id, ${sequence}, 'reevaluate', actor_id, actor_id, 'system', 'system',
                     requirement_statuses_after, requirement_statuses_after, milestones_after, milestones_after, stages_after, ${when},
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
});
