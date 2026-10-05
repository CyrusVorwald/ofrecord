import { describe, expect, it } from "vitest";
import { classesModule, stylesheet } from "./testing/page-styles.ts";

/**
 * The server pages' generated files are committed and must equal a fresh build byte for byte, so
 * a change to the design tokens, a class recipe, or a template's classes is regenerated with
 * `pnpm --filter @ofrecord/api render` in the same change.
 */
describe("the server pages' generated styles", () => {
  it("keeps the recipe classes and icons equal to the design system's", async () => {
    await expect(await classesModule()).toMatchFileSnapshot("./styles/classes.gen.ts");
  });

  it("keeps the stylesheet equal to a fresh build", async () => {
    await expect(await stylesheet()).toMatchFileSnapshot("./styles/pages.gen.css");
  });

  it("takes the dark tokens from the device's setting, since a page runs no script", async () => {
    const css = await stylesheet();
    expect(css).toContain("@media (prefers-color-scheme:dark){:root{--background:");
    expect(css).not.toMatch(/\.dark[{ ]/);
  });
});
