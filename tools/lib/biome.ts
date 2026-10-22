/**
 * Biome run over a set of files in a temporary git repository that holds this repository's
 * biome.json and its GritQL plugins (tools/biome), so every override applies to each file by the
 * same relative path it has here. `pnpm quality` lints copies of the real files there with their
 * suppressions taken away, and the tools' tests lint fixtures there, so neither writes into the
 * working tree. Biome's JSON reporter is read, and an answer without it fails rather than reading
 * as no diagnostics.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const BIOME = join(ROOT, "node_modules/.bin/biome");

export interface Diagnostic {
  /** `lint/<group>/<rule>`, or `plugin` for a GritQL plugin's. */
  category: string;
  severity: string;
  path: string;
  /** From 1. */
  line: number;
  message: string;
}

/** The diagnostics in Biome's JSON report, or an error naming what Biome printed instead. */
function diagnosticsOf(output: string): Diagnostic[] {
  const json = output.split("\n").find((line) => line.startsWith('{"summary"'));
  if (json === undefined)
    throw new Error(`Biome printed no JSON report:\n${output.slice(0, 2000)}`);
  const report = JSON.parse(json) as {
    diagnostics: {
      category: string;
      severity: string;
      message: string;
      location: { path: string; start?: { line: number } };
    }[];
  };
  return report.diagnostics.map((d) => ({
    category: d.category,
    severity: d.severity,
    path: d.location.path,
    line: d.location.start?.line ?? 0,
    message: d.message,
  }));
}

/**
 * `biome lint` over `files` (path from the repository root to text), written into a temporary
 * repository beside a copy of the configuration (or `config`, a biome.json's text), with `args`
 * added; its exit status and its diagnostics.
 */
export function lintCopies(
  files: Record<string, string>,
  args: string[] = [],
  config?: string,
): { status: number | null; diagnostics: Diagnostic[] } {
  const dir = mkdtempSync(join(tmpdir(), "ofrecord-biome-"));
  try {
    if (config === undefined) cpSync(join(ROOT, "biome.json"), join(dir, "biome.json"));
    else writeFileSync(join(dir, "biome.json"), config);
    cpSync(join(ROOT, "tools/biome"), join(dir, "tools/biome"), { recursive: true });
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    spawnSync("git", ["init", "--quiet"], { cwd: dir });
    const run = spawnSync(
      BIOME,
      ["lint", "--reporter=json", "--max-diagnostics=none", ...args, ...Object.keys(files)],
      { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    return { status: run.status, diagnostics: diagnosticsOf(run.stdout) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
