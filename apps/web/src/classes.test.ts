// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  arbitraryValues,
  coloursOutsideTheme,
  faintFocusRings,
} from "@ofrecord/ui/testing/colours";
import { describe, expect, it } from "vitest";

/**
 * The `.ts` modules that hold class recipes. Product code styles with the design tokens alone, and
 * the checks read every string as class names, so the other `.ts` modules, whose strings are
 * attribute selectors and keys ("[inert]", "rendition"), are left out; a module added here must
 * exist.
 */
const CLASS_MODULES = [
  "components/tab-link.ts",
  "components/insights/tones.ts",
  "components/pages/reference-classes.ts",
];

/** Every component and route, and the class recipe modules: no palette colour, no bracketed value. */
const files = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter(
      (f) =>
        (f.endsWith(".tsx") && !f.endsWith(".stories.tsx") && !f.endsWith(".test.tsx")) ||
        CLASS_MODULES.includes(f),
    )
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

  it.each(sources)("%s draws every focus ring solid", (_path, source) => {
    expect(faintFocusRings(source)).toEqual([]);
  });

  it("would catch a palette colour in a class recipe module", () => {
    expect(sources.map(([path]) => path)).toEqual(expect.arrayContaining(CLASS_MODULES));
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
