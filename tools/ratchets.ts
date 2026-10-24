/**
 * The lists and budgets that may only shrink or fall (docs/interaction-standard.md, section 13,
 * the ramp): the files `apps/web/src/reveals.test.ts` lets still confirm in place or set
 * `aria-expanded` by hand, the files biome.json leaves out of the file-input and settings-Confirm
 * lints, and the press counts and layout shifts in `apps/web/e2e/budgets.json`. Each is compared
 * with origin/main's copy; one that grew fails, unless a commit on the branch says why with
 * `--accept-growth "<reason>"`, as `pnpm quality --accept-growth` does for its baselines. A file
 * main does not have yet is not compared.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

/** What a ratchet holds: each entry by its name, and its number (a count, or a budget). */
export type Ratchet = Record<string, number>;

/** The entries of a TypeScript array of strings named `name`, each counted once. */
function arrayIn(source: string, name: string): Ratchet {
  const block = new RegExp(`const ${name}[^=]*=\\s*\\[([^\\]]*)\\]`).exec(source)?.[1] ?? "";
  return Object.fromEntries([...block.matchAll(/"([^"]+)"/g)].map((m) => [m[1] ?? "", 1]));
}

/** The entries of a TypeScript record of numbers named `name`. */
function recordIn(source: string, name: string): Ratchet {
  const block = new RegExp(`const ${name}[^=]*=\\s*\\{([^}]*)\\}`).exec(source)?.[1] ?? "";
  return Object.fromEntries(
    [...block.matchAll(/"([^"]+)":\s*([\d.]+)/g)].map((m) => [m[1] ?? "", Number(m[2])]),
  );
}

/** The files an override leaves out of `plugin`, from biome.json's text; none while it has no such override. */
function exclusionsIn(config: string, plugin: string): Ratchet | undefined {
  const override = config.split(/\n\s*\{\n/).find((o) => o.includes(`${plugin}.grit`));
  if (override === undefined) return undefined;
  return Object.fromEntries(
    [...override.matchAll(/"!(apps\/[^"*]+\.tsx?)"/g)].map((m) => [m[1] ?? "", 1]),
  );
}

/** Every ratchet, by name, read from the files' text. */
export function ratchetsOf(files: {
  reveals: string | undefined;
  biome: string | undefined;
  budgets: string | undefined;
}): Record<string, Ratchet> {
  const out: Record<string, Ratchet> = {};
  if (files.reveals !== undefined) {
    out["inline confirmations"] = arrayIn(files.reveals, "INLINE_CONFIRM");
    out["hand-set aria-expanded"] = recordIn(files.reveals, "HAND_SET_EXPANDED");
  }
  if (files.biome !== undefined) {
    const inputs = exclusionsIn(files.biome, "file-input-multiple");
    const confirms = exclusionsIn(files.biome, "settings-confirm");
    if (inputs) out["single-file inputs"] = inputs;
    if (confirms) out["Confirm in settings"] = confirms;
  }
  if (files.budgets !== undefined) {
    const budgets = JSON.parse(files.budgets) as Record<string, unknown>;
    for (const [kind, values] of Object.entries(budgets))
      if (values && typeof values === "object") out[`budget: ${kind}`] = values as Ratchet;
  }
  return out;
}

/** What grew from `main` to `head`: an entry added, or a number risen. */
export function growth(main: Record<string, Ratchet>, head: Record<string, Ratchet>): string[] {
  const grown: string[] = [];
  for (const [name, now] of Object.entries(head)) {
    const was = main[name];
    if (!was) continue;
    for (const [entry, value] of Object.entries(now)) {
      const before = was[entry];
      if (before === undefined) grown.push(`${name}: ${entry} is new`);
      else if (value > before) grown.push(`${name}: ${entry} rose from ${before} to ${value}`);
    }
  }
  return grown;
}

/** Whether a commit message on the branch gives a reason for growth. */
export const accepted = (messages: string) => /--accept-growth\s+"[^"]+"/.test(messages);

const PATHS = {
  reveals: "apps/web/src/reveals.test.ts",
  biome: "biome.json",
  budgets: "apps/web/e2e/budgets.json",
} as const;

const git = (args: string[]) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

const onMain = (path: string) => {
  try {
    return git(["show", `origin/main:${path}`]);
  } catch {
    return undefined;
  }
};

if (import.meta.main) {
  const head = ratchetsOf({
    reveals: readFileSync(join(ROOT, PATHS.reveals), "utf8"),
    biome: readFileSync(join(ROOT, PATHS.biome), "utf8"),
    budgets: readFileSync(join(ROOT, PATHS.budgets), "utf8"),
  });
  const main = ratchetsOf({
    reveals: onMain(PATHS.reveals),
    biome: onMain(PATHS.biome),
    budgets: onMain(PATHS.budgets),
  });
  const grown = growth(main, head);
  const messages = git(["log", "origin/main..HEAD", "--format=%B"]);
  if (grown.length > 0 && !accepted(messages)) {
    console.error(
      `ratchets: these only shrink or fall; a commit gives the reason with --accept-growth "<reason>":\n  ${grown.join("\n  ")}`,
    );
    process.exit(1);
  }
  console.log(
    grown.length > 0
      ? `ratchets: grew with a reason given (${grown.length}).`
      : "ratchets: nothing grew against origin/main.",
  );
}
