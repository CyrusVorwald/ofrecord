// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  arbitraryValues,
  coloursOutsideTheme,
  faintFocusRings,
} from "@ofrecord/ui/testing/colours";
import { describe, expect, it } from "vitest";

/** Product code styles with the design tokens alone: no palette colour, no bracketed value. */
const files = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".tsx") && !f.endsWith(".stories.tsx"))
    .map((f) => join(dir, f));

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

  // Its own list, `.ts` too: `tab-link.ts` draws rings, and `files()` would read every string in a
  // `.ts` file as a class for the checks above.
  it.each(
    readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && !f.includes(".stories.") && !f.includes(".test."))
      .map((f) => [f, readFileSync(join(import.meta.dirname, f), "utf8")] as const),
  )("%s draws every focus ring solid", (_path, source) => {
    expect(faintFocusRings(source)).toEqual([]);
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
