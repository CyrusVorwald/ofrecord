import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadingTitle, routeTitles } from "./route-titles";

const tree = readFileSync(join(import.meta.dirname, "../routeTree.gen.ts"), "utf8");
/** Every route id of the tree, from its own list of ids. */
const ids = [
  ...tree
    .slice(tree.indexOf("export interface FileRoutesById"))
    .slice(0, tree.slice(tree.indexOf("export interface FileRoutesById")).indexOf("}"))
    .matchAll(/^ {2}'([^']+)':/gm),
].map((m) => m[1] as string);

describe("each route's name while it loads (SC-1)", () => {
  it("names every route of the tree, and no route it does not hold", () => {
    expect(ids.length).toBeGreaterThan(40);
    expect(Object.keys(routeTitles).sort()).toEqual(ids.filter((id) => id !== "__root__").sort());
  });

  it("names one thing by what it is, and the product only for none", () => {
    expect(loadingTitle("/_app/work")).toBe("My work");
    expect(loadingTitle("/_app/projects/$projectSlug/cases/$caseId")).toBe("Case");
    expect(loadingTitle("/no/such/route")).toBe("OfRecord");
  });
});
