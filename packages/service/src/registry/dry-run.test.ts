import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * A write's dry run (since 2026-10-21; owner, 24 October): rehearsed as its caller and rolled back,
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

  it("refuses a read's", async () => {
    const read = await refusal(h.runFull("list-projects", "admin", {}, { dryRun: true }));
    expect(read?.message).toBe("A read changes nothing to preview.");
  });
});
