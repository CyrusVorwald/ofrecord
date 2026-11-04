import { uuidv7 } from "@ofrecord/db/ids";
import { recordStatements } from "@ofrecord/db/testing";
import { caseStateChange, inboxReason } from "@ofrecord/engine";
import type { ViewRow } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { asSystem } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { createHarness, type Harness, hasDatabase, isNotFound } from "../testing/harness.ts";
import { judgeSubscriptions } from "./judge.ts";
import { JUDGE_SUBSCRIPTIONS_JOB } from "./judge-queue.ts";

/** The judge job's handler, called directly over a recorded transaction. */
type JudgeHandler = { handler(ctx: OperationContext, job: object): Promise<void> };

/**
 * A reader's favorite Views and their subscriptions to Views (docs/api-surface.md, Collaboration;
 * wave 6): favorites in the sidebar, theirs alone across Projects; a subscription that tells their
 * Inbox once when a case newly matches the View, judged at the change's instant, while they can
 * read the case.
 */
type Notice = { kind: string; reason: string };
type Row = { case: { id: string } | null; main: Notice; others: Notice[] };

const definition = { sort: "updated", direction: "desc", group: "none" };

describe.skipIf(!hasDatabase())("favorite and subscribed views", () => {
  let h: Harness;
  let projectId: string;
  let large: ViewRow;

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId } = await h.installPurchaseRequest());
    large = await h.run<ViewRow>("create-view", "admin", {
      project_id: projectId,
      name: "Large purchases",
      definition: {
        ...definition,
        filter: { field: "attribute:amount", op: "more_than", value: 10000 },
      },
      is_shared: true,
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  /** Each view match the person's Inbox holds, by case. */
  const matches = async (person: "requester" | "admin") => {
    const pages = await h.runAll<{ items: Row[]; next_cursor: string | null }>(
      "list-inbox",
      person,
      {},
    );
    return pages
      .flatMap((p) => p.items)
      .flatMap((r) =>
        [r.main, ...r.others]
          .filter((n) => n.kind === "view_matched")
          .map((n) => [r.case?.id, n.reason]),
      );
  };

  it("keeps a reader's favorite Views theirs alone, with the Project they are in, once each", async () => {
    const added = await h.run("favorite-view", "requester", {
      project_id: projectId,
      view_id: large.id,
    });
    expect(added).toMatchObject({
      view_id: large.id,
      project_id: projectId,
      name: "Large purchases",
      target: "cases",
    });
    expect(
      await h.run("favorite-view", "requester", { project_id: projectId, view_id: large.id }),
    ).toEqual(added);
    const listed = await h.run<{ items: unknown[] }>("list-favorite-views", "requester", {});
    expect(listed.items).toEqual([added]);
    expect((await h.run<{ items: unknown[] }>("list-favorite-views", "admin", {})).items).toEqual(
      [],
    );
    const theirs = await h.run<ViewRow>("create-view", "admin", {
      project_id: projectId,
      name: "Mine alone",
      definition,
    });
    await expect(
      h.run("favorite-view", "requester", { project_id: projectId, view_id: theirs.id }),
    ).rejects.toSatisfy(isNotFound);
    // The answer names the state the view is now in, as unsubscribe's `subscribed: false` does.
    expect(
      await h.run("unfavorite-view", "requester", { project_id: projectId, view_id: large.id }),
    ).toEqual({ view_id: large.id, favorited: false });
    expect(
      (await h.run<{ items: unknown[] }>("list-favorite-views", "requester", {})).items,
    ).toEqual([]);
  });

  it("files a reader's favorites in folders by name, and renames a folder with all it holds", async () => {
    const of = { project_id: projectId, view_id: large.id };
    await h.run("favorite-view", "admin", of);
    const filed = await h.run<{ folder: string | null }>("file-favorite-view", "admin", {
      ...of,
      folder: "Purchasing reviews",
    });
    expect(filed.folder).toBe("Purchasing reviews");
    const renamed = await h.run<{ folder: string; moved: number }>(
      "rename-favorite-folder",
      "admin",
      { from: "Purchasing reviews", to: "Reviews" },
    );
    expect(renamed).toEqual({ folder: "Reviews", moved: 1 });
    const listed = await h.run<{ items: { view_id: string; folder: string | null }[] }>(
      "list-favorite-views",
      "admin",
      {},
    );
    expect(listed.items.find((f) => f.view_id === large.id)?.folder).toBe("Reviews");
    // Out of the folder again, and one not among the reader's favorites is refused.
    expect(
      (
        await h.run<{ folder: string | null }>("file-favorite-view", "admin", {
          ...of,
          folder: null,
        })
      ).folder,
    ).toBeNull();
    const notAmong = await h
      .run("file-favorite-view", "requester", { ...of, folder: "Mine" })
      .catch((error: unknown) => error);
    expect(isNotFound(notAmong)).toBe(true);
    expect((notAmong as Error).message).toBe("That view is not among your favorites.");
    await h.run("unfavorite-view", "admin", of);
  });

  it("tells a subscriber once when a case newly matches, and not of a case they cannot read", async () => {
    for (const person of ["requester", "admin"] as const)
      await h.run("subscribe-view", person, { project_id: projectId, view_id: large.id });
    const subscribed = await h.run<{ items: { view_id: string }[] }>(
      "list-view-subscriptions",
      "requester",
      { project_id: projectId },
    );
    expect(subscribed.items.map((s) => s.view_id)).toEqual([large.id]);

    const small = await h.startPurchase({ amount: "500", vendor: "Small vendor" });
    const big = await h.startPurchase({ amount: "50000", vendor: "Big vendor" });
    await h.drain();
    expect(await matches("requester")).toEqual([
      [big.case.id, inboxReason("view_matched", { what: "Large purchases" })],
    ]);

    // A change that makes a case match tells once; another while it still matches does not.
    const record = (small.case as { record_id: string }).record_id;
    for (const amount of ["20000", "30000"]) {
      await h.run("update-record", "requester", {
        record_id: record,
        values: { amount: { amount, currency: "USD" } },
      });
      await h.drain();
    }
    expect((await matches("requester")).map(([id]) => id).sort()).toEqual(
      [big.case.id, small.case.id].sort(),
    );

    // A case the requester cannot read reaches the administrator alone.
    const theirs = await h.startPurchase({ amount: "90000", vendor: "Other vendor", by: "admin" });
    await h.drain();
    expect((await matches("requester")).map(([id]) => id)).not.toContain(theirs.case.id);
    expect((await matches("admin")).map(([id]) => id)).toContain(theirs.case.id);

    // Unsubscribed, nothing more comes.
    await h.run("unsubscribe-view", "requester", { project_id: projectId, view_id: large.id });
    const later = await h.startPurchase({ amount: "70000", vendor: "Later vendor" });
    await h.drain();
    expect((await matches("requester")).map(([id]) => id)).not.toContain(later.case.id);
  });

  it("tells a subscriber who asked when a matching case's state changes, and no one else", async () => {
    await h.run("subscribe-view", "admin", {
      project_id: projectId,
      view_id: large.id,
      status_changes: true,
    });
    const listed = await h.run<{ items: { view_id: string; status_changes: boolean }[] }>(
      "list-view-subscriptions",
      "admin",
      { project_id: projectId },
    );
    expect(listed.items.find((s) => s.view_id === large.id)?.status_changes).toBe(true);
    const ending = await h.startPurchase({ amount: "60000", vendor: "Ending vendor", by: "admin" });
    await h.drain();
    h.clock.advance(60_000);
    await h.run("close-case", "admin", {
      project_id: projectId,
      case_id: ending.case.id,
      reason: "Not needed.",
    });
    await h.drain();
    const told = (await matches("admin")).filter(([id]) => id === ending.case.id);
    expect(told.map(([, reason]) => reason)).toEqual(
      expect.arrayContaining([
        inboxReason("view_matched", { what: "Large purchases" }),
        inboxReason("view_matched", {
          what: "Large purchases",
          status: caseStateChange({ kind: "ended", state: "closed" }) ?? undefined,
        }),
      ]),
    );
    // Turned off again, a state change tells no one.
    await h.run("subscribe-view", "admin", { project_id: projectId, view_id: large.id });
    const quiet = await h.startPurchase({ amount: "61000", vendor: "Quiet vendor", by: "admin" });
    await h.drain();
    h.clock.advance(60_000);
    await h.run("close-case", "admin", {
      project_id: projectId,
      case_id: quiet.case.id,
      reason: "Not needed.",
    });
    await h.drain();
    expect((await matches("admin")).filter(([id]) => id === quiet.case.id)).toHaveLength(1);
  });

  it("removes others' favorites and subscriptions of a View made private, and every one of a View deleted", async () => {
    const watched = await h.run<ViewRow>("create-view", "admin", {
      project_id: projectId,
      name: "Watched",
      definition,
      is_shared: true,
    });
    const of = { project_id: projectId, view_id: watched.id };
    for (const person of ["requester", "admin"] as const) {
      await h.run("favorite-view", person, of);
      await h.run("subscribe-view", person, of);
    }
    const favorites = async (person: "requester" | "admin") =>
      (await h.run<{ items: { view_id: string }[] }>("list-favorite-views", person, {})).items
        .map((f) => f.view_id)
        .filter((id) => id === watched.id);
    await h.run("update-view", "admin", { ...of, is_shared: false });
    expect(await favorites("requester")).toEqual([]);
    expect(await favorites("admin")).toEqual([watched.id]);
    await h.run("delete-view", "admin", of);
    expect(await favorites("admin")).toEqual([]);
    expect(
      (
        await h.run<{ items: unknown[] }>("list-view-subscriptions", "admin", {
          project_id: projectId,
        })
      ).items,
    ).not.toContainEqual(expect.objectContaining({ view_id: watched.id }));
  });

  it("refuses a subscription to a View whose filter is known only now", async () => {
    const failing = await h.run<ViewRow>("create-view", "admin", {
      project_id: projectId,
      name: "Failing deliveries",
      definition: { ...definition, filter: { field: "delivery_failed", op: "is", value: true } },
      is_shared: true,
    });
    await expect(
      h.run("subscribe-view", "requester", { project_id: projectId, view_id: failing.id }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        e.message ===
          "Delivery failed is known only now, so a subscription cannot tell when a case newly matches.",
    );
  });

  it("judges a change with the same statements for each subscription, and one more for each Case (I-1)", async () => {
    // Two subscriptions to a View of its own, neither asking about state changes.
    const big = await h.run<ViewRow>("create-view", "admin", {
      project_id: projectId,
      name: "Big purchases",
      definition: {
        ...definition,
        filter: { field: "attribute:amount", op: "more_than", value: 40000 },
      },
      is_shared: true,
    });
    for (const person of ["requester", "admin"] as const)
      await h.run("subscribe-view", person, { project_id: projectId, view_id: big.id });
    const ids: string[] = [];
    for (let i = 0; i < 4; i++)
      ids.push((await h.startPurchase({ amount: "50000", vendor: `Counted ${i}` })).case.id);
    await h.drain();
    // Judged a minute on, so each Case matched just before the change as well as at it.
    h.clock.advance(60_000);
    const statementsFor = async (caseIds: string[]) => {
      const statements: string[] = [];
      const job = {
        id: uuidv7(),
        organization_id: h.organization.organizationId,
        kind: JUDGE_SUBSCRIPTIONS_JOB,
        payload: { case_ids: caseIds, record_ids: [], at: h.clock.now().toISOString() },
        key: null,
        run_at: h.clock.now(),
        attempts: 1,
        created_by_actor_id: h.people.admin.id,
      };
      // As the worker runs it: the System, which reads every subscription.
      await h.inContext("admin", (ctx) =>
        asSystem(ctx.tx, ctx.session, (tx) =>
          (judgeSubscriptions as unknown as JudgeHandler).handler(
            { ...ctx, tx: recordStatements(tx, statements) },
            job,
          ),
        ),
      );
      return statements.length;
    };
    const one = await statementsFor(ids.slice(0, 1));
    const four = await statementsFor(ids);
    // Each Case adds only the read of who may read it; the subscriptions, the catalog, the zone
    // and each subscription's two filters run once for all four.
    expect(four - one).toBe(3);
  });
});
