import { describe, expect, it, vi } from "vitest";
import { uuidv7 } from "./ids.ts";

const stamp = (id: string) => Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16);

/** A fresh module, so no other test's last millisecond carries into this one. */
const fresh = async () => {
  vi.resetModules();
  return (await import("./ids.ts")).uuidv7;
};

describe("uuidv7", () => {
  it("sets the version and variant bits", () => {
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("is monotonic and distinct across a burst", () => {
    const ids = Array.from({ length: 5000 }, () => uuidv7());
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });

  it("encodes the timestamp in the first 48 bits", async () => {
    const at = Date.UTC(2030, 0, 1);
    expect(stamp((await fresh())(at))).toBe(at);
  });

  const t = Date.UTC(2040, 0, 1);

  it("carries into the next millisecond when the counter overflows", async () => {
    const next = await fresh();
    const ids = Array.from({ length: 4097 }, () => next(t));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(stamp(ids.at(-1) as string)).toBe(t + 1);
  });

  it("stays monotonic when the clock goes backwards", async () => {
    const next = await fresh();
    const first = next(t + 10);
    const second = next(t);
    expect(second > first).toBe(true);
    expect(stamp(second)).toBe(t + 10);
  });
});

describe("uuidFromKey", () => {
  it("gives the same version 8 id for the same key, and another for another", async () => {
    const { uuidFromKey } = await import("./ids.ts");
    const id = uuidFromKey("org\nproject\nteams\n19:a");
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidFromKey("org\nproject\nteams\n19:a")).toBe(id);
    expect(uuidFromKey("org\nproject\nteams\n19:b")).not.toBe(id);
  });
});
