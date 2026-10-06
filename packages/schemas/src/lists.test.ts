import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The modules the browser imports as plain data, which promise to import nothing. */
const plain = ["lists", "limits", "slug", "comment-text", "http", "operations"];

describe("the modules a browser reads as plain data", () => {
  it.each(plain)("%s imports nothing, so a client that reads it ships no zod", (name) => {
    const source = readFileSync(new URL(`./${name}.ts`, import.meta.url), "utf8");
    expect(source).not.toMatch(/^\s*import[\s{*"]|\bimport\(|\bfrom\s+["']/m);
  });
});
