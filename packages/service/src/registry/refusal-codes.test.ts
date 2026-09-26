import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every refusal a registry operation can answer is listed in its `errors`, so the OpenAPI document
 * and the MCP tools name it (docs/api-surface.md, Errors). This reads the sources rather than
 * waiting for a test to exercise each refusal: every `code` a module refuses with must be in the
 * `errors` of an operation that module registers. The engine's refusals arrive as values, not
 * literals, and are listed by hand beside each command.
 */
const src = join(import.meta.dirname, "..");

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });

/**
 * Codes refused outside any registry operation. `type-not-needed` is the emailed upload's refusal
 * (email/attach.ts): a service method the emailed page calls, which the registry does not describe.
 */
const outsideTheRegistry = new Set(["type-not-needed"]);

/** `refused({ code: "x" ... })` and a refusal built by hand, `refusal: { code: "x" ... }`. */
const refusedCodes = (text: string): string[] =>
  [...text.matchAll(/(?:refused\(\{|refusal:\s*\{)\s*code:\s*"([^"]+)"/g)].map((m) => m[1] ?? "");

/** Every string in every `errors: [ ... ]` list. */
const listedCodes = (text: string): string[] =>
  [...text.matchAll(/errors:\s*\[([^\]]*)\]/g)].flatMap((m) =>
    [...(m[1] ?? "").matchAll(/"([^"]+)"/g)].map((c) => c[1] ?? ""),
  );

const registers = (text: string) => /\b(?:defineOperation|commandOperation)\(/.test(text);

describe("refusal codes", () => {
  const files = sources(src).map((path) => ({
    path: relative(src, path),
    text: readFileSync(path, "utf8"),
  }));

  it("finds the modules that register operations and the codes they refuse with", () => {
    const registering = files.filter((f) => registers(f.text));
    expect(registering.length).toBeGreaterThan(5);
    expect(registering.flatMap((f) => refusedCodes(f.text))).toContain("document-archived");
    expect(registering.flatMap((f) => refusedCodes(f.text))).toContain("blocking-findings");
  });

  it("lists each code a registering module refuses with in one of its operations' errors", () => {
    const unlisted: string[] = [];
    for (const file of files.filter((f) => registers(f.text))) {
      const listed = new Set(listedCodes(file.text));
      for (const code of refusedCodes(file.text)) {
        if (!listed.has(code)) unlisted.push(`${file.path}: ${code}`);
      }
    }
    expect(unlisted).toEqual([]);
  });

  it("lists a code refused in a helper module in some operation's errors, or allows it by name", () => {
    const listed = new Set(files.flatMap((f) => listedCodes(f.text)));
    const unlisted: string[] = [];
    const allowed: string[] = [];
    for (const file of files.filter((f) => !registers(f.text))) {
      for (const code of refusedCodes(file.text)) {
        if (outsideTheRegistry.has(code)) allowed.push(code);
        else if (!listed.has(code)) unlisted.push(`${file.path}: ${code}`);
      }
    }
    expect(unlisted).toEqual([]);
    // The allow-list names only codes that are still refused somewhere.
    expect(new Set(allowed)).toEqual(outsideTheRegistry);
  });
});
