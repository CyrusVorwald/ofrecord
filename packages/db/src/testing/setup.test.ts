import { afterEach, describe, expect, inject, it, vi } from "vitest";
import type { TestProject } from "vitest/node";
import { setup, unreachableCluster } from "./setup.ts";

/** The compose test cluster (`postgres-test` in compose.yaml), where an unset TEST_DATABASE_URL points. */
const DEFAULT = "postgres://ofrecord:ofrecord@127.0.0.1:5433/postgres";
/** Nothing listens on ports 1 and 2. */
const nowhere = (port: number) => `postgres://ofrecord:ofrecord@127.0.0.1:${port}/postgres`;

/** What a setup run hands the tests, read back from a project that only records it. */
const project = () => {
  const provided = new Map<string, unknown>();
  return {
    provided,
    project: {
      provide: (key: string, value: unknown) => provided.set(key, value),
    } as unknown as TestProject,
  };
};

/**
 * Global setup finds the test cluster through TEST_DATABASE_URL, or the compose test cluster when
 * it is unset, never through the app's DATABASE_URL; and it fails, saying where it looked, when it
 * cannot reach it, rather than skip every database test.
 */
describe("global setup's cluster", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses, naming the variable and the address it tried, when it cannot reach the cluster", async () => {
    vi.stubEnv("TEST_DATABASE_URL", nowhere(1));
    vi.stubEnv("DATABASE_URL", nowhere(2));
    const refused = await setup(project().project).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(refused?.message).toMatch(/127\.0\.0\.1:1\b/);
    expect(refused?.message).toContain("TEST_DATABASE_URL");
    expect(refused?.message).not.toContain("docker compose");
    expect(refused?.cause).toBeInstanceOf(Error);
  });

  it("offers the compose command only for the compose test cluster", () => {
    const refused = new Error("connect ECONNREFUSED");
    const atDefault = unreachableCluster(DEFAULT, refused);
    expect(atDefault.message).toContain("127.0.0.1:5433");
    expect(atDefault.message).toContain("docker compose up -d --wait postgres-test");
    expect(atDefault.cause).toBe(refused);
    const elsewhere = unreachableCluster(
      "postgres://ofrecord:ofrecord@db.internal/postgres",
      refused,
    );
    expect(elsewhere.message).toContain("db.internal:5432");
    expect(elsewhere.message).not.toContain("docker compose");
  });

  // The setup this one runs sweeps once, after any other run's sweep holds the cluster's lock.
  it.skipIf(inject("adminUrl") !== DEFAULT)(
    "reaches the compose test cluster when TEST_DATABASE_URL is unset, and never DATABASE_URL",
    { timeout: 120_000 },
    async () => {
      vi.stubEnv("TEST_DATABASE_URL", undefined);
      vi.stubEnv("DATABASE_URL", nowhere(2));
      const { project: recorded, provided } = project();
      const teardown = await setup(recorded);
      try {
        expect(provided.get("adminUrl")).toBe(DEFAULT);
      } finally {
        await teardown();
      }
    },
  );
});
