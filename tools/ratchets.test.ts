/**
 * The ratchets compare a branch's lists and budgets with main's: an entry added or a number risen
 * is growth, a reason in a commit message lets it through, and a list main lacks is not compared.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accepted, growth, ratchetsOf } from "./ratchets.ts";

const reveals = (confirms: string[], expanded: Record<string, number>) => `
const INLINE_CONFIRM: readonly string[] = [
${confirms.map((c) => `  "${c}",`).join("\n")}
];
const HAND_SET_EXPANDED: Readonly<Record<string, number>> = {
${Object.entries(expanded)
  .map(([k, v]) => `  "${k}": ${v},`)
  .join("\n")}
};`;
const biome = (files: string[]) => `{
  "overrides": [
    {
      "includes": [
        "apps/web/src/**",
${files.map((f) => `        "!${f}",`).join("\n")}
        "!**/*.test.ts"
      ],
      "plugins": ["./tools/biome/file-input-multiple.grit"]
    }
  ]
}`;
const budgets = (cls: number) => JSON.stringify({ presses: { create: 2 }, cls: { "/a": cls } });

describe("ratchets", () => {
  const main = ratchetsOf({
    reveals: reveals(["a.tsx", "b.tsx"], { "c.tsx": 2 }),
    biome: biome(["apps/web/src/x.tsx"]),
    budgets: budgets(0.01),
  });

  it("let a list shrink and a budget fall", () => {
    const head = ratchetsOf({
      reveals: reveals(["a.tsx"], { "c.tsx": 1 }),
      biome: biome([]),
      budgets: budgets(0.005),
    });
    assert.deepEqual(growth(main, head), []);
  });

  it("name each entry added and each number risen", () => {
    const head = ratchetsOf({
      reveals: reveals(["a.tsx", "b.tsx", "new.tsx"], { "c.tsx": 3, "d.tsx": 1 }),
      biome: biome(["apps/web/src/x.tsx", "apps/web/src/y.tsx"]),
      budgets: budgets(0.02),
    });
    assert.deepEqual(growth(main, head).sort(), [
      "budget: cls: /a rose from 0.01 to 0.02",
      "hand-set aria-expanded: c.tsx rose from 2 to 3",
      "hand-set aria-expanded: d.tsx is new",
      "inline confirmations: new.tsx is new",
      "single-file inputs: apps/web/src/y.tsx is new",
    ]);
  });

  it("compare nothing main does not have yet", () => {
    const head = ratchetsOf({
      reveals: reveals(["z.tsx"], {}),
      biome: undefined,
      budgets: undefined,
    });
    assert.deepEqual(growth({}, head), []);
  });

  it("let growth through only with a reason in a commit message", () => {
    assert.equal(
      accepted('web: convert a row\n\n--accept-growth "a lane\'s new confirmation"'),
      true,
    );
    assert.equal(accepted("web: convert a row\n\n--accept-growth"), false);
    assert.equal(accepted("web: convert a row"), false);
  });
});
