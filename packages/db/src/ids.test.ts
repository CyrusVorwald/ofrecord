import { describe, expect, it } from "vitest";
import { uuidv7 } from "./ids.ts";

const stamp = (id: string) => Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16);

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

  it("encodes the timestamp in the first 48 bits", () => {
    const at = Date.UTC(2030, 0, 1);
    const id = uuidv7(at);
    expect(stamp(id)).toBe(at);
  });

  // Later than the 2030 stamp above, so the module's last millisecond cannot interfere.
  const t = Date.UTC(2040, 0, 1);

  it("carries into the next millisecond when the counter overflows", () => {
    const ids = Array.from({ length: 4097 }, () => uuidv7(t));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(stamp(ids.at(-1) as string)).toBe(t + 1);
  });

  it("stays monotonic when the clock goes backwards", () => {
    const first = uuidv7(t + 10);
    const second = uuidv7(t);
    expect(second > first).toBe(true);
    expect(stamp(second)).toBe(t + 10);
  });
});
