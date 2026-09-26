import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { auditKinds } from "./log.ts";

describe("audit kinds", () => {
  it("are each named in the Application audit log section of docs/security.md", () => {
    const doc = readFileSync(join(import.meta.dirname, "../../../../docs/security.md"), "utf8");
    const section = /## Application audit log\n([\s\S]*?)\n## /.exec(doc)?.[1] ?? "";
    expect(section).not.toBe("");
    expect(auditKinds.filter((kind) => !section.includes(`\`${kind}\``))).toEqual([]);
  });
});
