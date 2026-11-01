import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  contracts as declared,
  type OperationDefinition,
  type RefusalCode,
  refusalCodes,
} from "@ofrecord/schemas";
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
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => join(dir, name));

/** `refused({ code: "x" ... })` and a refusal built by hand, `refusal: { code: "x" ... }`. */
const refusedCodes = (text: string): string[] =>
  [...text.matchAll(/(?:refused\(\s*\{|refusal:\s*\{)\s*code:\s*"([^"]+)"/g)].map(
    (m) => m[1] ?? "",
  );

/** Every `code: "x"` literal and every `refusal("x", ...)`, as the engine builds its own. */
const codeLiterals = (text: string): string[] =>
  [...text.matchAll(/\bcode:\s*"([^"]+)"|\brefusal\(\s*"([^"]+)"/g)].map((m) => m[1] ?? m[2] ?? "");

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

/**
 * Every write says how it meets an archived project: it lists `project-archived`, refused at the
 * registry when its input names the project and by its handler after the read otherwise, or it
 * declares `archived: "allowed"`; never both, never neither.
 */
const undeclared = (all: readonly OperationDefinition[]): string[] =>
  all
    .filter(
      (c) => c.kind !== "read" && !c.archived === !(c.errors ?? []).includes("project-archived"),
    )
    .map((c) => c.name);

describe("archived projects", () => {
  it("finds every write declared one way", () => {
    expect(undeclared(contracts)).toEqual([]);
  });

  it("finds a planted write declared neither way", () => {
    const named = (name: string) => contracts.find((c) => c.name === name) as OperationDefinition;
    const { archived: _, ...guardedView } = named("create-view");
    expect(
      undeclared([
        { ...named("create-comment"), name: "planted-comment", errors: [] },
        { ...guardedView, name: "planted-view" },
        { ...named("mark-case-read"), name: "planted-both", errors: ["project-archived"] },
      ]),
    ).toEqual(["planted-comment", "planted-view", "planted-both"]);
  });
});

/**
 * Codes a registering module raises that none of its own operations lists, each because only
 * another operation can draw it. Each entry must still be raised in that module and listed by
 * `send-draft`, so a stale one fails.
 */
const listedElsewhere: Record<string, { code: RefusalCode; by: "send-draft"; why: string }[]> = {
  "pages/operations.ts": [
    {
      code: "page-merge-conflict",
      by: "send-draft",
      why: "A save on a stale base merges only as a sent Draft's act (ctx.draft); called directly it answers 409 conflict, so send-draft lists it (ADR 0013, sections 4 and 6: a sent Draft's act runs as the person's; ADR 0016, section 4: the merge).",
    },
  ],
};

describe("refusal codes", () => {
  const files = sources(service).map((path) => ({
    path: relative(service, path),
    text: readFileSync(path, "utf8"),
  }));
  const registering = files.filter((f) => registers(f.text));

  it("finds the modules that register operations and the codes they refuse with", () => {
    expect(registering.length).toBeGreaterThan(5);
    expect(registering.flatMap((f) => refusedCodes(f.text))).toContain("last-administrator");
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
      const listed = new Set<string>(
        implemented(file.text).flatMap((name) => [...(contractNamed.get(name)?.errors ?? [])]),
      );
      const elsewhere = new Set<string>((listedElsewhere[file.path] ?? []).map((e) => e.code));
      for (const code of refusedCodes(file.text)) {
        if (!listed.has(code) && !elsewhere.has(code)) unlisted.push(`${file.path}: ${code}`);
      }
    }
    expect(unlisted).toEqual([]);
  });

  it("holds each code listed elsewhere to one its module raises and the other operation lists", () => {
    const stale = Object.entries(listedElsewhere).flatMap(([path, entries]) => {
      const file = registering.find((f) => f.path === path);
      return entries
        .filter(
          (e) =>
            !file ||
            !refusedCodes(file.text).includes(e.code) ||
            !contracts.find((c) => c.name === e.by)?.errors?.includes(e.code) ||
            implemented(file.text).some((name) =>
              contractNamed.get(name)?.errors?.includes(e.code),
            ),
        )
        .map((e) => `${path}: ${e.code}`);
    });
    expect(stale).toEqual([]);
  });

  it("lists a code refused in a helper module in some operation's errors", () => {
    const listed = new Set<string>(contracts.flatMap((c) => [...(c.errors ?? [])]));
    const unlisted: string[] = [];
    for (const file of files.filter((f) => !registers(f.text))) {
      for (const code of refusedCodes(file.text)) {
        if (!listed.has(code)) unlisted.push(`${file.path}: ${code}`);
      }
    }
    expect(unlisted).toEqual([]);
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
    // The closed list holds exactly the codes some operation lists.
    expect([...refusalCodes]).toEqual(
      [...new Set(contracts.flatMap((c) => c.errors ?? []))].sort(),
    );
  });
});
