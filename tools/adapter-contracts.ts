/**
 * Every adapter that implements a port with a contract suite runs that suite (ADR 0006: ports are
 * designed to the least-capable provider, and the suite is what says an adapter meets the port).
 * A source file under packages/adapters/<name>/src that returns StoragePort, KmsPort, or
 * DocumentSourcePort must have a test in the same package calling the matching contract.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const contracts: Record<string, string> = {
  StoragePort: "storageContract(",
  KmsPort: "kmsContract(",
  DocumentSourcePort: "documentSourceContract(",
};

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.ts$/.test(name)) yield path;
  }
}

const failures: string[] = [];
let checked = 0;
for (const adapter of readdirSync("packages/adapters")) {
  const src = join("packages/adapters", adapter, "src");
  if (!statSync(src, { throwIfNoEntry: false })?.isDirectory()) continue;
  const all = [...files(src)];
  const tests = all.filter((f) => f.endsWith(".test.ts")).map((f) => readFileSync(f, "utf8"));
  for (const file of all.filter((f) => !f.endsWith(".test.ts"))) {
    const text = readFileSync(file, "utf8");
    for (const [port, call] of Object.entries(contracts)) {
      if (!new RegExp(`\\): ${port}\\b`).test(text)) continue;
      checked++;
      if (!tests.some((t) => t.includes(call))) failures.push(`${file}: ${port} without ${call})`);
    }
  }
}
if (failures.length) {
  console.error(`Adapters without their contract suite:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`adapter-contracts: ${checked} adapters run their contract suites`);
