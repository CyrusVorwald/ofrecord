import type {
  AssignmentListItem,
  CaseDetail,
  HistoryEntryPublic,
  ProcessDefinition,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runInContext } from "../registry/context.ts";
import type { CallerContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import {
  applyMigration,
  asOwner,
  createHarness,
  type Harness,
  hasDatabase,
  isNotPermitted,
  refusedWith,
} from "../testing/harness.ts";
import { caseCommands, runCaseCommand } from "./command.ts";

/**
 * Vetoes, their override, and claim through the service (docs/case-model.md, Commands): Legal
 * review takes a veto, the Admin holds `project.override`, and a second Legal member shares its pool
 * with the reviewer.
 */
describe.skipIf(!hasDatabase())("vetoes, override, and claim", () => {
  let h: Harness;
  let projectId: string;
  let lee: CallerContext;

  const legalOf = async (caseId: string) =>
    (
      await h.run<CaseDetail>("get-case", "admin", { project_id: projectId, case_id: caseId })
    ).evaluation.requirements.find((r) => r.id === "legal");
  const sentences = async (caseId: string) =>
    (
      await h.run<{ items: HistoryEntryPublic[] }>("get-case-history", "admin", {
        project_id: projectId,
        case_id: caseId,
        limit: 100,
      })
    ).items.map((e) => e.sentence);
  const vetoed = async (vendor: string) => {
    const c = await h.submittedPurchase({ vendor });
    await h.decide("reviewer", c.id, "legal", "Veto", { rationale: "The indemnity is missing." });
    return c;
  };
  const override = { requirement_id: "legal", reason: "Covered by the master agreement." };
  const noticesOf = (caseId: string) =>
    h.sql("system", (tx) =>
      rows<{ kind: string; actor_id: string }>(
        tx,
        sql`SELECT kind, actor_id FROM notifications WHERE case_id = ${caseId} ORDER BY id`,
      ),
    );

  beforeAll(async () => {
    h = await createHarness();
    const purchase = await h.installPurchaseRequest();
    ({ projectId } = purchase);
    const { current_version } = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: purchase.processId },
    );
    const { definition } = current_version;
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: purchase.processId,
      definition: {
        ...definition,
        requirements: definition.requirements.map((r) =>
          r.id === "legal"
            ? {
                ...r,
                outcomes: [
                  { name: "Approve", effect: "satisfies" },
                  { name: "Veto", effect: "vetoes" },
                ],
              }
            : r,
        ),
      },
    });
    lee = await h.addMember("lee", "Lee Legal", "Legal");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("override-veto by an API token answers 403, and a person with project.override sets the veto aside with a reason", async () => {
    const c = await vetoed("Token");
    expect((await legalOf(c.id))?.status).toBe("vetoed");
    const token = h.caller("admin", {
      actor: { id: h.people.admin.id, kind: "api_token", displayName: "Token" },
    });
    const input = { project_id: projectId, case_id: c.id, ...override };
    await expect(h.run("override-veto", token, input)).rejects.toSatisfy(isNotPermitted);
    await expect(h.run("override-veto", "approver", input)).rejects.toSatisfy(
      refusedWith("not-permitted"),
    );
    const preview = await h.run<{ confirmation: string }>("override-veto", "admin", input, {
      dryRun: true,
    });
    expect(preview.confirmation).toBe(
      "Overriding the veto on Legal review returns Legal review to open. Waiting on Rowan Reviewer for Budget review and on Rowan Reviewer or Lee Legal for Legal review. Reason: Covered by the master agreement.",
    );
    h.clock.advance(60_000);
    const vetoedAt = h.clock.now().toISOString();
    h.clock.advance(60_000);
    const done = await h.run<CaseDetail & { history_id: string }>("override-veto", "admin", input);
    expect(done.evaluation.requirements.find((r) => r.id === "legal")?.status).toBe("open");
    // Read as of the veto, the case shows it in force.
    const asOf = await h.run<CaseDetail>("get-case", "admin", {
      project_id: projectId,
      case_id: c.id,
      as_of: vetoedAt,
    });
    expect(asOf.evaluation.requirements.find((r) => r.id === "legal")?.status).toBe("vetoed");
    expect((await sentences(c.id)).at(-1)).toBe(
      "You overrode the veto on Legal review through the API: Covered by the master agreement.",
    );
    const events = await h.sql("admin", (tx) =>
      rows<{ payload: { requirement_id: string; from: string; to: string } }>(
        tx,
        sql`SELECT payload FROM events WHERE type = 'case.requirement_changed' AND case_id = ${c.id} ORDER BY sequence DESC LIMIT 1`,
      ),
    );
    expect(events[0]?.payload).toEqual({ requirement_id: "legal", from: "vetoed", to: "open" });
    const decisions = await h.sql("admin", (tx) =>
      rows<{ effect: string; superseded: boolean }>(
        tx,
        sql`SELECT effect, superseded_by_history_id IS NOT NULL AS superseded FROM decisions
             WHERE case_id = ${c.id} AND effect = 'vetoes'`,
      ),
    );
    expect(decisions).toEqual([{ effect: "vetoes", superseded: true }]);
  });

  it("the engine refuses override-veto by the System", async () => {
    const c = await vetoed("System");
    const system = h.caller("admin", {
      actor: { id: h.organization.systemActorId, kind: "system", displayName: "System" },
      session: {
        organizationId: h.organization.organizationId,
        actorId: h.organization.systemActorId,
      },
    });
    const attempt = runInContext(
      h.deps,
      system,
      { auditSubject: { kind: "operation", detail: {} } },
      (ctx) =>
        runCaseCommand(ctx, caseCommands["override-veto"], {
          projectId,
          caseId: c.id,
          body: override,
        }),
    );
    await expect(attempt).rejects.toSatisfy(refusedWith("not-a-person"));
    expect((await legalOf(c.id))?.status).toBe("vetoed");
  });

  it("the migration gives an existing organization's admin project.override, once", async () => {
    await asOwner(
      h,
      ["roles"],
      sql`UPDATE roles SET permissions = array_remove(permissions, 'project.override') WHERE is_builtin`,
    );
    await applyMigration(h, "0044_override_permission.sql");
    await applyMigration(h, "0044_override_permission.sql");
    const roles = await h.sql("admin", (tx) =>
      rows<{ name: string; overrides: number }>(
        tx,
        sql`SELECT name, cardinality(array_positions(permissions, 'project.override')) AS overrides
              FROM roles WHERE is_builtin ORDER BY name`,
      ),
    );
    expect(roles.map((r) => [r.name, r.overrides])).toEqual([
      ["Admin", 1],
      ["Contributor", 0],
      ["Project admin", 0],
      ["Viewer", 0],
    ]);
  });

  it("claim-assignment takes the legal pool for an eligible member, and the claimer releases it", async () => {
    const c = await h.submittedPurchase({ vendor: "Claimed" });
    const mine = async (who: "reviewer" | CallerContext) =>
      (
        await h.run<{ items: AssignmentListItem[] }>("list-assignments", who, { mine: true })
      ).items.filter((a) => a.case_id === c.id && a.requirement_id === "legal");
    const owner = (a: AssignmentListItem) => [a.assignee_actor_id, a.claimable, a.claimed_by];
    expect((await mine(lee)).map(owner)).toEqual([[null, true, null]]);
    const input = { project_id: projectId, case_id: c.id, requirement_id: "legal" };
    const preview = await h.run<{ confirmation: string }>("claim-assignment", lee, input, {
      dryRun: true,
    });
    expect(preview.confirmation).toBe("Assigning you Legal review changes only who is asked.");
    await h.run("claim-assignment", lee, input);
    // The row says who took it, and the case says so of the requirement.
    expect((await mine(lee)).map(owner)).toEqual([[lee.actor.id, false, lee.actor.id]]);
    expect(await mine("reviewer")).toEqual([]);
    await expect(h.run("claim-assignment", "reviewer", input)).rejects.toSatisfy(
      refusedWith("already-assigned"),
    );
    const legal = await legalOf(c.id);
    expect(legal?.waitingOn).toEqual([lee.actor.id]);
    expect(legal?.claimedBy).toBe(lee.actor.id);
    await h.drain();
    const noticed = (await noticesOf(c.id)).length;
    await h.run("claim-assignment", lee, { ...input, release: true });
    expect((await mine("reviewer")).map(owner)).toEqual([[null, true, null]]);
    expect((await legalOf(c.id))?.claimedBy).toBeUndefined();
    // The pool is asked again as a pool is, not told the requirement was reassigned to it.
    await h.drain();
    expect((await noticesOf(c.id)).slice(noticed)).toEqual([
      { kind: "assigned", actor_id: h.people.reviewer.id },
    ]);
    expect((await sentences(c.id)).slice(-2)).toEqual([
      "Lee Legal assigned themselves Legal review through the API.",
      "Lee Legal unassigned themselves from Legal review through the API.",
    ]);
  });

  it("list-assignments by deadline keeps a row's place when it is taken", async () => {
    const first = await h.submittedPurchase({ vendor: "Kept first" });
    const second = await h.submittedPurchase({ vendor: "Kept second" });
    const order = async () =>
      (
        await h.run<{ items: AssignmentListItem[] }>("list-assignments", lee, {
          mine: true,
          sort: "due",
        })
      ).items
        .filter((a) => a.requirement_id === "legal" && [first.id, second.id].includes(a.case_id))
        .map((a) => a.case_id);
    expect(await order()).toEqual([first.id, second.id]);
    const input = { project_id: projectId, case_id: first.id, requirement_id: "legal" };
    await h.run("claim-assignment", lee, input);
    expect(await order()).toEqual([first.id, second.id]);
  });
});
