import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { cleanCheckout, uncommitted } from "./checkout.ts";

const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
};

describe("cleanCheckout", () => {
  let root: string;
  let parent: string;
  before(() => {
    root = mkdtempSync(join(tmpdir(), "ofrecord-checkout-test-"));
    parent = mkdtempSync(join(tmpdir(), "ofrecord-checkout-parent-"));
    git(root, "init", "--quiet", "--initial-branch=main");
    git(root, "config", "user.email", "test@example.com");
    git(root, "config", "user.name", "Test");
    writeFileSync(join(root, "committed.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "staged.ts"), "export const s = 1;\n");
    git(root, "add", "committed.ts");
    git(root, "commit", "--quiet", "-m", "first");
    // What CI would never see: a staged file, an edit not committed, a file never added, and .env.
    git(root, "add", "staged.ts");
    writeFileSync(join(root, "committed.ts"), "export const a = 2;\n");
    writeFileSync(join(root, "untracked.ts"), "export const u = 1;\n");
    writeFileSync(join(root, ".env"), "DATABASE_URL=x\n");
  });
  after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(parent, { recursive: true, force: true });
  });

  it("names every path the commit does not hold", () => {
    assert.deepEqual(uncommitted(root).sort(), [
      ".env",
      "committed.ts",
      "staged.ts",
      "untracked.ts",
    ]);
  });

  it("checks out the commit alone: no staged, changed, untracked, or ignored file", () => {
    const { dir, sha } = cleanCheckout(root, parent);
    assert.match(sha, /^[0-9a-f]{40}$/);
    assert.equal(readFileSync(join(dir, "committed.ts"), "utf8"), "export const a = 1;\n");
    for (const left of ["staged.ts", "untracked.ts", ".env"]) {
      assert.equal(existsSync(join(dir, left)), false, `${left} is left out`);
    }
    // The worktree is as it was.
    assert.equal(readFileSync(join(root, "committed.ts"), "utf8"), "export const a = 2;\n");
    assert.equal(uncommitted(root).length, 4);
  });
});
