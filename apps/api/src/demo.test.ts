import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { demoCasesSchema } from "./demo.ts";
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
