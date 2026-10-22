import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { contracts } from "./adapter-contracts.ts";

const SCRIPT = join(import.meta.dirname, "adapter-contracts.ts");

/** `adapter-contracts.ts` in a repository of `files` beside a ports package declaring every port. */
function check(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "ofrecord-contracts-"));
  try {
    const ports = Object.keys(contracts)
      .map((name) =>
        name === "StoragePort"
          ? "export interface StoragePort {\n  put(key: string): Promise<void>;\n  get(key: string): Promise<string>;\n}"
          : `export interface ${name} {\n  ${name.toLowerCase()}(): void;\n}`,
      )
      .join("\n");
    const all = { "packages/ports/src/index.ts": `${ports}\n`, ...files };
    for (const [path, text] of Object.entries(all)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const run = spawnSync("node", [SCRIPT], { cwd: root, encoding: "utf8" });
    return { status: run.status, out: run.stdout + run.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const IMPORT = 'import type { StoragePort } from "@ofrecord/ports";\n';
const METHODS = 'put: async (_key: string) => {}, get: async (_key: string) => ""';

describe("adapter-contracts", () => {
  it("passes an adapter whose package runs the port's contract on it", () => {
    const { status, out } = check({
      "packages/adapters/zz/src/storage.ts": `${IMPORT}export function zzStorage(): StoragePort {\n  return { ${METHODS} };\n}\n`,
      "packages/adapters/zz/src/storage.test.ts": 'storageContract("zz", () => zzStorage());\n',
      "packages/adapters/zz/src/helper.ts":
        "export function helper(): Record<string, string> {\n  return {};\n}\n",
    });
    assert.equal(status, 0, out);
    assert.match(out, /1 adapters and fakes run their contract suites: zzStorage/);
  });

  it("finds a class, a factory with no return type, and a satisfies, by their types", () => {
    const { status, out } = check({
      "packages/adapters/zz/src/class.ts": `${IMPORT}export class ZzBucket implements StoragePort {\n  async put(_key: string) {}\n  async get(_key: string) {\n    return "";\n  }\n}\n`,
      "packages/adapters/zz/src/bare.ts": `export function makeBlobs() {\n  return { ${METHODS} };\n}\n`,
      "packages/adapters/zz/src/satisfied.ts": `${IMPORT}export const createBucket = () => ({ ${METHODS} }) satisfies StoragePort;\n`,
      "packages/service/src/testing/fake.ts": `export const fakeBucket = async () => ({ ${METHODS} });\n`,
    });
    assert.equal(status, 1);
    for (const name of ["ZzBucket", "makeBlobs", "createBucket", "fakeBucket"])
      assert.ok(
        out.includes(`${name} implements StoragePort but no test runs storageContract(...)`),
        `${name}\n${out}`,
      );
  });

  it("refuses a module it cannot resolve, whose types would read as any and implement nothing", () => {
    const { status, out } = check({
      "packages/adapters/zz/src/lost.ts":
        'import { make } from "./gone.ts";\n\nexport const zzLost = make();\n',
    });
    assert.equal(status, 1);
    assert.match(out, /cannot resolve:[\s\S]*lost\.ts: Cannot find module '\.\/gone\.ts'/);
  });
});
