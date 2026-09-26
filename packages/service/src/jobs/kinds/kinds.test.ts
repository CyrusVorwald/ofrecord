import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROCESS_VERSION_JOB } from "../../documents/index.ts";
import { SEND_NOTIFICATION_JOB } from "../../notifications/index.ts";
import { RECORD_JOB_FAILURE_JOB } from "../record-failure.ts";
import { jobKinds } from "./index.ts";

const src = join(import.meta.dirname, "../..");

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });

/** The constants a `kind:` in an `enqueue` call may name instead of a string. */
const constants: Record<string, string> = {
  PROCESS_VERSION_JOB,
  SEND_NOTIFICATION_JOB,
  RECORD_JOB_FAILURE_JOB,
};

describe("job kinds", () => {
  it("say what they were for, so a failure is raised, except sending a notice and recording a failure", () => {
    const quiet = [SEND_NOTIFICATION_JOB, RECORD_JOB_FAILURE_JOB];
    for (const [name, kind] of Object.entries(jobKinds)) {
      expect(typeof kind.failure === "function", name).toBe(!quiet.includes(name));
    }
  });

  it("include every kind the service enqueues", () => {
    const enqueued = new Set<string>();
    for (const file of sources(src)) {
      const text = readFileSync(file, "utf8");
      for (const call of text.matchAll(/enqueue\(([\s\S]*?)\);/g)) {
        const kind = /kind:\s*(?:"([^"]+)"|([A-Z_]+))/.exec(call[1] ?? "");
        if (!kind) continue;
        const name = kind[1] ?? constants[kind[2] ?? ""];
        expect(name, `${file}: ${kind[0]}`).toBeDefined();
        enqueued.add(name as string);
      }
    }
    expect(enqueued.size).toBeGreaterThanOrEqual(4);
    expect([...enqueued].filter((k) => !(k in jobKinds))).toEqual([]);
  });
});
