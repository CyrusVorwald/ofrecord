import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type CaseDetail, Channel, type HistoryEntryPublic } from "@ofrecord/schemas";
import { sql, withSession } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_SLOTS, demoCasesSchema, seedPurchases } from "./demo.ts";
import { seedApps } from "./demo-apps.ts";
import {
  asAdmin,
  DAY,
  type Demo,
  demoClock,
  drain,
  grantRoles,
  HOUR,
  items,
  projectWith,
} from "./demo-common.ts";
import { seedFileSchema } from "./demo-subrecipients.ts";
import { repoRoot } from "./env.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

const read = (file: string) => JSON.parse(readFileSync(resolve(repoRoot, "dev", file), "utf8"));

describe("the demo's data files (C-18)", () => {
  it("parse as the seeds read them", () => {
    expect(demoCasesSchema.safeParse(read("demo-cases.json")).error).toBeUndefined();
    expect(seedFileSchema.safeParse(read("demo-subrecipients.json")).error).toBeUndefined();
  });

  it("refuse a misspelled key, in a case or a step, rather than skipping it", () => {
    const [first, ...cases] = read("demo-cases.json");
    expect(demoCasesSchema.safeParse([{ ...first, daysago: 3 }, ...cases]).success).toBe(false);
    const file = read("demo-subrecipients.json");
    const step = file.subrecipients[0].cases[0].steps[0];
    file.subrecipients[0].cases[0].steps[0] = { ...step, outcomes: step.outcome };
    const refused = seedFileSchema.safeParse(file);
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.path.slice(0, 6)).toEqual([
      "subrecipients",
      0,
      "cases",
      0,
      "steps",
      0,
    ]);
  });
});

describe("the demo clock (C-8)", () => {
  it("never runs past the instant the demo is seeded as of, whatever the time now", () => {
    // An instant long past, so a cap at the real time would let the clock run on past it.
    const now = new Date("2020-01-01T00:00:00Z");
    const clock = demoClock(now);
    clock.set(new Date(now.getTime() - DAY));
    clock.advance(HOUR);
    expect(clock.now()).toEqual(new Date(now.getTime() - DAY + HOUR));
    clock.advance(10 * DAY);
    expect(clock.now()).toEqual(now);
  });
});

describe("the demo stops rather than seeding half (C-11)", () => {
  /** A demo whose service answers every list empty, and whose worker always has a job. */
  const empty = (): Demo => {
    const service = { execute: async () => ({ status: 200, body: { items: [] } }) };
    const worker = { runOnce: async () => 1 };
    return { service, worker, people: { admin: {} } } as unknown as Demo;
  };

  it("refuses to install the App with no Purchasing Project", async () => {
    await expect(seedApps(empty())).rejects.toThrow(
      "The demo's App needs the Purchasing Project, which is missing.",
    );
  });

  it("refuses jobs that still run after its bound", async () => {
    await expect(drain(empty(), 3)).rejects.toThrow(
      "The jobs still had work after 3 rounds; the seed stops rather than leave it.",
    );
  });
});

/**
 * The purchase requests and the App, where the demo's own timing and choices are (C-8, C-17), seeded
 * as of one instant into two fresh Organizations. The subrecipients keep their own seed's tests
 * (demo-subrecipients.test.ts).
 */
