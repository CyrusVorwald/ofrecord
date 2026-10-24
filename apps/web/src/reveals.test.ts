// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Layers, not reveals (docs/client-architecture.md; interaction standard CT-2, CT-3, FB-4): a press
 * opens a dialog, a popover, a menu or a sheet, never a form or a confirmation inserted into the
 * page. Two marks of the old way are counted here, each against a list that only shrinks: a lane
 * that converts a file takes it off the list in the same change, and a file not listed may not
 * start.
 */

/** The confirmation in place, `components/inline-confirm.tsx`, still used by these files of open lanes. */
const INLINE_CONFIRM: readonly string[] = [
  "components/case/send-again.tsx",
  "components/case/your-draft.tsx",
  "components/objects/attribute-list.tsx",
  "components/records/record-people.tsx",
  "components/settings/apps.tsx",
  "components/settings/members.tsx",
  "components/settings/slack-workspaces.tsx",
  "components/settings/webhooks.tsx",
  "components/version-editor.tsx",
];

/**
 * A hand-set `aria-expanded` on a button: the mark of a form or a panel opened in the page. A
 * layer's trigger (Dialog, AlertDialog, Popover, Menu, Collapsible) sets it itself. The count each
 * file may still hold: reveals of open lanes, and read-only disclosures that move to `Collapsible`.
 */
const HAND_SET_EXPANDED: Readonly<Record<string, number>> = {
  // Read-only disclosures of resolved comment threads, merged with p2-case: to Collapsible.
  "components/case/comment-feed.tsx": 2,
  "components/case/decision-context.tsx": 1,
  "components/records/value-history.tsx": 1,
  "components/settings/apps.tsx": 1,
  "components/settings/audit-log.tsx": 1,
  "components/settings/definition-section.tsx": 1,
  "components/settings/members.tsx": 1,
  "components/settings/roles.tsx": 1,
  "components/settings/webhooks.tsx": 2,
  "components/version-editor.tsx": 1,
};

const sources = readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".tsx") && !f.endsWith(".stories.tsx"))
  .map((f) => [relative(import.meta.dirname, join(import.meta.dirname, f)), f] as const)
  .map(([path, f]) => [path, readFileSync(join(import.meta.dirname, f), "utf8")] as const);

/** Whether a source imports the in-place confirmation. */
const importsInlineConfirm = (source: string) =>
  /from\s+["'](?:@\/components\/|\.{1,2}\/(?:[\w-]+\/)*)inline-confirm["']/.test(source);

/** How many times a source sets `aria-expanded` by hand on a JSX element. */
const handSetExpanded = (source: string) =>
  source.match(/\saria-expanded(?=[\s=>/])/g)?.length ?? 0;

describe("layers, not reveals", () => {
  it("reads the app's sources", () => {
    expect(sources.length).toBeGreaterThan(100);
  });

  it("confirms in place only where an open lane still does, and nowhere new", () => {
    const using = sources.filter(([, s]) => importsInlineConfirm(s)).map(([path]) => path);
    expect(using.sort()).toEqual([...INLINE_CONFIRM].sort());
  });

  it("sets aria-expanded by hand only where it is listed, no more often, and the list shrinks", () => {
    const counts = Object.fromEntries(
      sources.map(([path, s]) => [path, handSetExpanded(s)] as const).filter(([, n]) => n > 0),
    );
    expect(counts).toEqual(HAND_SET_EXPANDED);
  });

  it("would catch either mark", () => {
    expect(
      importsInlineConfirm('import { InlineConfirm } from "@/components/inline-confirm";'),
    ).toBe(true);
    expect(importsInlineConfirm('import { X } from "../inline-confirm";')).toBe(true);
    expect(
      importsInlineConfirm('import { ConfirmDialog } from "@/components/confirm-dialog";'),
    ).toBe(false);
    expect(handSetExpanded("<Button aria-expanded={open} onClick={toggle}>")).toBe(1);
    expect(handSetExpanded("el.closest('[aria-expanded=\"true\"]')")).toBe(0);
  });
});
