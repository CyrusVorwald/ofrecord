/**
 * `pnpm quality` in a temporary repository: each of its checks on fixtures, and every form of
 * suppression comment Biome honours, so a function hidden by any of them is a site.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { describe, it } from "node:test";
import { serviceKernel } from "./lib/service-kernel.ts";

const SCRIPT = join(import.meta.dirname, "quality.ts");
const RULE = ["lint", "complexity", "noExcessiveCognitiveComplexity"].join("/");
/** The repository's biome.json, but for the modules it lets sit in a cycle, which no fixture holds. */
const withCycleAllowance = (includes: string[]) => {
  const config = JSON.parse(readFileSync(join(import.meta.dirname, "../biome.json"), "utf8")) as {
    overrides: { linter?: { rules?: { suspicious?: { noImportCycles?: unknown } } } }[];
  };
  const others = config.overrides.filter((o) => !o.linter?.rules?.suspicious?.noImportCycles);
  const allowance = {
    includes,
    linter: {
      rules: {
        suspicious: { noImportCycles: { level: "error", options: { ignoreTypes: true } } },
      },
    },
  };
  return JSON.stringify({ ...config, overrides: [...others, allowance] });
};
const realBiome = withCycleAllowance([]);
const commandScore = "packages/ui/src/lib/command-score.ts";

/** A function Biome scores 35, its head the given line. */
const complex = (head: string) => {
  const ifs = Array.from(
    { length: 8 },
    (_, i) => `    if (x > ${i}) { if (x % 2) n++; else n--; }`,
  );
  return `${head}\n  let n = 0;\n  for (const x of xs) {\n${ifs.join("\n")}\n  }\n  return n;\n}\n`;
};
const HEAD = "export function complex(xs: number[]): number {";
const SITE = `packages/service/src/zz.ts: ${HEAD}`;

interface Baseline {
  complexitySuppressions?: string[];
  scores?: Record<string, number>;
  pluginSuppressions?: string[];
  complexityOff?: Record<string, string>;
}

/**
 * `quality.ts` run in a repository of `files`, with this baseline; its exit status and output. Each
 * kernel module exists, importing nothing, unless `files` gives it, or leaves it out with null.
 */
