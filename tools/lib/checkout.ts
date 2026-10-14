/**
 * The clean checkout `pnpm ci:local` runs in (tools/ci-local.ts), as `actions/checkout` gives a
 * GitHub runner the commit and nothing else: a file never added, a change not committed, and a
 * `.env` are all left out, so what passes here passes in CI.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout.trimEnd();
}

/** The paths the worktree holds that its commit does not: changed, staged, or untracked. */
export const uncommitted = (root: string): string[] =>
  git(root, "status", "--porcelain", "--untracked-files=all")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(3));

/**
 * The commit at `root`'s HEAD, checked out alone in a new directory under `parent`: a clone that
 * shares the repository's objects, so nothing is copied, and leaves the worktree, its index, and
 * the repository's list of worktrees as they were.
 */
export function cleanCheckout(root: string, parent = tmpdir()): { dir: string; sha: string } {
  const sha = git(root, "rev-parse", "HEAD").trim();
  const dir = mkdtempSync(join(parent, `ofrecord-ci-${sha.slice(0, 8)}-`));
  git(root, "clone", "--quiet", "--shared", "--no-checkout", root, dir);
  git(dir, "checkout", "--quiet", "--detach", sha);
  return { dir, sha };
}

/**
 * What the setup action does on a runner, here: the Node major `.node-version` pins, and the frozen
 * install, which fails on a lockfile that does not match the manifests.
 */
export const SETUP_COMMAND = [
  'required="v$(cut -d. -f1 .node-version)"',
  'running="$(node --version | cut -d. -f1)"',
  '[ "$running" = "$required" ] || { echo "Node $running runs here; .node-version pins $required."; exit 1; }',
  "pnpm install --frozen-lockfile --prefer-offline",
].join("\n");
