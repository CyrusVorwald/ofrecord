import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { docSectionProblems, namedParts, referenceProblems } from "./doc-sections.ts";

const docs: Record<string, string> = {
  "docs/client-architecture.md":
    "# Client\n\n## Read path\n\n## Write paths\n\n## Keys, row menus, and the action registry\n",
  "docs/client/lists.md":
    "# Lists\n\n## The case list, Views, and My work (wave 7)\n\n- **Display** is the reader's own.\n\n## Selection and bulk actions\n",
};
const read = (doc: string) => docs[doc] ?? null;
const problems = (file: string, text: string) =>
  referenceProblems(file, text, read).map((p) => `${p.line}: ${p.problem}`);

describe("referenceProblems", () => {
  it("accepts a heading, the start of one, a piece of one, and a bold lead-in", () => {
    const text = [
      "// docs/client-architecture.md, Read path",
      "// docs/client-architecture.md, Keys, row menus, and the action registry",
      "[Lists](docs/client/lists.md), My work and Selection and bulk actions",
      "(docs/client/lists.md, Display)",
      "(docs/client/lists.md, The case list)",
    ].join("\n");
    assert.deepEqual(problems("apps/web/src/a.ts", text), []);
  });

  it("names a section the file does not hold, and one that moved", () => {
    const text = "x\n(docs/client-architecture.md, Settings)\n(docs/client/lists.md, Write paths)";
    assert.deepEqual(problems("apps/web/src/a.ts", text), [
      '2: docs/client-architecture.md has no section "Settings"',
      '3: docs/client/lists.md has no section "Write paths"',
    ]);
  });

  it("matches a start of a heading or a lead-in by whole words", () => {
    const text =
      "x\n(docs/client-architecture.md, R)\n(docs/client/lists.md, Disp)\n(docs/client-architecture.md, Read)";
    assert.deepEqual(problems("apps/web/src/a.ts", text), [
      '2: docs/client-architecture.md has no section "R"',
      '3: docs/client/lists.md has no section "Disp"',
    ]);
  });

  it("does not read a list of parts as one heading", () => {
    assert.deepEqual(
      problems("DECISIONS.md", "[x](docs/client-architecture.md), Read path and Settings"),
      ['1: docs/client-architecture.md has no section "Read path and Settings"'],
    );
  });

  it("reads a name that runs onto a comment's next line", () => {
    assert.deepEqual(
      problems("apps/web/src/a.ts", "// (docs/client-architecture.md, Write\n// paths)"),
      [],
    );
    assert.deepEqual(
      problems("apps/web/src/a.ts", " * (docs/client-architecture.md, Write\n * pathways)"),
      ['1: docs/client-architecture.md has no section "Write pathways"'],
    );
  });

  it("resolves a sibling link inside docs/client and a relative one", () => {
    assert.deepEqual(problems("docs/client/inbox.md", "([Lists](lists.md), Display)"), []);
    assert.deepEqual(
      problems("docs/adr/README.md", "([c](../client-architecture.md), Write paths."),
      [],
    );
    assert.deepEqual(problems("docs/client/inbox.md", "([Gone](gone.md), Display)"), [
      "1: docs/client/gone.md does not exist",
    ]);
  });

  it("holds a bracketed suffix to the heading's own", () => {
    assert.deepEqual(
      problems("a.ts", "(docs/client/lists.md, The case list, Views, and My work (wave 7))"),
      [],
    );
    assert.deepEqual(
      problems("a.ts", "x\n(docs/client/lists.md, Selection and bulk actions (wave 6))"),
      ['2: docs/client/lists.md has no section "Selection and bulk actions (wave 6"'],
    );
  });

  it("reads a screen list's link, a colon, then its sections", () => {
    assert.deepEqual(
      problems(
        "docs/client-architecture.md",
        "- [Lists](client/lists.md): The case list, Selection and bulk actions",
      ),
      [],
    );
    assert.deepEqual(
      problems(
        "docs/client-architecture.md",
        "- [Lists](client/lists.md): Selection and bulk actions (wave 6)",
      ),
      ['1: docs/client/lists.md has no section "Selection and bulk actions (wave 6"'],
    );
  });

  it("leaves prose after the names, and a name in lower case, alone", () => {
    assert.deepEqual(namedParts("Write paths, says when it comes"), ["Write paths"]);
    assert.deepEqual(problems("a.ts", "(docs/client-architecture.md, the design tokens)"), []);
  });
});

describe("the repository's references", () => {
  it("each name a section that is there", () => {
    assert.deepEqual(docSectionProblems(), []);
  });
});
