import { contracts } from "@ofrecord/schemas";
import { checkRequest } from "@ofrecord/schemas/contract-issues";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gateway } from "../drafts/gateway.ts";
import { isServiceError } from "../errors.ts";
import { limitDryRuns } from "../limiter.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import type { GatewayDeps, Operation } from "./definition.ts";

/** The writes that take a dry run, by their contracts' flag. */
const dryRunWrites = contracts.filter((c) => c.kind === "write" && "dryRun" in c && c.dryRun);

/**
 * Only a write whose whole effect is rows in its own transaction takes a dry run (owner, 24
 * October; review B1, B2): never one with outside work before its transaction, a port that can be
 * away, a recorded read, or the person's own pages.
 */
describe("which writes take a dry run", () => {
  it("names some, and none with outside work, a recorded read, or the person's own pages", async () => {
    const h = await createHarness();
    try {
      expect(dryRunWrites.length).toBeGreaterThan(10);
      for (const c of dryRunWrites) {
        const op = h.service.registry.get(c.name) as Operation;
        expect(op.prepare, c.name).toBeUndefined();
        expect(c.tier, c.name).not.toBe(1);
        expect("ownPagesOnly" in c && c.ownPagesOnly, c.name).toBeFalsy();
        expect("unavailable" in c && c.unavailable, c.name).toBeFalsy();
      }
      for (const c of contracts)
        if ("dryRun" in c && c.dryRun) expect(c.kind, c.name).toBe("write");
    } finally {
      await h.close();
    }
  });

  it("refuses an outside client's dry run of the person's own operation before it runs anything", async () => {
    const op = contracts.find((c) => c.name === "set-access-code") as unknown as Operation;
    const caller = { channel: "mcp:claude-code", dryRun: true } as never;
    await expect(gateway({} as GatewayDeps, op, caller, {})).rejects.toSatisfy((e: unknown) =>
      isServiceError(e, "not_permitted"),
    );
  });
});

/**
 * A write's dry run (owner, 24 October): rehearsed as its caller and rolled back,
 * so a form the browser refused hears in the same round what only the server knows.
 */
describe.skipIf(!hasDatabase())("a write's dry run", () => {
  let h: Harness;
  let n = 0;
  const fresh = () => `Dry run ${Date.now()}-${++n}`;
  const refusal = (run: Promise<unknown>) =>
    run.then(
      () => null,
      (error: unknown) => (isServiceError(error) ? error : Promise.reject(error)),
    );

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  const projectNames = async () =>
    (await h.run<{ items: { name: string }[] }>("list-projects", "admin", {})).items.map(
      (p) => p.name,
    );

  it("answers 200 with what the write would answer, and stores nothing", async () => {
    const name = fresh();
    const answer = await h.runFull<{ name: string; id: string }>(
      "create-project",
      "admin",
      { name },
      { dryRun: true },
    );
    expect(answer.status).toBe(200);
    expect(answer.body.name).toBe(name);
    expect(await projectNames()).not.toContain(name);
  });

  it("answers the server's own refusal, a taken slug, as the write would", async () => {
    const name = fresh();
    const made = await h.run<{ slug: string }>("create-project", "admin", { name });
    const taken = await refusal(
      h.runFull("create-project", "admin", { name: fresh(), slug: made.slug }, { dryRun: true }),
    );
    expect(taken?.code).toBe("conflict");
  });

  it("claims no idempotency key, so the write sent after it with the key is made", async () => {
    const name = fresh();
    const key = `dry-${name}`;
    await h.runFull("create-project", "admin", { name }, { dryRun: true, idempotencyKey: key });
    const made = await h.runFull("create-project", "admin", { name }, { idempotencyKey: key });
    expect(made.status).toBe(201);
    expect(made.replayed).toBe(false);
  });

  it("on an input its contract refuses, answers a caller's missing permission first", async () => {
    const denied = await refusal(
      h.runFull("create-project", "requester", { name: "" }, { dryRun: true }),
    );
    expect(denied?.code).toBe("not_permitted");
    const invalid = await refusal(
      h.runFull("create-project", "admin", { name: "" }, { dryRun: true }),
    );
    expect(invalid?.code).toBe("invalid");
    expect(invalid?.details.issues).toMatchObject([{ path: ["name"] }]);
  });

  it("refuses a write that does not take one: outside work, a signed link, the paid model", async () => {
    const id = "0190a000-0000-7000-8000-000000000001";
    for (const [name, input] of [
      ["download-export", { export_id: id }],
      ["run-checks", { project_id: id, process_id: id, form: "x", values: {} }],
      ["disconnect-calendar", {}],
    ] as const) {
      const refused = await refusal(h.runFull(name, "admin", input, { dryRun: true }));
      expect(refused?.message, name).toBe(
        "This write cannot be previewed. Send it, and the server checks it.",
      );
    }
  });

  it("answers 429 past a person's 60 a minute, with the rest of the minute as the wait, and not another's", async () => {
    // The allowance filled directly, as lists.test.ts fills exports': 60 real dry runs are slow.
    for (let i = 0; i < 60; i++) limitDryRuns(h.people.reviewer.id, new Date());
    const limited = await refusal(
      h.runFull("create-project", "reviewer", { name: fresh() }, { dryRun: true }),
    );
    expect(limited?.code).toBe("too_many_requests");
    expect(limited?.status).toBe(429);
    expect(limited?.retryAfterMs).toBeGreaterThan(55_000);
    expect(limited?.retryAfterMs).toBeLessThanOrEqual(60_000);
    const other = await h.runFull("create-project", "admin", { name: fresh() }, { dryRun: true });
    expect(other.status).toBe(200);
  });

  it("answers an outside client's dry run without holding a Draft", async () => {
    const name = fresh();
    const mcp = { channel: "mcp:claude-code" as const, dryRun: true };
    const answer = await h.runFull<{ name: string }>("create-project", "admin", { name }, mcp);
    expect(answer.status).toBe(200);
    expect(answer.body.name).toBe(name);
    expect(await projectNames()).not.toContain(name);
  });

  it("refuses what the browser refuses, in the same words, for every write that takes one", async () => {
    for (const c of dryRunWrites) {
      // The body as the browser sends it: JSON, its path fields strings.
      const sent = JSON.parse(JSON.stringify({ name: 7, stray: true }));
      const browser = checkRequest(c.input, sent);
      const server = await refusal(h.runFull(c.name, "admin", sent, { dryRun: true }));
      expect(browser.ok, c.name).toBe(false);
      expect(server?.code, c.name).toBe("invalid");
      expect(server?.details.issues, c.name).toEqual(browser.ok ? [] : browser.issues);
    }
  });

  it("refuses a read's", async () => {
    const read = await refusal(h.runFull("list-projects", "admin", {}, { dryRun: true }));
    expect(read?.message).toBe("A read changes nothing to preview.");
  });
});
