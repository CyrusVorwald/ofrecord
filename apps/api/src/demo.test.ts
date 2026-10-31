import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { demoCasesSchema } from "./demo.ts";
import { seedApps } from "./demo-apps.ts";
import { type Demo, drain } from "./demo-common.ts";
import { seedFileSchema } from "./demo-subrecipients.ts";
import { repoRoot } from "./env.ts";

const read = (file: string) => JSON.parse(readFileSync(resolve(repoRoot, "dev", file), "utf8"));

describe("the demo's data files (C-18)", () => {
  it("parse as the seeds read them", () => {
    expect(demoCasesSchema.safeParse(read("demo-cases.json")).error).toBeUndefined();
    expect(seedFileSchema.safeParse(read("demo-subrecipients.json")).error).toBeUndefined();
  });

  it("refuse a misspelled key, in a case or a step, rather than skipping it", () => {
    const [first, ...cases] = read("demo-cases.json");
    expect(demoCasesSchema.safeParse([{ ...first, daysago: 3 }, ...cases]).success).toBe(false);
    const file = read("demo-subrecipients.json");
    const step = file.subrecipients[0].cases[0].steps[0];
    file.subrecipients[0].cases[0].steps[0] = { ...step, outcomes: step.outcome };
    const refused = seedFileSchema.safeParse(file);
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.path.slice(0, 6)).toEqual([
      "subrecipients",
      0,
      "cases",
      0,
      "steps",
      0,
    ]);
  });
});

describe("the demo stops rather than seeding half (C-11)", () => {
  /** A demo whose service answers every list empty, and whose worker always has a job. */
  const empty = (): Demo => {
    const service = { execute: async () => ({ status: 200, body: { items: [] } }) };
    const worker = { runOnce: async () => 1 };
    return { service, worker, people: { admin: {} } } as unknown as Demo;
  };

  it("refuses to install the App with no Purchasing Project", async () => {
    await expect(seedApps(empty())).rejects.toThrow(
      "The demo's App needs the Purchasing Project, which is missing.",
    );
  });

  it("refuses jobs that still run after its bound", async () => {
    await expect(drain(empty(), 3)).rejects.toThrow(
      "The jobs still had work after 3 rounds; the seed stops rather than leave it.",
    );
  });
});
