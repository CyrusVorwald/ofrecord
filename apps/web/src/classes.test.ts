// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  arbitraryValues,
  coloursOutsideTheme,
  faintFocusRings,
  widthKeyedTapSizes,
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

/**
 * The tap sizes that stay on the width, each a layout rather than a tap size, with what the check
 * finds there, so a new one in the same file still fails (PH-3).
 */
const WIDTH_KEYED: Record<string, string[]> = {
  // rowStandard.two lowers a two-line row's 56 px to 44 on a phone (VS-1a).
  "components/list-rows.tsx": ["max-md:min-h-11"],
  // The phone's icon-only header button, a square; its label shows from md.
  "components/cases/new-case-link.tsx": ["max-md:size-11"],
  // Lowers Order's width for the phone's icon-only toolbar.
  "components/cases/display-menu.tsx": ["max-md:min-w-11"],
  // A tab strip's height, 44 px and 40 from md, the same under either pointer.
  "components/tab-link.ts": ["h-11 md:h-10"],
};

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

  it.each(sources)("%s keys each tap size to the pointer, not the width", (path, source) => {
    expect(widthKeyedTapSizes(source)).toEqual(WIDTH_KEYED[path] ?? []);
  });

  it("names as staying on the width only files that exist", () => {
    expect(sources.map(([path]) => path)).toEqual(expect.arrayContaining(Object.keys(WIDTH_KEYED)));
  });

  it("would catch a tap size keyed to the width, either way round", () => {
    const probe =
      '<p className="max-md:h-11 max-md:data-touch:min-h-11 max-md:after:-inset-3.5 pointer-coarse:size-11 max-md:data-phone-sheet:*:data-[slot=input-group]:h-11" />';
    expect(widthKeyedTapSizes(probe)).toEqual([
      "max-md:h-11",
      "max-md:data-touch:min-h-11",
      "max-md:after:-inset-3.5",
    ]);
    expect(
      widthKeyedTapSizes('cn("min-h-11 items-center md:min-h-7", "h-8 pointer-coarse:h-11")'),
    ).toEqual(["min-h-11 md:min-h-7"]);
    expect(widthKeyedTapSizes('"min-h-11 md:min-h-11 md:py-3.5"')).toEqual([]);
    // A variant written before the width is still the width.
    const before =
      '"dark:max-md:h-11 group-hover/row:max-md:min-h-11 *:max-md:min-h-11 data-open:max-md:size-11"';
    expect(widthKeyedTapSizes(before)).toEqual(before.slice(1, -1).split(" "));
    expect(widthKeyedTapSizes("'max-md:size-11'")).toEqual(["max-md:size-11"]);
  });

  it("would catch a palette colour in a class recipe module", () => {
    expect(sources.map(([path]) => path)).toEqual(expect.arrayContaining(CLASS_MODULES));
  });

  it("would catch a palette colour or a bracketed value", () => {
    // tools/check-client.ts fails a built stylesheet that draws [color:red], this probe's class.
    const probe = '<p className="bg-red-500 h-[42px] [color:red] text-muted-foreground" />';
    expect(coloursOutsideTheme(probe)).toEqual(["red-500"]);
    expect(arbitraryValues(probe)).toEqual(["h-[42px]", "[color:red]"]);
    const template = "<p className={`bg-red-500 h-[42px] $" + "{x}`} />";
    expect(coloursOutsideTheme(template)).toEqual(["red-500"]);
    expect(arbitraryValues(template)).toEqual(["h-[42px]"]);
  });
});
