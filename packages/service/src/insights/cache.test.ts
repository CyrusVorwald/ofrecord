import { describe, expect, it } from "vitest";
import { answerSize, ByteLru, CACHE_BYTES } from "./cache.ts";
import type { Answer } from "./compute.ts";

const HOUR = 3_600_000;

/**
 * The insights cache's class (R2-1), held to the bugs `lru-cache`'s history records: an update
 * counts its new size; a value over the bound is refused and drops any older one under its key; a
 * size that is no number never enters the count; evicted values go; a walk of the keys survives a
 * delete; a clock at zero is a clock; and time comes from a clock the caller gives, never one read
 * when the module loads (work/runtime/lru-cache.md).
 */

/** A cache over strings, each counted as its length, on a clock the test moves. */
function make(maxBytes: number) {
  const clock = { t: 1_000 };
  const cache = new ByteLru<string, string>({
    maxBytes,
    sizeOf: (v) => v.length,
    now: () => clock.t,
  });
  return { cache, clock };
}

describe("eviction order", () => {
  it("drops the least recently used first", () => {
    const { cache } = make(3);
    cache.set("a", "1", HOUR);
    cache.set("b", "1", HOUR);
    cache.set("c", "1", HOUR);
    cache.set("d", "1", HOUR);
    expect([...cache.keys()]).toEqual(["b", "c", "d"]);
  });

  it("a read makes a key the newest, so the next oldest goes", () => {
    const { cache } = make(3);
    cache.set("a", "1", HOUR);
    cache.set("b", "1", HOUR);
    cache.set("c", "1", HOUR);
    expect(cache.get("a")).toBe("1");
    cache.set("d", "1", HOUR);
    expect([...cache.keys()]).toEqual(["c", "a", "d"]);
    expect(cache.get("b")).toBeUndefined();
  });

  it("a miss does not change the order", () => {
    const { cache } = make(2);
    cache.set("a", "1", HOUR);
    cache.set("b", "1", HOUR);
    cache.get("zzz");
    cache.set("c", "1", HOUR);
    expect([...cache.keys()]).toEqual(["b", "c"]);
  });
});

describe("byte bound", () => {
  it("evicts as many old entries as a large one needs", () => {
    const { cache } = make(10);
    cache.set("a", "xxx", HOUR);
    cache.set("b", "xxx", HOUR);
    cache.set("c", "xxx", HOUR);
    cache.set("d", "xxxxxxx", HOUR);
    expect([...cache.keys()]).toEqual(["c", "d"]);
    expect(cache.bytes).toBe(10);
  });

  it("an entry exactly the bound fits, alone", () => {
    const { cache } = make(4);
    cache.set("a", "x", HOUR);
    expect(cache.set("b", "xxxx", HOUR)).toBe(true);
    expect([...cache.keys()]).toEqual(["b"]);
    expect(cache.bytes).toBe(4);
  });

  it("refuses one entry larger than the bound and keeps the rest", () => {
    const { cache } = make(4);
    cache.set("a", "xx", HOUR);
    expect(cache.set("big", "xxxxx", HOUR)).toBe(false);
    expect(cache.get("big")).toBeUndefined();
    expect(cache.get("a")).toBe("xx");
    expect(cache.bytes).toBe(2);
  });

  it("refusing a too-large new value drops the old one under that key", () => {
    // lru-cache, src/index.ts #set: "have to delete, in case something is there already".
    const { cache } = make(4);
    cache.set("a", "xx", HOUR);
    expect(cache.set("a", "xxxxx", HOUR)).toBe(false);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.bytes).toBe(0);
  });

  it("a size function that answers no number refuses the write and leaves the count right", () => {
    const cache = new ByteLru<string, string>({ maxBytes: 10, sizeOf: () => Number.NaN });
    expect(() => cache.set("a", "x", HOUR)).toThrow(TypeError);
    expect(cache.size).toBe(0);
    expect(cache.bytes).toBe(0);
  });

  it("zero-byte entries are held without loop or drift", () => {
    const cache = new ByteLru<string, string>({ maxBytes: 1, sizeOf: () => 0 });
    for (let i = 0; i < 100; i++) cache.set(String(i), "", HOUR);
    expect(cache.size).toBe(100);
    expect(cache.bytes).toBe(0);
  });

  it("the byte count matches the entries after many mixed writes", () => {
    const { cache } = make(50);
    const held = new Map<string, string>();
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed % n;
    };
    for (let i = 0; i < 5_000; i++) {
      const key = `k${rand(20)}`;
      const op = rand(3);
      if (op === 0) cache.set(key, "x".repeat(rand(12)), HOUR);
      else if (op === 1) cache.get(key);
      else cache.delete(key);
    }
    for (const key of cache.keys()) held.set(key, cache.get(key) as string);
    const sum = [...held.values()].reduce((n, v) => n + v.length, 0);
    expect(cache.bytes).toBe(sum);
    expect(cache.bytes).toBeLessThanOrEqual(50);
  });
});

