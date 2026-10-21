import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  cacheDirectory,
  cacheKey,
  cachePrefix,
  restoreCache,
  saveCache,
  withLock,
} from "./turbo-cache.ts";

let scratch: string;
let cache: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "ofrecord-turbo-cache-test-"));
  cache = join(scratch, "cache");
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** A checkout's `.turbo` after a run: one artifact per task hash, `bytes` long each. */
function turboDir(name: string, files: Record<string, number>): string {
  const dir = join(scratch, name, ".turbo");
  mkdirSync(dir, { recursive: true });
  for (const [file, bytes] of Object.entries(files))
    writeFileSync(join(dir, file), "x".repeat(bytes));
  return dir;
}
const listing = (dir: string) => readdirSync(dir).sort();
const keys = () => listing(cache).filter((n) => n.startsWith(cachePrefix));

describe("the cache's place and key", () => {
  it("lives outside every checkout, or where OFRECORD_CI_CACHE says", () => {
    assert.equal(cacheDirectory({}, "/home/u"), "/home/u/.cache/ofrecord/ci-turbo");
    assert.equal(cacheDirectory({ OFRECORD_CI_CACHE: "/x" }, "/home/u"), "/x");
  });
  it("keys an entry by the commit, under the operating system's prefix", () => {
    assert.equal(cacheKey("abc"), `turbo-${process.platform}-abc`);
    assert.ok(cacheKey("abc").startsWith(cachePrefix));
  });
});

describe("restore", () => {
  it("is a miss on an empty cache, and leaves the checkout without .turbo", () => {
    const into = join(scratch, "checkout", ".turbo");
    assert.deepEqual(restoreCache(cache, cacheKey("a"), into), { hit: "miss" });
    assert.equal(existsSync(into), false);
  });

  it("takes the commit's own entry first, else the newest, as restore-keys does", () => {
    saveCache(cache, cacheKey("old"), turboDir("r1", { "h1.tar.zst": 1 }), { now: 1 });
    saveCache(cache, cacheKey("new"), turboDir("r2", { "h2.tar.zst": 1 }), { now: 2 });
    saveCache(cache, cacheKey("mid"), turboDir("r3", { "h3.tar.zst": 1 }), { now: 1.5 });

    const exact = join(scratch, "c1", ".turbo");
    assert.deepEqual(restoreCache(cache, cacheKey("old"), exact), {
      hit: "exact",
      key: cacheKey("old"),
    });
    assert.deepEqual(listing(exact), ["h1.tar.zst"]);

    const newest = join(scratch, "c2", ".turbo");
    assert.deepEqual(restoreCache(cache, cacheKey("unseen"), newest), {
      hit: "newest",
      key: cacheKey("new"),
    });
    assert.deepEqual(listing(newest), ["h2.tar.zst"]);
  });

  it("gives the checkout a copy: turbo writing there never changes the entry", () => {
    saveCache(cache, cacheKey("a"), turboDir("r", { "h1.tar.zst": 3 }));
    const into = join(scratch, "c", ".turbo");
    restoreCache(cache, cacheKey("a"), into);
    writeFileSync(join(into, "h1.tar.zst"), "changed");
    writeFileSync(join(into, "h2.tar.zst"), "new");
    assert.deepEqual(listing(join(cache, cacheKey("a"), "turbo")), ["h1.tar.zst"]);
    assert.equal(readFileSync(join(cache, cacheKey("a"), "turbo", "h1.tar.zst"), "utf8"), "xxx");
  });
});

describe("save", () => {
  it("writes the entry whole, and leaves no temporary directory or lock", () => {
    const saved = saveCache(
      cache,
      cacheKey("a"),
      turboDir("r", { "h1.tar.zst": 10, "h2.tar.zst": 5 }),
    );
    assert.deepEqual(saved, { saved: true, bytes: 15, evicted: [] });
    assert.deepEqual(listing(cache), [cacheKey("a")]);
    assert.deepEqual(listing(join(cache, cacheKey("a"))), ["entry.json", "turbo"]);
  });

  it("never overwrites an entry, as an exact hit on the key is not saved again", () => {
    saveCache(cache, cacheKey("a"), turboDir("r1", { "first.tar.zst": 1 }));
    const again = saveCache(cache, cacheKey("a"), turboDir("r2", { "second.tar.zst": 1 }));
    assert.equal(again.saved, false);
    assert.deepEqual(listing(join(cache, cacheKey("a"), "turbo")), ["first.tar.zst"]);
  });

  it("saves nothing when the run left no .turbo", () => {
    assert.equal(saveCache(cache, cacheKey("a"), join(scratch, "none")).saved, false);
    assert.equal(existsSync(cache), false);
  });

  it("removes what a save that died left behind", () => {
    mkdirSync(join(cache, "tmp-999999999-dead"), { recursive: true });
    mkdirSync(join(cache, cacheKey("unrecorded"), "turbo"), { recursive: true });
    saveCache(cache, cacheKey("a"), turboDir("r", { "h.tar.zst": 1 }));
    assert.deepEqual(listing(cache), [cacheKey("a")]);
  });
});

