import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contracts } from "@ofrecord/schemas/contracts/index";
import { describe, expect, it } from "vitest";

/**
 * Every paged list is read through the collection facade (`lib/collections.ts`), which reads each
 * page in turn or page by page with Show more, so no read stops at the first page without a word
 * (quality web-11, B-4). The guard reads each `apiFetch(` whose first argument is a literal name;
 * a site that passes the operation as a variable (`lib/hidden.ts`) is not seen.
 */

/** The operations whose answer is one page of a list: their output names `next_cursor`. */
const paged = new Set<string>(
  contracts
    .filter((c) => {
      const shape = (c.output as { shape?: Record<string, unknown> }).shape;
      return shape !== undefined && "next_cursor" in shape;
    })
    .map((c) => c.name),
);

/** Sites that read one page on purpose, or page by page outside the facade, each with why. */
const exceptions: Record<string, string> = {
  "components/cases/filter-bar.tsx list-cases": "limit 1, for the total",
  "lib/work-count.ts list-assignments": "limit 1, for the total",
  "lib/shown-views.ts list-cases": "limit 1, for the total",
  "lib/assistant.ts list-conversations": "limit 1, the newest conversation",
  "components/policies/policy-decisions.tsx list-decisions":
    'the latest ten, with "All N decisions"',
  "components/settings/member-page.tsx list-audit-events": "the member's latest 20",
  "components/process/try-it.tsx list-cases": "the process's latest cases",
  "lib/subject-search.ts list-decisions": "page by page with Show more, typed by its operation",
  "lib/subject-search.ts list-requirements": "page by page with Show more, typed by its operation",
  "components/insights/drill-rows.ts list-cases":
    "a drilled mark's first 50, the rest in the list it opens",
  "components/insights/drill-rows.ts list-decisions":
    "a drilled mark's first 50, the rest in the list it opens",
  "components/insights/drill-rows.ts list-requirements":
    "a drilled mark's first 50, the rest in the list it opens",
  "lib/act-drafts.ts list-drafts":
    "the first page only, a finding for the lane that owns My work and the palette",
};

const src = join(import.meta.dirname, "..");

/** Each literal `apiFetch` of a paged operation outside the facade, as "file operation". */
function pagedReads(): string[] {
  const found = new Set<string>();
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(file) || /\.(test|stories)\.tsx?$/.test(file)) continue;
    if (file.startsWith("testing") || ["lib/collections.ts", "lib/tables.ts"].includes(file))
      continue;
    const text = readFileSync(join(src, file), "utf8");
    for (const [, name] of text.matchAll(/apiFetch\(\s*"([a-z-]+)"/g))
      if (name && paged.has(name)) found.add(`${file} ${name}`);
  }
  return [...found].sort();
}

describe("paged reads (B-4)", () => {
  it("no paged operation is read directly outside the collection facade", () => {
    expect(paged.size).toBeGreaterThan(0);
    expect(pagedReads().filter((site) => !(site in exceptions))).toEqual([]);
  });

  it("every exception still names a site, so the list cannot go stale", () => {
    const reads = new Set(pagedReads());
    expect(Object.keys(exceptions).filter((site) => !reads.has(site))).toEqual([]);
  });
});