describe.skipIf(!hasDatabase())("the purchasing demo seed", () => {
  const now = new Date("2026-10-10T12:00:00Z");
  const apps: TestApp[] = [];
  const views: Awaited<ReturnType<typeof viewOf>>[] = [];
  const again: number[] = [];

  const idOf = (row: Record<string, string>) => {
    if (!row.id) throw new Error("A listed row has no id.");
    return row.id;
  };

  /** An Organization of the harness's, granted what the dev seed grants on Purchasing, and its Demo. */
  async function seeded() {
    const t = await testApp();
    apps.push(t);
    const h = t.harness;
    // The dev profile's fixture model, replies, and pretend Teams, Outlook, and Slack, as the demo
    // runs under.
    h.useModel(t.profile.ports.model);
    h.useText(t.profile.ports.text);
    const sources = t.profile.ports.contextSources;
    if (sources) h.deps.ports.contextSources = sources;
    const people = {
      admin: h.caller("admin"),
      requester: h.caller("requester"),
      reviewer: h.caller("reviewer"),
      approver: h.caller("approver"),
    };
    const worker = h.service.worker({
      id: "demo-seed",
      concurrency: DEMO_SLOTS,
      hold: ["send-notification", "reminder"],
    });
    const demo: Demo = {
      service: h.service,
      storage: h.ports.ports.storage,
      worker,
      clock: h.clock,
      people,
    };
    const { projectId } = await projectWith(demo, { name: "Purchasing", slug: "purchasing" }, [
      "purchase-request",
    ]);
    await grantRoles(asAdmin(demo), projectId, [
      ["reviewer", "Finance"],
      ["reviewer", "Legal"],
      ["approver", "Approver"],
    ]);
    await seedPurchases(demo, now);
    await seedApps(demo);
    return demo;
  }

  /**
   * What a seed wrote, as a person reads it: each case's title, state, requirements and their
   * outcomes, whom it waits on, its history as offsets from `now`, and its comments, the actors
   * named rather than identified and every list sorted, since ids and the database's own times
   * differ by Organization and the worker runs eight jobs at once.
   */
  async function viewOf(demo: Demo) {
    const admin = asAdmin(demo);
    const names = Object.values(demo.people).map((p) => [p.actor.id, p.actor.displayName] as const);
    const named = (text: string) => names.reduce((t, [id, name]) => t.replaceAll(id, name), text);
    const found: CaseDetail[] = [];
    const view: string[] = [];
    for (const project of await items(admin, "list-projects"))
      for (const row of await items(admin, "list-cases", { project_id: idOf(project) })) {
        const at = { project_id: idOf(project), case_id: idOf(row) };
        const detail = (await demo.service.execute("get-case", admin.caller, at))
          .body as CaseDetail;
        found.push(detail);
        const history = (await items(
          admin,
          "get-case-history",
          at,
        )) as unknown as HistoryEntryPublic[];
        const comments = await items(admin, "list-comments", {
          case_id: at.case_id,
          replies: true,
        });
        view.push(
          named(
            JSON.stringify({
              project: project.slug,
              title: detail.title,
              state: detail.case.final_state,
              requirements: detail.evaluation.requirements
                .map((r) => [r.id, r.status, r.satisfiedBy.map((s) => s.outcome)])
                .sort(),
              waitingOn: detail.assignments
                .filter((a) => a.status === "open")
                .map((a) => [a.requirement_id, a.assignee_actor_id ?? a.assignee_role])
                .sort(),
              history: history.map((e) => [
                e.command,
                e.sentence,
                Date.parse(e.occurred_at) - now.getTime(),
              ]),
              comments: comments.map((c) => c.body).sort(),
            }),
          ),
        );
      }
    return { view: view.sort(), details: found };
  }

  beforeAll(async () => {
    views.push(await viewOf(await seeded()));
    const second = await seeded();
    views.push(await viewOf(second));
    again.push(await seedPurchases(second, now), await seedApps(second));
  }, 600_000);
  afterAll(async () => {
    for (const t of apps) await t.close();
  });

  it("writes the same cases, decisions, history, and comments as of the same instant, and nothing on a second run", () => {
    expect(views[0]?.view.length).toBeGreaterThan(30);
    expect(views[1]?.view).toEqual(views[0]?.view);
    expect(again).toEqual([0, 0]);
  });

  // A row's channel is read through the closed Channel (schemas D-8), so every one the seeds wrote,
  // through the web, email, MCP, an App, the assistant, or the System, must be one it names.
  it("writes every channel as Channel names one", async () => {
    const written = new Set<string>();
    for (const t of apps) {
      const { organizationId, admin } = t.harness.organization;
      await withSession(t.harness.db, { organizationId, actorId: admin.actorId }, async (tx) => {
        const tables = await tx.execute<{ table_name: string }>(
          sql`SELECT table_name FROM information_schema.columns
               WHERE table_schema = 'public' AND column_name = 'channel' AND data_type = 'text'`,
        );
        for (const { table_name } of tables.rows) {
          const found = await tx.execute<{ channel: string }>(
            sql`SELECT DISTINCT channel FROM ${sql.identifier(table_name)}`,
          );
          for (const { channel } of found.rows) written.add(channel);
        }
      });
    }
    expect([...written]).toContain("web");
    expect([...written].filter((c) => !Channel.safeParse(c).success)).toEqual([]);
  });

  it("leaves no approved case with a Requirement that applies undecided (C-17)", () => {
    const approved = (views[0]?.details ?? []).filter((d) => d.case.final_state === "approved");
    expect(approved.length).toBeGreaterThan(0);
    const undecided = approved.flatMap((d) =>
      d.evaluation.requirements
        .filter((r) => !["not_applicable", "satisfied", "waived"].includes(r.status))
        .map((r) => [d.title, r.id, r.status]),
    );
    expect(undecided).toEqual([]);
  });
});
