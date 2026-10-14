import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  planWorkflow,
  rerunCommand,
  resultOf,
  resumeFrom,
  skipReason,
  withDatabase,
} from "./workflow.ts";

const databases = {
  checks: "postgres://u:p@localhost:5432/ofrecord_2",
  e2e: "postgres://u:p@localhost:5432/ofrecord_2_e2e",
};

const sample = `
env:
  CI: 1
jobs:
  checks:
    env:
      DATABASE_URL: postgres://ofrecord:ofrecord@localhost:5432/ofrecord
      OIDC_CLIENT_ID: ofrecord-web
    steps:
      - uses: actions/checkout@v7
      - run: docker compose up -d --wait keycloak mailpit
      - run: pnpm check
      - run: |
          pnpm a
          pnpm b
      - run: go run . fixture.yaml .
        working-directory: docs/research/authz
      - if: failure()
        run: docker compose logs
      - uses: some/other-action@v1
  e2e:
    needs: checks
    env:
      DATABASE_URL: postgres://ofrecord:ofrecord@localhost:5432/ofrecord
    steps:
      - run: pnpm --filter @ofrecord/web exec playwright test
`;

describe("planWorkflow", () => {
  const steps = planWorkflow(sample, ["checks", "e2e"], databases);

  it("keeps every step in order, numbered per job", () => {
    assert.deepEqual(
      steps.map((s) => s.id),
      ["checks.1", "checks.2", "checks.3", "checks.4", "checks.5", "checks.6", "checks.7", "e2e.1"],
    );
  });

  it("runs the run steps and skips the runner's own, each with a reason", () => {
    assert.deepEqual(
      steps.filter((s) => !s.skip).map((s) => s.label),
      [
        "pnpm check",
        "pnpm a && pnpm b",
        "go run . fixture.yaml .",
        "pnpm --filter @ofrecord/web exec playwright test",
      ],
    );
    for (const s of steps.filter((s) => s.skip)) assert.ok(s.skip && s.skip.length > 0);
    assert.match(steps[1]?.skip ?? "", /docker stack/);
    assert.match(steps[5]?.skip ?? "", /failure\(\)/);
    assert.match(steps[6]?.skip ?? "", /unknown action some\/other-action/);
  });

  it("points each job at the slot's database and keeps the rest of the environment", () => {
    assert.equal(steps[2]?.env.DATABASE_URL, databases.checks);
    assert.equal(steps[2]?.env.CI, "1");
    assert.equal(steps[2]?.env.OIDC_CLIENT_ID, "ofrecord-web");
    assert.equal(steps[7]?.env.DATABASE_URL, databases.e2e);
  });

  it("carries the working directory and the job's needs", () => {
    assert.equal(steps[4]?.cwd, "docs/research/authz");
    assert.deepEqual(steps[7]?.needs, ["checks"]);
    assert.deepEqual(steps[2]?.needs, []);
  });

  it("refuses a job the workflow does not have", () => {
    assert.throws(() => planWorkflow(sample, ["deploy"], databases), /no job named deploy/);
  });
});

describe("the repository's workflow", () => {
  const steps = planWorkflow(
    readFileSync(".github/workflows/ci.yml", "utf8"),
    ["checks", "e2e", "oracle"],
    databases,
  );

  it("uses no action ci:local has no local meaning for", () => {
    assert.deepEqual(
      steps.filter((s) => s.skip?.startsWith("unknown")),
      [],
    );
  });

  it("runs the setup action's frozen install in each job that uses it", () => {
    const setups = steps.filter((s) => s.label.startsWith("./.github/actions/setup"));
    assert.deepEqual(
      setups.map((s) => s.job),
      ["checks", "e2e"],
    );
    for (const s of setups) {
      assert.equal(s.skip, undefined);
      assert.match(s.command ?? "", /pnpm install --frozen-lockfile/);
    }
  });

  it("runs the enforcement scripts and the browser tests", () => {
    const run = steps.filter((s) => !s.skip).map((s) => s.label);
    for (const command of ["pnpm check", "pnpm knip", "pnpm test:tools", "pnpm api:compat"]) {
      assert.ok(run.includes(command), `${command} is a step`);
    }
    assert.ok(run.some((c) => c.includes("playwright test")));
  });
});

describe("resumeFrom", () => {
  const steps = planWorkflow(sample, ["checks", "e2e"], databases);

  it("skips what comes before a step id", () => {
    const resumed = resumeFrom(steps, "checks.5");
    assert.equal(resumed[2]?.skip, "before --from checks.5");
    assert.equal(resumed[4]?.skip, undefined);
  });

  it("finds a step by text its command contains", () => {
    const resumed = resumeFrom(steps, "playwright");
    assert.deepEqual(
      resumed.filter((s) => !s.skip).map((s) => s.id),
      ["e2e.1"],
    );
  });

  it("refuses a step that does not exist", () => {
    assert.throws(() => resumeFrom(steps, "nothing-like-this"), /No step/);
  });
});

describe("reruns and results", () => {
  it("reruns only the browser tests that failed", () => {
    assert.equal(
      rerunCommand("pnpm exec playwright test"),
      "pnpm exec playwright test --last-failed",
    );
    assert.equal(rerunCommand("pnpm knip"), "pnpm knip");
  });

  it("calls a step that failed and then passed alone flaky", () => {
    assert.equal(resultOf(true), "pass");
    assert.equal(resultOf(false, true), "flaky");
    assert.equal(resultOf(false, false), "fail");
  });

  it("names a database in a URL", () => {
    assert.equal(withDatabase(databases.checks, "x_e2e"), "postgres://u:p@localhost:5432/x_e2e");
  });

  it("explains a step with neither run nor uses", () => {
    assert.match(skipReason({ name: "nothing" }) ?? "", /neither/);
  });
});
