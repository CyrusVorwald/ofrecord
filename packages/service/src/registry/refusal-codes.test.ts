import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { contracts as declared, type OperationDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";

/**
 * Every refusal a registry operation can answer is listed in its `errors`, so the OpenAPI document
 * and the MCP tools name it (docs/api-surface.md, Errors), and every code listed is one something
 * refuses with. This reads the sources rather than waiting for a test to exercise each refusal.
 *
 * Which operation a refusal belongs to is not decidable from the text: a handler calls helpers in
 * other modules, and one module implements several operations. So a code a module refuses with
 * must be in the `errors` of an operation that module implements; a code refused in a module that
 * implements none must be in some operation's `errors`; and each listed code must be refused
 * somewhere, in the service as a literal or in the engine, whose refusals reach a command as values.
 */
const root = join(import.meta.dirname, "..", "..", "..");
const service = join(root, "service", "src");
const engine = join(root, "engine", "src");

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
  [...text.matchAll(/(?:refused\(\s*\{|refusal:\s*\{)\s*code:\s*"([^"]+)"/g)].map(
    (m) => m[1] ?? "",
  );

/** Every `code: "x"` literal: a refusal built anywhere, as the engine builds its own. */
const codeLiterals = (text: string): string[] =>
  [...text.matchAll(/\bcode:\s*"([^"]+)"/g)].map((m) => m[1] ?? "");

/** Each contract by the name a module implements it under: `implement(contracts.getCase, ...)`. */
const contracts: readonly OperationDefinition[] = declared;
const camel = (name: string) => name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const contractNamed = new Map(contracts.map((c) => [camel(c.name), c]));

/** Every contract a module implements, however its call is wrapped across lines. */
const implemented = (text: string): string[] =>
  [...text.matchAll(/\b(?:implement|commandOperation)\(\s*contracts\.(\w+)/g)].map(
    (m) => m[1] ?? "",
  );

const registers = (text: string) => /\b(?:implement|commandOperation)\(/.test(text);

describe("refusal codes", () => {
  const files = sources(service).map((path) => ({
    path: relative(service, path),
    text: readFileSync(path, "utf8"),
  }));
  const registering = files.filter((f) => registers(f.text));

  it("finds the modules that register operations and the codes they refuse with", () => {
    expect(registering.length).toBeGreaterThan(5);
    expect(registering.flatMap((f) => refusedCodes(f.text))).toContain("document-archived");
    expect(registering.flatMap((f) => refusedCodes(f.text))).toContain("blocking-findings");
    // A call wrapped across lines is read as one on a line.
    expect(implemented("implement(\n  contracts.getCase,\n  {}")).toEqual(["getCase"]);
    expect(refusedCodes('refused({\n  code: "x",')).toEqual(["x"]);
  });

  it("reads every registering call as naming a contract, in the one import style", () => {
    const unread: string[] = [];
    for (const file of registering) {
      const calls = [...file.text.matchAll(/\b(?:implement|commandOperation)\(/g)].length;
      // The definitions themselves take a parameter, not a contract.
      const definitions = [...file.text.matchAll(/function (?:implement|commandOperation)\b/g)]
        .length;
      const named = implemented(file.text);
      for (const name of named) {
        if (!contractNamed.has(name)) unread.push(`${file.path}: ${name} names no contract`);
      }
      if (named.length !== calls - definitions) {
        unread.push(`${file.path}: ${calls - definitions - named.length} calls not read`);
      }
    }
    expect(unread).toEqual([]);
  });

  it("lists each code a registering module refuses with in one of its operations' errors", () => {
    const unlisted: string[] = [];
    for (const file of registering) {
      const listed = new Set(
        implemented(file.text).flatMap((name) => [...(contractNamed.get(name)?.errors ?? [])]),
      );
      for (const code of refusedCodes(file.text)) {
        if (!listed.has(code)) unlisted.push(`${file.path}: ${code}`);
      }
    }
    expect(unlisted).toEqual([]);
  });

  it("lists a code refused in a helper module in some operation's errors, or allows it by name", () => {
    const listed = new Set(contracts.flatMap((c) => [...(c.errors ?? [])]));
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

  it("refuses with every code an operation lists, in the service or in the engine", () => {
    const refusable = new Set([
      ...files.flatMap((f) => codeLiterals(f.text)),
      ...sources(engine).flatMap((path) => codeLiterals(readFileSync(path, "utf8"))),
    ]);
    const never = contracts.flatMap((c) =>
      (c.errors ?? []).filter((code) => !refusable.has(code)).map((code) => `${c.name}: ${code}`),
    );
    expect(never).toEqual([]);
  });
});