describe("time to live", () => {
  it("serves an entry before its time and not at or after it", () => {
    const { cache, clock } = make(10);
    cache.set("now", "x", 600_000);
    clock.t += 599_999;
    expect(cache.get("now")).toBe("x");
    clock.t += 1;
    expect(cache.get("now")).toBeUndefined();
  });

  it("an expired entry gives back its bytes when read", () => {
    const { cache, clock } = make(10);
    cache.set("a", "xxx", 10);
    clock.t += 10;
    expect(cache.bytes).toBe(3);
    cache.get("a");
    expect(cache.bytes).toBe(0);
    expect(cache.size).toBe(0);
  });

  it("each entry keeps its own time to live", () => {
    const { cache, clock } = make(10);
    cache.set("at-now", "x", 600_000);
    cache.set("as-of", "x", HOUR);
    clock.t += 600_000;
    expect(cache.get("at-now")).toBeUndefined();
    expect(cache.get("as-of")).toBe("x");
  });

  it("a read does not extend the time to live", () => {
    const { cache, clock } = make(10);
    cache.set("a", "x", 100);
    clock.t += 99;
    expect(cache.get("a")).toBe("x");
    clock.t += 1;
    expect(cache.get("a")).toBeUndefined();
  });

  it("a clock at zero still expires entries", () => {
    // lru-cache #379: a start of 0 was read as "no time to live".
    const clock = { t: 0 };
    const cache = new ByteLru<string, string>({
      maxBytes: 10,
      sizeOf: () => 1,
      now: () => clock.t,
    });
    cache.set("a", "x", 5);
    clock.t = 5;
    expect(cache.get("a")).toBeUndefined();
  });

  it("refuses a time to live that is not positive and finite", () => {
    const { cache } = make(10);
    for (const ttl of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => cache.set("a", "x", ttl)).toThrow(TypeError);
    expect(cache.size).toBe(0);
  });
});

describe("updating a key", () => {
  it("counts the new size, not the old", () => {
    const { cache } = make(10);
    cache.set("a", "xxxxxx", HOUR);
    cache.set("a", "xx", HOUR);
    expect(cache.bytes).toBe(2);
    cache.set("a", "xxxxxxxx", HOUR);
    expect(cache.bytes).toBe(8);
    expect(cache.size).toBe(1);
  });

  it("a larger value evicts others, never itself", () => {
    const { cache } = make(10);
    cache.set("a", "xxx", HOUR);
    cache.set("b", "xxx", HOUR);
    cache.set("c", "xxx", HOUR);
    cache.set("a", "xxxxxxx", HOUR);
    expect([...cache.keys()]).toEqual(["c", "a"]);
    expect(cache.get("a")).toBe("xxxxxxx");
    expect(cache.bytes).toBe(10);
  });

  it("makes the key the newest and restarts its time to live", () => {
    const { cache, clock } = make(10);
    cache.set("a", "x", 100);
    cache.set("b", "x", HOUR);
    clock.t += 90;
    cache.set("a", "y", 100);
    expect([...cache.keys()]).toEqual(["b", "a"]);
    clock.t += 50;
    expect(cache.get("a")).toBe("y");
  });
});

describe("deleting while iterating", () => {
  it("deleting the current key visits every other key once", () => {
    const { cache } = make(10);
    for (const k of ["a", "b", "c", "d"]) cache.set(k, "x", HOUR);
    const seen: string[] = [];
    for (const key of cache.keys()) {
      seen.push(key);
      cache.delete(key);
    }
    expect(seen).toEqual(["a", "b", "c", "d"]);
    expect(cache.size).toBe(0);
    expect(cache.bytes).toBe(0);
  });

  it("a key deleted ahead of the walk is skipped", () => {
    const { cache } = make(10);
    for (const k of ["a", "b", "c", "d"]) cache.set(k, "x", HOUR);
    const seen: string[] = [];
    for (const key of cache.keys()) {
      seen.push(key);
      if (key === "a") cache.delete("c");
    }
    expect(seen).toEqual(["a", "b", "d"]);
    expect(cache.bytes).toBe(3);
  });

  it("reading each key while walking ends, as a live Map walk would not", () => {
    // lru-cache #212: iteration that reorders the list looped or stopped early.
    const { cache } = make(10);
    for (const k of ["a", "b", "c"]) cache.set(k, "x", HOUR);
    const seen: string[] = [];
    for (const key of cache.keys()) {
      seen.push(key);
      cache.get(key);
      if (seen.length > 10) break;
    }
    expect(seen).toEqual(["a", "b", "c"]);
  });
});

describe("the insights' answers", () => {
  /** An answer of about `bytes` of JSON, as one with its points listed. */
  const answer = (n: number, bytes: number): Answer =>
    ({
      insight: { measure: "cases", note: "x".repeat(bytes) },
      spec: { n },
      specHash: String(n),
    }) as unknown as Answer;

  it("200 answers of about 300 KB stay under the byte bound, the newest kept", () => {
    const cache = new ByteLru<string, Answer>({
      maxBytes: CACHE_BYTES,
      sizeOf: answerSize,
      now: () => 0,
    });
    for (let n = 0; n < 200; n++) cache.set(`k${n}`, answer(n, 300_000), HOUR);
    expect(cache.bytes).toBeLessThanOrEqual(CACHE_BYTES);
    expect(cache.size).toBeLessThan(200);
    expect(cache.get("k199")).toBeDefined();
    expect(cache.get("k0")).toBeUndefined();
  });

  it("an answer larger than the bound is not kept", () => {
    const cache = new ByteLru<string, Answer>({
      maxBytes: 1_000,
      sizeOf: answerSize,
      now: () => 0,
    });
    expect(cache.set("big", answer(1, 2_000), HOUR)).toBe(false);
    expect(cache.size).toBe(0);
  });
});
