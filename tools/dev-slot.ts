/**
 * Claims a slot for this checkout so several worktrees run at once against the one docker compose
 * stack. Keeps the slot `.env` names unless another worktree claims it, or takes the lowest one no
 * other worktree claims (the main worktree without one is slot 0, today's ports and databases).
 * Writes `.env` from `.env.example` with the slot's ports, databases, and public URL, keeping every
 * other value `.env` already sets, then creates the slot's two databases if they are missing.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

const readEnv = (dir: string): Record<string, string | undefined> => {
  const file = join(dir, ".env");
  return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
};
const slotOf = (dir: string, main: boolean): number | undefined => {
  const named = readEnv(dir).OFRECORD_SLOT;
  return named === undefined || named === "" ? (main ? 0 : undefined) : Number(named);
};

const here = process.cwd();
const worktrees = execFileSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" })
  .split("\n")
  .filter((line) => line.startsWith("worktree "))
  .map((line) => line.slice("worktree ".length));
const others = worktrees.flatMap((dir, i) => (dir === here ? [] : [slotOf(dir, i === 0)]));
const slot =
  slotOf(here, worktrees[0] === here) ??
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].find((n) => !others.includes(n));
if (slot === undefined || !Number.isInteger(slot) || slot < 0 || slot > 9)
  throw new Error("The slot must be a whole number from 0 to 9, and one must be free.");
if (others.includes(slot))
  throw new Error(
    `Slot ${slot} in .env is claimed by another worktree; remove OFRECORD_SLOT from .env and run again.`,
  );

const existing = readEnv(here);
const database = slot === 0 ? "ofrecord" : `ofrecord_${slot}`;
const databaseUrl = (name: string) => {
  const url = new URL(existing.DATABASE_URL ?? "postgres://ofrecord:ofrecord@localhost:5432");
  url.pathname = `/${name}`;
  return url.href;
};
const owned: Record<string, string> = {
  OFRECORD_SLOT: String(slot),
  WEB_PORT: String(3000 + 10 * slot),
  API_PORT: String(3001 + 10 * slot),
  DATABASE_URL: databaseUrl(database),
  OFRECORD_PUBLIC_URL: `http://localhost:${3000 + 10 * slot}`,
};

const example = readFileSync(join(here, ".env.example"), "utf8");
const listed = Object.keys(parseEnv(example));
const lines = example.split("\n").map((line) => {
  const key = /^([A-Z0-9_]+)=/.exec(line)?.[1];
  if (key === undefined) return line;
  const value = owned[key] ?? existing[key];
  return value === undefined ? line : `${key}=${value}`;
});
const extra = Object.entries(existing).filter(([key]) => !listed.includes(key));
// The slot's own variables are the checkout's, not the API's, so .env.example does not list them.
const slotLines = Object.entries(owned)
  .filter(([key]) => !listed.includes(key))
  .map(([key, value]) => `${key}=${value}`);
const body = [
  ...slotLines,
  ...lines,
  ...extra.filter(([key]) => !(key in owned)).map(([key, value]) => `${key}=${value}`),
].join("\n");
writeFileSync(join(here, ".env"), body.endsWith("\n") ? body : `${body}\n`);

const psql = (sql: string) =>
  execFileSync(
    "docker",
    ["compose", "exec", "-T", "postgres", "psql", "-U", "ofrecord", "-d", "postgres", "-Atc", sql],
    { encoding: "utf8" },
  ).trim();
for (const name of [database, `${database}_e2e`]) {
  if (psql(`SELECT 1 FROM pg_database WHERE datname = '${name}'`) === "1") continue;
  psql(`CREATE DATABASE ${name}`);
  console.log(`created database ${name}`);
}
console.log(
  `slot ${slot}: web ${owned.WEB_PORT}, API ${owned.API_PORT}, production process ${3100 + 10 * slot}, databases ${database} and ${database}_e2e`,
);
