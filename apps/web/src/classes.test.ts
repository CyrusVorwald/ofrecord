// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { arbitraryValues, coloursOutsideTheme } from "@ofrecord/ui/testing/colours";
import { describe, expect, it } from "vitest";

/** Product code styles with the design tokens alone: no palette colour, no bracketed value. */
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return entry.name.endsWith(".tsx") && !entry.name.endsWith(".stories.tsx") ? [path] : [];
  });

describe("the web app's classes", () => {
  const sources = files(import.meta.dirname).map(
    (path) => [relative(import.meta.dirname, path), readFileSync(path, "utf8")] as const,
  );

  it("are read", () => {
    expect(sources.length).toBeGreaterThan(10);
  });

  it.each(sources)("%s names only tokens", (_path, source) => {
    expect(coloursOutsideTheme(source)).toEqual([]);
    expect(arbitraryValues(source)).toEqual([]);
  });

  it("would catch a palette colour or a bracketed value", () => {
    const probe = '<p className="bg-red-500 h-[42px] [color:red] text-muted-foreground" />';
    expect(coloursOutsideTheme(probe)).toEqual(["red-500"]);
    expect(arbitraryValues(probe)).toEqual(["h-[42px]", "[color:red]"]);
    const template = "<p className={`bg-red-500 h-[42px] $" + "{x}`} />";
    expect(coloursOutsideTheme(template)).toEqual(["red-500"]);
    expect(arbitraryValues(template)).toEqual(["h-[42px]"]);
  });
});
