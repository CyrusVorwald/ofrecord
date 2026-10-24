import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  type LocalRun,
  type PlannedStep,
  planLocal,
  planWorkflow,
  rerunCommand,
  resultOf,
  resumeFrom,
  skipAfterFailure,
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
      TEST_DATABASE_URL: postgres://ofrecord:ofrecord@127.0.0.1:5433/postgres
      OIDC_CLIENT_ID: ofrecord-web
    steps:
      - uses: actions/checkout@v7
      - run: docker compose up -d --wait keycloak mailpit
      - run: pnpm check
      - run: |
          pnpm a
          pnpm b
      - run: go run . fixture.yaml .
        working-directory: tools/example
      - if: failure()
        run: docker compose logs
      - uses: some/other-action@v1
      - run: pnpm with-env
        env:
          OIDC_CLIENT_ID: step-own
      - run: pnpm in-bash
        shell: bash
      - uses: ./.github/actions/setup
  e2e:
    needs: checks
    env:
      DATABASE_URL: postgres://ofrecord:ofrecord@localhost:5432/ofrecord
    steps:
      - run: pnpm --filter @ofrecord/web exec playwright test
  oracle:
    steps:
      - run: go run .
`;

/** A composite setup action, as .github/actions/setup has it, pinned by SHA. */
const setupAction = `
runs:
  using: composite
  steps:
    - uses: pnpm/action-setup@0977fd99725f1db4007ccb2928dbb4e90d06cc86 # v6.0.10
    - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
      with:
        node-version-file: .node-version
        cache: pnpm
    - shell: bash
      run: pnpm install --frozen-lockfile
