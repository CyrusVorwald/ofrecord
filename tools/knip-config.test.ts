/**
 * The one knip setting whose outcome this repository decides: `includeEntryExports` on the
 * packages whose every module is an entry (knip.json), so an export of `packages/schemas` that
 * nothing reads is reported though its `exports` wildcard makes the module an entry, and one of
 * `packages/engine` though its index re-exports the module whole, and of that index itself, and one of `packages/ui`'s own
 * modules, while the components shadcn ships keep every export whole. knip's own detection is
 * knip's to test.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

const ROOT = join(import.meta.dirname, "..");

describe("knip.json", () => {
  it("reports an export nothing reads of a schemas, engine, or ui module of our own, its module an entry", () => {
    const root = mkdtempSync(join(tmpdir(), "ofrecord-knip-"));
    try {
      cpSync(join(ROOT, "knip.json"), join(root, "knip.json"));
      const files: Record<string, string> = {
        "package.json": JSON.stringify({ name: "zz", private: true, type: "module" }),
        "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
        "packages/schemas/package.json": JSON.stringify({
          name: "@ofrecord/schemas",
          type: "module",
          exports: { ".": "./src/index.ts", "./*": "./src/*.ts" },
        }),
        "packages/schemas/src/index.ts": 'export { used } from "./shapes.ts";\n',
        "packages/schemas/src/shapes.ts": "export const used = 1;\nexport const unread = 2;\n",
        "packages/engine/package.json": JSON.stringify({
          name: "@ofrecord/engine",
          type: "module",
          exports: { ".": "./src/index.ts" },
          dependencies: { "@ofrecord/schemas": "workspace:*", "@ofrecord/ui": "workspace:*" },
        }),
        "packages/engine/src/index.ts": [
          'import { used } from "@ofrecord/schemas";',
          'import { Dialog } from "@ofrecord/ui/components/dialog";',
          'import { Tip } from "@ofrecord/ui/components/tip";',
          'import { score } from "@ofrecord/ui/lib/score";',
          "",
          "export const read = [used, Tip, Dialog, score];",
          'export * from "./part.ts";',
          "",
        ].join("\n"),
        "packages/engine/src/part.ts": "export const unreadPart = 1;\n",
        "packages/ui/package.json": JSON.stringify({
          name: "@ofrecord/ui",
          type: "module",
          exports: { "./components/*": "./src/components/*.tsx", "./lib/*": "./src/lib/*.ts" },
        }),
        "packages/ui/src/components/tip.tsx":
          "export const Tip = 1;\nexport const unreadOwn = 2;\n",
        "packages/ui/src/components/dialog.tsx":
          "export const Dialog = 1;\nexport const DialogPortal = 2;\n",
        "packages/ui/src/lib/score.ts": "export const score = 1;\nexport const unreadLib = 2;\n",
      };
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      spawnSync("git", ["init", "--quiet"], { cwd: root });
      const run = spawnSync(
        join(ROOT, "node_modules/.bin/knip"),
        ["--reporter", "json", "--no-exit-code", "--include", "exports"],
        { cwd: root, encoding: "utf8" },
      );
      const { issues } = JSON.parse(run.stdout) as {
        issues: { file: string; exports: { name: string }[] }[];
      };
      const unused = issues.flatMap((i) => i.exports.map((e) => `${i.file}: ${e.name}`));
      assert.deepEqual(
        unused.sort(),
        [
          // The index is held too: it re-exports only, so a value declared there that nothing reads is reported.
          "packages/engine/src/index.ts: read",
          "packages/engine/src/part.ts: unreadPart",
          "packages/schemas/src/shapes.ts: unread",
          "packages/ui/src/components/tip.tsx: unreadOwn",
          "packages/ui/src/lib/score.ts: unreadLib",
        ],
        run.stderr,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
