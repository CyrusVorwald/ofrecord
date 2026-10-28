/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { arbitraryValues, coloursOutsideTheme } from "../testing/colours.ts";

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
});
