// @vitest-environment node
/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { coloursOutsideTheme } from "../testing/colours.ts";

/** Every colour a class recipe names is a design token (theme.css). */
const read = (dir: string, ext: string) =>
  readdirSync(new URL(dir, import.meta.url))
    .filter((f) => f.endsWith(ext) && !f.endsWith(".test.ts"))
    .map((f) => [f, readFileSync(new URL(`${dir}${f}`, import.meta.url), "utf8")] as const);
const recipes = read("./", ".ts");

describe("the class recipes", () => {
  it("are read", () => {
    expect(recipes.length).toBeGreaterThan(0);
  });

  it.each(recipes)("%s names only colours theme.css defines", (_file, source) => {
    expect(coloursOutsideTheme(source)).toEqual([]);
  });

  it("stay out of the components, so a shadcn update that writes one back inline fails", () => {
    // DECISIONS.md, applying a shadcn update: the recipes live in src/classes.
    const components = read("../components/", ".tsx");
    expect(components.length).toBeGreaterThan(0);
    for (const [file, source] of components) expect(source, file).not.toContain("cva(");
  });
});
