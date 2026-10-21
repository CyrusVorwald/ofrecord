/**
 * Turbo's cache between `pnpm ci:local` runs, kept as CI's `actions/cache` step keeps `.turbo`
 * (.github/workflows/ci.yml): one entry per commit, keyed `turbo-<os>-<sha>`, restored by the exact
 * key or else the newest entry, saved only after the checks job passed, never overwritten once
 * saved, and the least recently used entries evicted past a size limit, 10 GB as GitHub's. The
 * entries live outside every checkout, so each run starts from a clean checkout and a warm cache.
 *
 * Several worktrees run ci:local at once, so a save writes into a temporary directory and renames
 * it into place, and one lock covers restore's copy and save's rename and eviction: an entry is
 * never removed while another run copies it. Copies are clones where the file system has them
 * (APFS, btrfs, XFS), so an entry costs almost no disk until turbo writes to it.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** GitHub evicts a repository's caches past 10 GB, least recently used first. */
const LIMIT_BYTES = 10 * 1024 ** 3;
const ENTRY_FILE = "entry.json";
const LOCK = ".lock";

interface Entry {
  key: string;
  created: number;
  used: number;
  bytes: number;
}

/** The cache directory: `OFRECORD_CI_CACHE`, or `~/.cache/ofrecord/ci-turbo`. */
export const cacheDirectory = (env: NodeJS.ProcessEnv, home: string): string =>
  env.OFRECORD_CI_CACHE || join(home, ".cache", "ofrecord", "ci-turbo");

/** CI's `restore-keys`: every entry for this operating system. */
export const cachePrefix = `turbo-${process.platform}-`;
/** CI's `key`: one entry per commit. */
export const cacheKey = (sha: string): string => `${cachePrefix}${sha}`;

/** Copies a directory tree, as a clone where the file system can, else byte by byte. */
function copyTree(from: string, to: string): void {
  const args =
    process.platform === "darwin" ? ["-cR", from, to] : ["-R", "--reflink=auto", from, to];
  if (spawnSync("cp", args, { stdio: "ignore" }).status === 0) return;
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
}

/** Apparent bytes under a directory, as GitHub counts an archive's size. */
function sizeOf(dir: string): number {
  let bytes = 0;
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    const stat = lstatSync(join(dir, name));
    if (stat.isFile()) bytes += stat.size;
  }
  return bytes;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Whether a lock is left by a run that is gone: its holder has exited, or it never got a pid, and
 * it is older than a live run would leave it unwritten. The age matters: a holder that released
 * and exited while this run read its pid may already have been followed by a new holder, whose
 * lock is fresh.
 */
function abandoned(lock: string): boolean {
  const pidFile = join(lock, "pid");
  const holder = readIfExists(pidFile);
  let age: number;
  try {
    age = Date.now() - statSync(lock).mtimeMs;
  } catch {
    return false;
  }
  if (holder === undefined) return age > 60_000;
  return age > 5_000 && !alive(Number(holder)) && readIfExists(pidFile) === holder;
}

/**
 * Runs `work` holding the cache's lock: a directory, since `mkdir` either makes it or fails, with
 * the holder's pid inside. A lock its holder abandoned is broken; one held longer than
 * `timeoutMs` by a live run fails this one.
 */
export function withLock<T>(dir: string, work: () => T, timeoutMs = 10 * 60_000): T {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, LOCK);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, "pid"), String(process.pid));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (abandoned(lock)) {
        rmSync(lock, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error(`The turbo cache at ${dir} stayed locked.`);
      pause(200);
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function readIfExists(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function entries(dir: string): Entry[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const text = name.startsWith(cachePrefix)
      ? readIfExists(join(dir, name, ENTRY_FILE))
      : undefined;
    return text ? [JSON.parse(text) as Entry] : [];
  });
}

const writeEntry = (dir: string, entry: Entry) =>
  writeFileSync(join(dir, entry.key, ENTRY_FILE), `${JSON.stringify(entry)}\n`);

export type Restored = { hit: "exact" | "newest"; key: string } | { hit: "miss" };

/**
 * Restores `.turbo` into `into` (which must not exist yet): the entry for `key`, else the newest
 * entry for this operating system, as `restore-keys` picks one. The entry is marked used.
 */
export function restoreCache(dir: string, key: string, into: string, now = Date.now()): Restored {
  return withLock(dir, () => {
    const all = entries(dir);
    const exact = all.find((e) => e.key === key);
    const chosen = exact ?? all.sort((a, b) => b.created - a.created)[0];
    if (!chosen) return { hit: "miss" };
    copyTree(join(dir, chosen.key, "turbo"), into);
    writeEntry(dir, { ...chosen, used: now });
    return { hit: exact ? "exact" : "newest", key: chosen.key };
  });
}

export type Saved =
  | { saved: true; bytes: number; evicted: string[] }
  | { saved: false; why: string };

/**
 * Saves `from` as the entry for `key`, as the cache action's post step does after a job that
 * passed: an entry that exists is kept as it is, the copy is renamed into place whole, and then
 * the least recently used entries are evicted until the rest fit in `limitBytes`. The entry just
 * saved always stays.
 */
export function saveCache(
  dir: string,
  key: string,
  from: string,
  { limitBytes = LIMIT_BYTES, now = Date.now() } = {},
): Saved {
  if (!existsSync(from)) return { saved: false, why: `${from} does not exist` };
  if (existsSync(join(dir, key, ENTRY_FILE)))
    return { saved: false, why: `${key} is saved already, and an entry is never overwritten` };
  mkdirSync(dir, { recursive: true });
  const temporary = join(dir, `tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  try {
    mkdirSync(temporary);
    copyTree(from, join(temporary, "turbo"));
    const entry: Entry = { key, created: now, used: now, bytes: sizeOf(join(temporary, "turbo")) };
    writeFileSync(join(temporary, ENTRY_FILE), `${JSON.stringify(entry)}\n`);
    return withLock(dir, (): Saved => {
      if (existsSync(join(dir, key)))
        return { saved: false, why: `another run saved ${key} first` };
      renameSync(temporary, join(dir, key));
      return { saved: true, bytes: entry.bytes, evicted: evict(dir, key, limitBytes) };
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

/**
 * Under the lock: removes the least recently used entries past `limitBytes`, keeping `keep`, and
 * what a save that died left behind (a temporary directory of an exited run, an entry with no
 * record).
 */
function evict(dir: string, keep: string, limitBytes: number): string[] {
  for (const name of readdirSync(dir)) {
    const pid = /^tmp-(\d+)-/.exec(name)?.[1];
    const orphan = pid !== undefined && !alive(Number(pid));
    const unrecorded = name.startsWith(cachePrefix) && !existsSync(join(dir, name, ENTRY_FILE));
    if (orphan || unrecorded) rmSync(join(dir, name), { recursive: true, force: true });
  }
  // The entry just saved counts first: its time is when its copy began, and runs that saved during
  // the copy are newer by the clock but not by the order the lock gave them.
  const byUse = entries(dir).sort(
    (a, b) => Number(b.key === keep) - Number(a.key === keep) || b.used - a.used,
  );
  let total = 0;
  const evicted: string[] = [];
  for (const entry of byUse) {
    total += entry.bytes;
    if (entry.key === keep || total <= limitBytes) continue;
    rmSync(join(dir, entry.key), { recursive: true, force: true });
    total -= entry.bytes;
    evicted.push(entry.key);
  }
  return evicted;
}
