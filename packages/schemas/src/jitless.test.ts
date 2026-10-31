// @vitest-environment node
import { readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

/** Every module of the package, the contracts' index among them, as a browser may load them. */
const modules = [
  ...readdirSync(new URL(".", import.meta.url))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"))
    .map((f) => `./${f}`),
  "./contracts/index.ts",
];

/** The `Function("")` calls zod makes to see whether it may compile its parsers, while `load` runs. */
async function probesWhile(load: () => Promise<void>) {
  const real = globalThis.Function;
  const probes: unknown[][] = [];
  globalThis.Function = new Proxy(real, {
    apply(target, self, args: unknown[]) {
      if (args.length === 1 && args[0] === "") probes.push(args);
      return Reflect.apply(target, self, args);
    },
    construct(target, args: unknown[]) {
      if (args.length === 1 && args[0] === "") probes.push(args);
      return Reflect.construct(target, args);
    },
  });
  try {
    await load();
  } finally {
    globalThis.Function = real;
  }
  return probes;
}

const loadAll = async () => {
  for (const m of modules) await import(/* @vite-ignore */ m);
};

/**
 * In a browser zod never probes `Function("")`, which the web app's policy refuses and reports
 * (end of wave 7, eow-a review S7, re-check R2-N2): every module, loaded where a document exists,
 * builds its schemas with JIT off. A module that builds an object schema before `inputs.ts` sets
 * it, without importing it, fails here.
 */
describe("zod in a browser", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // zod keeps its answer once it has probed, and its setting across modules reset: the browser's
  // case runs first, from JIT on, and the control after it.
  beforeEach(() => {
    vi.resetModules();
    z.config({ jitless: false });
  });

  it("never probes for eval where a document exists", async () => {
    vi.stubGlobal("document", {});
    expect(await probesWhile(loadAll)).toEqual([]);
  });

  it("probes for eval where no document exists, so the trap can see it", async () => {
    expect((await probesWhile(loadAll)).length).toBeGreaterThan(0);
  });
});