`;
const readAction = (path: string) => {
  assert.equal(path, "./.github/actions/setup");
  return setupAction;
};
const byLabel = (steps: PlannedStep[], label: string) => {
  const step = steps.find((s) => s.label === label);
  assert.ok(step, `a step is ${label}`);
  return step;
};

describe("planWorkflow", () => {
  const steps = planWorkflow(sample, ["checks", "e2e"], databases, readAction);

  it("keeps every step in order, numbered per job, a local action's own steps under its number", () => {
    assert.deepEqual(
      steps.map((s) => s.id),
      [
        ...["checks.1", "checks.2", "checks.3", "checks.4", "checks.5", "checks.6", "checks.7"],
        ...["checks.8", "checks.9", "checks.10.1", "checks.10.2", "checks.10.3", "e2e.1"],
      ],
    );
  });

  it("runs the run steps and skips the runner's own, each with a reason", () => {
    assert.deepEqual(
      steps.filter((s) => !s.skip).map((s) => s.label),
      [
        "pnpm check",
        "pnpm a && pnpm b",
        "go run . fixture.yaml .",
        "pnpm with-env",
        "pnpm in-bash",
        "./.github/actions/setup: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1",
        "./.github/actions/setup: pnpm install --frozen-lockfile",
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
    assert.equal(
      byLabel(steps, "pnpm --filter @ofrecord/web exec playwright test").env.DATABASE_URL,
      databases.e2e,
    );
  });

  it("keeps the workflow's test cluster, which every worktree shares, under a slot", () => {
    assert.equal(
      steps[2]?.env.TEST_DATABASE_URL,
      "postgres://ofrecord:ofrecord@127.0.0.1:5433/postgres",
    );
  });

  it("leaves the checks job on the workflow's own database when no slot is given", () => {
    const own = planWorkflow(sample, ["checks"], { e2e: databases.e2e }, readAction);
    assert.equal(
      byLabel(own, "pnpm check").env.DATABASE_URL,
      "postgres://ofrecord:ofrecord@localhost:5432/ofrecord",
    );
  });

  it("merges a step's own env over its job's, as GitHub does", () => {
    assert.equal(byLabel(steps, "pnpm with-env").env.OIDC_CLIENT_ID, "step-own");
    assert.equal(byLabel(steps, "pnpm check").env.OIDC_CLIENT_ID, "ofrecord-web");
  });

  it("runs a step with no shell as bash -e, and shell: bash with pipefail", () => {
    assert.deepEqual(byLabel(steps, "pnpm check").bash, ["-e"]);
    assert.deepEqual(byLabel(steps, "pnpm in-bash").bash, [
      "--noprofile",
      "--norc",
      "-eo",
      "pipefail",
    ]);
  });

  it("plans the local setup action from its action.yml: the pnpm on PATH, the Node check, the install", () => {
    const setup = steps.filter((s) => s.id.startsWith("checks.10."));
    assert.ok(setup.every((s) => s.setup === true));
    assert.equal(setup[0]?.skip, "uses the pnpm on PATH");
    assert.match(setup[1]?.command ?? "", /\.node-version pins/);
    assert.equal(setup[2]?.command, "pnpm install --frozen-lockfile");
    assert.deepEqual(setup[2]?.bash, ["--noprofile", "--norc", "-eo", "pipefail"]);
  });

  it("refuses a step key, a shell, and a job setting it does not model", () => {
    const withKey = (step: string) => `jobs:\n  checks:\n    steps:\n      - ${step}\n`;
    assert.throws(
      () =>
        planWorkflow(
          withKey("run: x\n        continue-on-error: true"),
          ["checks"],
          databases,
          readAction,
        ),
      /continue-on-error, which ci:local does not model/,
    );
    assert.throws(
      () => planWorkflow(withKey("run: x\n        shell: sh"), ["checks"], databases, readAction),
      /shell sh/,
    );
    assert.throws(
      () =>
        planWorkflow(
          "jobs:\n  checks:\n    defaults:\n      run:\n        working-directory: x\n    steps: []\n",
          ["checks"],
          databases,
          readAction,
        ),
      /sets defaults/,
    );
  });

  it("carries the working directory and the job's needs", () => {
    assert.equal(steps[4]?.cwd, "tools/example");
    assert.deepEqual(steps.at(-1)?.needs, ["checks"]);
    assert.deepEqual(steps[2]?.needs, []);
  });

  it("refuses a job the workflow does not have", () => {
    assert.throws(
      () => planWorkflow(sample, ["deploy"], databases, readAction),
      /no job named deploy/,
    );
  });
});

describe("the repository's workflow", () => {
  const steps = planWorkflow(
    readFileSync(".github/workflows/ci.yml", "utf8"),
    ["checks", "e2e"],
    databases,
    (action) => readFileSync(join(action, "action.yml"), "utf8"),
  );

  it("uses no action ci:local has no local meaning for", () => {
    assert.deepEqual(
      steps.filter((s) => s.skip?.startsWith("unknown")),
      [],
    );
  });

  it("runs the setup action's frozen install in each job that uses it", () => {
    const installs = steps.filter(
      (s) => s.setup && !s.skip && /pnpm install --frozen-lockfile/.test(s.command ?? ""),
    );
    assert.deepEqual(
      installs.map((s) => s.job),
      ["checks", "e2e"],
    );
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
  const steps = planWorkflow(sample, ["checks", "e2e"], databases, readAction);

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

describe("the setup action's Node check", () => {
  it("refuses a Node major other than the one the version file pins", () => {
    const check = planWorkflow(sample, ["checks"], databases, readAction).find((s) =>
      s.label.includes("actions/setup-node"),
    );
    const dir = mkdtempSync(join(tmpdir(), "ofrecord-setup-test-"));
    try {
      writeFileSync(join(dir, ".node-version"), "1\n");
      const result = spawnSync("bash", [...(check?.bash ?? []), "-c", check?.command ?? ""], {
        cwd: dir,
        encoding: "utf8",
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stdout, /\.node-version pins v1/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("planLocal", () => {
  const run: LocalRun = {
    databases: { e2e: databases.e2e },
    e2eName: "ofrecord_2_e2e",
    root: "/worktree",
    skipE2e: false,
    here: false,
    noCache: false,
    cacheDir: "/shared",
  };
  const plan = (over: Partial<LocalRun> = {}) => planLocal(sample, readAction, { ...run, ...over });

  it("recreates the browser tests' database before their job", () => {
    const steps = plan();
    const at = steps.findIndex((s) => s.id === "e2e.0");
    assert.equal(steps[at + 1]?.job, "e2e");
    assert.match(steps[at]?.command ?? "", /DROP DATABASE IF EXISTS "ofrecord_2_e2e"/);
  });

  it("gives every step the shared cache, --no-cache turbo's force, and --here neither", () => {
    for (const s of plan({ noCache: true }).filter((s) => s.id !== "e2e.0")) {
      assert.equal(s.env.TURBO_CACHE_DIR, "/shared", s.id);
      assert.equal(s.env.TURBO_FORCE, "true", s.id);
    }
    assert.ok(plan({ here: true }).every((s) => !("TURBO_CACHE_DIR" in s.env)));
  });

  it("skips the browser tests under --skip-e2e", () => {
    const e2e = plan({ skipE2e: true }).filter((s) => s.job === "e2e" && !s.skip);
    assert.deepEqual(e2e, []);
  });

  it("runs the setup under --from, but not under --here", () => {
    const setupRuns = (over: Partial<LocalRun>) =>
      plan({ from: "playwright", ...over })
        .filter((s) => s.setup && !s.skip)
        .map((s) => s.id);
    assert.deepEqual(setupRuns({}), ["checks.10.2", "checks.10.3"]);
    assert.deepEqual(setupRuns({ here: true }), []);
    assert.equal(
      byLabel(plan({ from: "playwright" }), "pnpm check").skip,
      "before --from playwright",
    );
  });
});

describe("a step after a failed job", () => {
  it("is skipped when a job it needs failed, and runs otherwise", () => {
    const e2e = planWorkflow(sample, ["e2e"], databases, readAction)[0] as PlannedStep;
    assert.equal(skipAfterFailure(e2e, new Set(["checks"])), "needs checks, which failed");
    assert.equal(skipAfterFailure(e2e, new Set(["oracle"])), undefined);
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