function quality(files: Record<string, string | null>, baseline: Baseline = {}, biome = realBiome) {
  const root = mkdtempSync(join(tmpdir(), "ofrecord-quality-"));
  try {
    const all: Record<string, string | null> = {
      ...Object.fromEntries(serviceKernel.map((f) => [f, "export {};\n"])),
      "biome.json": biome,
      "tools/jscpd-baseline.json": `${JSON.stringify({ version: 1, fingerprints: {} })}\n`,
      "tools/quality-baseline.json": `${JSON.stringify({
        date: "2026-10-22",
        reason: "test",
        complexitySuppressions: [],
        scores: {},
        pluginSuppressions: [],
        complexityOff: { [commandScore]: "cmdk's scoring" },
        ...baseline,
      })}\n`,
      "packages/adapters/local/src/index.ts": "export const local = 1;\n",
      [commandScore]: "export const score = 1;\n",
      "packages/ui/src/index.ts": 'export * from "./lib/command-score.ts";\n',
      ...files,
    };
    for (const [path, text] of Object.entries(all)) {
      if (text === null) continue;
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    spawnSync("git", ["init", "--quiet"], { cwd: root });
    const run = spawnSync("node", [SCRIPT], { cwd: root, encoding: "utf8" });
    return { status: run.status, out: run.stdout + run.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("quality's suppressions", () => {
  const baselined = { complexitySuppressions: [SITE], scores: { [SITE]: 35 } };

  it("passes a suppressed function its baseline lists at its score", () => {
    const { status, out } = quality(
      { "packages/service/src/zz.ts": `// biome-ignore ${RULE}: baseline\n${complex(HEAD)}` },
      baselined,
    );
    assert.equal(status, 0, out);
  });

  it("finds a site under every form of comment that hides it", () => {
    const forms = {
      "the rule": `// biome-ignore ${RULE}: x\n${complex(HEAD)}`,
      "its group": `// biome-ignore lint/complexity: x\n${complex(HEAD)}`,
      "the whole linter": `// biome-ignore lint: x\n${complex(HEAD)}`,
      "a block comment": `/* biome-ignore ${RULE}: x */\n${complex(HEAD)}`,
      "the whole file": `// biome-ignore-all ${RULE}: x\n\n${complex(HEAD)}`,
      "a range": `// biome-ignore-start ${RULE}: x\n${complex(HEAD)}// biome-ignore-end ${RULE}: x\n`,
    };
    for (const [form, text] of Object.entries(forms)) {
      const { status, out } = quality({ "packages/service/src/zz.ts": text });
      assert.equal(status, 1, `${form}: ${out}`);
      assert.ok(out.includes(SITE), `${form}: ${out}`);
    }
  });

  it("fails a score that rose, and a baselined site that is gone", () => {
    const rose = quality(
      { "packages/service/src/zz.ts": `// biome-ignore ${RULE}: x\n${complex(HEAD)}` },
      { complexitySuppressions: [SITE], scores: { [SITE]: 20 } },
    );
    assert.equal(rose.status, 1);
    assert.match(rose.out, /grew past their baselined score[\s\S]*\(20 to 35\)/);
    const gone = quality({ "packages/service/src/zz.ts": "export const simple = 1;\n" }, baselined);
    assert.equal(gone.status, 1);
    assert.match(gone.out, /Baselined suppressions are gone/);
  });

  it("fails a banned word a plugin suppression hides", () => {
    const { status, out } = quality({
      "packages/schemas/src/zz.ts":
        "export const s = {\n  // biome-ignore lint/plugin: x\n  next_step: 1,\n};\n",
    });
    assert.equal(status, 1);
    assert.ok(out.includes("packages/schemas/src/zz.ts:"), out);
  });

  it("fails an override that turns the rule off unless the baseline gives its reason", () => {
    const biome = JSON.parse(realBiome) as { overrides: unknown[] };
    biome.overrides.push({
      includes: ["packages/service/src/zz.ts"],
      linter: { rules: { complexity: { noExcessiveCognitiveComplexity: "off" } } },
    });
    const { status, out } = quality(
      { "packages/service/src/zz.ts": complex(HEAD) },
      {},
      JSON.stringify(biome),
    );
    assert.equal(status, 1);
    assert.match(out, /turns the complexity rule off[\s\S]*packages\/service\/src\/zz\.ts/);
  });
});

describe("quality's clones and ui modules", () => {
  const body = [
    "export function clone(items: { name: string; count: number }[]): string[] {",
    "  const out: string[] = [];",
    "  for (const item of items) {",
    "    if (item.count > 1) {",
    '      out.push(item.name + " (" + item.count + ")");',
    "    } else if (item.count === 1) {",
    "      out.push(item.name.toUpperCase());",
    "    } else {",
    '      out.push("no " + item.name);',
    "    }",
    "  }",
    "  return out.sort((a, b) => a.localeCompare(b));",
    "}",
    "",
  ].join("\n");

  it("fails a clone in the source, never one in a test", () => {
    const { status, out } = quality({
      "packages/service/src/zz_a.ts": body,
      "packages/service/src/zz_b.ts": body,
      "packages/service/src/zz.test.ts": body,
    });
    assert.equal(status, 1);
    assert.ok(out.includes("zz_a.ts") && out.includes("zz_b.ts"), out);
    assert.ok(!out.includes("zz.test.ts"), out);
  });

  it("fails a ui module nothing imports", () => {
    const { status, out } = quality({
      "packages/ui/src/components/zz-unused.tsx": "export const Unused = () => null;\n",
    });
    assert.equal(status, 1);
    assert.match(
      out,
      /ui modules nothing imports:\n {2}packages\/ui\/src\/components\/zz-unused\.tsx/,
    );
  });
});

describe("quality's cycle allowance", () => {
  const a = "packages/service/src/zz_a.ts";
  const b = "packages/service/src/zz_b.ts";
  const pair = {
    [a]: 'import type { B } from "./zz_b.ts";\nexport type A = { b?: B };\n',
    [b]: 'import type { A } from "./zz_a.ts";\nexport type B = { a?: A };\n',
  };

  it("passes the modules it lists while they are still in a cycle", () => {
    const { status, out } = quality(pair, {}, withCycleAllowance([a, b]));
    assert.equal(status, 0, out);
  });

  it("fails a listed module that is in no cycle now, so the list only shrinks", () => {
    const { status, out } = quality(
      { ...pair, "packages/service/src/zz_c.ts": "export const c = 1;\n" },
      {},
      withCycleAllowance([a, b, "packages/service/src/zz_c.ts"]),
    );
    assert.equal(status, 1);
    assert.match(
      out,
      /in none now; take them out of that override:\n {2}packages\/service\/src\/zz_c\.ts$/m,
    );
  });
});

describe("quality's service kernel", () => {
  const [kernel = "", other = ""] = serviceKernel;
  it("passes a kernel module that imports only kernel modules", () => {
    const { status, out } = quality({
      [kernel]: `import { a } from "${relative(other, kernel)}";\nexport const b = a;\n`,
    });
    assert.equal(status, 0, out);
  });

  it("fails a kernel module that reaches a feature by a side-effect, dynamic or type-position import", () => {
    const { status, out } = quality({
      "packages/service/src/registry/context.ts": [
        'import "../views/zz.ts";',
        'export const load = () => import("../webhooks/zz.ts");',
        'export type T = import("../inbox/zz.ts").T;',
        "",
      ].join("\n"),
      "packages/service/src/views/zz.ts": "export {};\n",
      "packages/service/src/webhooks/zz.ts": "export const b = 1;\n",
      "packages/service/src/inbox/zz.ts": "export type T = number;\n",
    });
    assert.equal(status, 1);
    for (const target of ["views", "webhooks", "inbox"])
      assert.match(
        out,
        new RegExp(`registry/context\\.ts imports packages/service/src/${target}/zz\\.ts`),
      );
  });

  it("fails a kernel module that imports a feature, by value or by type", () => {
    const { status, out } = quality({
      "packages/service/src/registry/context.ts":
        'import type { A } from "../views/zz.ts";\nimport { b } from "../webhooks/zz.ts";\nexport const c: A = b;\n',
      "packages/service/src/views/zz.ts": "export type A = number;\n",
      "packages/service/src/webhooks/zz.ts": "export const b = 1;\n",
    });
    assert.equal(status, 1);
    assert.match(out, /registry\/context\.ts imports packages\/service\/src\/views\/zz\.ts/);
    assert.match(out, /registry\/context\.ts imports packages\/service\/src\/webhooks\/zz\.ts/);
  });

  it("fails a listed kernel module that does not exist, so a rename keeps the rule", () => {
    const { status, out } = quality({ [kernel]: null });
    assert.equal(status, 1);
    assert.match(out, /lists modules that do not exist:\n {2}packages\/service\/src\//);
  });
});

/** The import of `to` written from `from`, as a relative specifier. */
function relative(to: string, from: string): string {
  const path = posix.relative(posix.dirname(from), to);
  return path.startsWith(".") ? path : `./${path}`;
}