describe("the size bound", () => {
  it("evicts the least recently used entries past the limit, and keeps the one just saved", () => {
    const limitBytes = 25;
    saveCache(cache, cacheKey("a"), turboDir("a", { h: 10 }), { limitBytes, now: 1 });
    saveCache(cache, cacheKey("b"), turboDir("b", { h: 10 }), { limitBytes, now: 2 });
    // A restore marks `a` used, so `b` is now the least recently used.
    restoreCache(cache, cacheKey("a"), join(scratch, "c", ".turbo"), 3);
    const saved = saveCache(cache, cacheKey("c"), turboDir("c", { h: 10 }), { limitBytes, now: 4 });
    assert.deepEqual(saved, { saved: true, bytes: 10, evicted: [cacheKey("b")] });
    assert.deepEqual(keys(), [cacheKey("a"), cacheKey("c")].sort());

    const big = saveCache(cache, cacheKey("d"), turboDir("d", { h: 40 }), { limitBytes, now: 5 });
    assert.equal(big.saved && big.evicted.length, 2);
    assert.deepEqual(keys(), [cacheKey("d")]);
  });
});

describe("the lock", () => {
  it("is held for the work and released after it, even when the work throws", () => {
    withLock(cache, () => assert.ok(existsSync(join(cache, ".lock"))));
    assert.equal(existsSync(join(cache, ".lock")), false);
    assert.throws(
      () =>
        withLock(cache, () => {
          throw new Error("boom");
        }),
      /boom/,
    );
    assert.equal(existsSync(join(cache, ".lock")), false);
  });

  it("waits on a live holder, however old its lock, and breaks one an exited run left", () => {
    const lock = join(cache, ".lock");
    const hold = (pid: string, ageMs: number) => {
      mkdirSync(lock, { recursive: true });
      writeFileSync(join(lock, "pid"), pid);
      const at = new Date(Date.now() - ageMs);
      utimesSync(lock, at, at);
    };
    hold(String(process.pid), 60_000);
    assert.throws(() => withLock(cache, () => 1, 300), /stayed locked/);

    const exited = spawnSync("node", ["-e", "process.stdout.write(String(process.pid))"], {
      encoding: "utf8",
    }).stdout;
    // Fresh, it may be a new holder's that followed the exited one: this run waits.
    hold(exited, 0);
    assert.throws(() => withLock(cache, () => 1, 300), /stayed locked/);
    hold(exited, 10_000);
    assert.equal(
      withLock(cache, () => 2, 300),
      2,
    );
  });

  it("keeps the cache whole while several runs save and evict at once", async () => {
    const script = join(scratch, "save.ts");
    writeFileSync(
      script,
      [
        `import { saveCache } from ${JSON.stringify(join(import.meta.dirname, "turbo-cache.ts"))};`,
        "const [cache, key, from] = process.argv.slice(2);",
        "const saved = saveCache(cache, key, from, { limitBytes: 3 * 4096 + 1 });",
        "process.stdout.write(String(saved.saved));",
      ].join("\n"),
    );
    const run = (names: string[]) =>
      Promise.all(
        names.map((name, i) => {
          const from = turboDir(`${name}${i}`, { [`${name}-1`]: 4096, [`${name}-2`]: 0 });
          return new Promise<string>((done) => {
            const child = spawn("node", [script, cache, cacheKey(name), from]);
            let out = "";
            child.stdout.on("data", (chunk) => {
              out += chunk;
            });
            child.on("close", () => done(out));
          });
        }),
      );
    // Three saves of one commit at once: exactly one is saved, and the others keep it.
    assert.deepEqual((await run(["a", "a", "a"])).sort(), ["false", "false", "true"]);
    // Five commits at once, past a limit of three entries.
    await run(["b", "c", "d", "e", "f"]);
    assert.deepEqual(
      listing(cache).filter((n) => !n.startsWith(cachePrefix)),
      [],
      "no lock or temporary directory is left",
    );
    assert.ok(keys().length <= 3, "the size bound held");
    for (const key of keys()) {
      const name = key.slice(cachePrefix.length);
      assert.deepEqual(listing(join(cache, key, "turbo")), [`${name}-1`, `${name}-2`]);
      assert.equal(JSON.parse(readFileSync(join(cache, key, "entry.json"), "utf8")).key, key);
    }
  });
});
