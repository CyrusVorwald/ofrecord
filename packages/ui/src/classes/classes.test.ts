/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buttonVariants } from "../components/button.tsx";
import { toggleVariants } from "../components/toggle.tsx";
import {
  arbitraryValues,
  coloursOutsideTheme,
  faintFocusRings,
  widthKeyedTapSizes,
} from "../testing/colours.ts";

const read = (dir: string, ext: string) =>
  readdirSync(new URL(dir, import.meta.url))
    .filter((f) => f.endsWith(ext) && !f.includes(".test."))
    .map(
      (f) =>
        [
          f.slice(0, -ext.length),
          readFileSync(new URL(`${dir}${f}`, import.meta.url), "utf8"),
        ] as const,
    );
const classModules = read("./", ".ts");
const components = read("../components/", ".tsx");

/**
 * This package's own components (README.md, "Our own components"). The others are shadcn's, whose
 * arbitrary values the update's diff and the divergences list hold, not a test.
 */
const OWN = ["command", "loading-bar", "scroll-strip", "tip"];

describe("the design system's classes", () => {
  it.each([...classModules, ...components])(
    "%s names only colours theme.css defines",
    (_, source) => {
      expect(coloursOutsideTheme(source)).toEqual([]);
    },
  );

  it.each([...classModules, ...components.filter(([name]) => OWN.includes(name))])(
    "%s, this package's own, writes no arbitrary value",
    (_, source) => {
      expect(arbitraryValues(source)).toEqual([]);
    },
  );

  it("names as its own only components that exist", () => {
    expect(OWN.filter((name) => !components.some(([n]) => n === name))).toEqual([]);
  });

  it.each(
    readdirSync(new URL("../", import.meta.url), { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && !f.includes(".test.") && !f.startsWith("testing/"))
      .map((f) => [f, readFileSync(new URL(`../${f}`, import.meta.url), "utf8")] as const),
  )("%s draws every focus ring solid", (_, source) => {
    expect(faintFocusRings(source)).toEqual([]);
  });

  it.each(
    readdirSync(new URL("../", import.meta.url), { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && !f.includes(".test.") && !f.startsWith("testing/"))
      .map((f) => [f, readFileSync(new URL(`../${f}`, import.meta.url), "utf8")] as const),
  )("%s keys each tap size to the pointer, not the width (PH-3)", (_, source) => {
    expect(widthKeyedTapSizes(source)).toEqual([]);
  });

  it("would catch a faint focus ring, and leaves a ring that is not focus", () => {
    const probe =
      '"ring-1 ring-ring/50 focus-visible:ring-ring/50 has-[:focus-visible]:ring-success/20 dark:focus-within:ring-brand/40"';
    expect(faintFocusRings(probe)).toEqual(probe.slice(1, -1).split(" ").slice(1));
    expect(
      faintFocusRings(
        '"ring-foreground/10 aria-invalid:ring-destructive/20 focus-visible:ring-ring"',
      ),
    ).toEqual([]);
  });

  it("button sizes use named type steps and one control radius", () => {
    const sizes = ["default", "xs", "sm", "lg", "icon", "icon-xs", "icon-sm", "icon-lg", "touch"];
    const classes = [
      ...sizes.map((size) => buttonVariants({ size: size as "sm" })),
      ...["default", "sm", "lg"].map((size) => toggleVariants({ size: size as "sm" })),
    ].join(" ");
    expect(classes.match(/\S*text-\[[^\]]+\]\S*/g)).toBeNull();
    expect(classes.match(/\S*rounded-\[min[^\s]*/g)).toBeNull();
  });
});
