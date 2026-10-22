import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { mentions, paths } from "./adr-references.ts";

describe("mentions", () => {
  it("reads a number, a list, sections, a named part, and a link", () => {
    const [one, list, sections, named, linked] = mentions(
      "ADR 0018. ADRs 0010, 0014, and 0015. ADR 0019 (sections 4 and 9). ADR 0018, Who is signed in. [ADR 0012](docs/adr/0012-events.md), section 3",
    );
    assert.deepEqual(one?.numbers, ["0018"]);
    assert.deepEqual(list?.numbers, ["0010", "0014", "0015"]);
    assert.deepEqual(sections?.sections, ["4", "9"]);
    assert.equal(named?.named, "Who is signed in");
    assert.equal(linked?.link, "](docs/adr/0012-events.md)");
    assert.deepEqual(linked?.sections, ["3"]);
  });

  it("follows a comment wrapped between the word and its number", () => {
    assert.deepEqual(mentions("is its recipient's alone (ADR\n * 0016), so")[0]?.numbers, ["0016"]);
    assert.deepEqual(mentions("alone (ADR\n// 0016)")[0]?.numbers, ["0016"]);
  });

  it("never reads a date's year as a number, nor the next ADR as a named part", () => {
    assert.deepEqual(mentions("(ADR 0017, 2026-10-11)")[0]?.numbers, ["0017"]);
    const [first, second] = mentions("(ADR 0003, ADR 0014)");
    assert.equal(first?.named, undefined);
    assert.deepEqual(second?.numbers, ["0014"]);
  });
});

describe("paths", () => {
  it("finds a record's file under adr/, and a bare link's number inside docs/adr", () => {
    assert.deepEqual(
      paths("see docs/adr/0018-integrations.md", false).map((p) => p.file),
      ["0018-integrations.md"],
    );
    const [link] = paths("| [0012](0011-events.md) |", true);
    assert.equal(link?.linkText, "0012");
    assert.equal(link?.number, "0011");
    assert.deepEqual(paths("[a](0011-events.md)", false), []);
  });
});

describe("adr-citations", () => {
  const ONE = "# ADR 0001: One\n\n## Decision\n\n### 1. First\n\n**Who is signed in.** A part.\n";
  const TWO = "# ADR 0002: Two\n\n## Decision\n";
  const INDEX =
    "# Records\n\n| ADR | Title | Question |\n|---|---|---|\n| [0001](0001-one.md) | One | Why? |\n| [0002](0002-two.md) | Two | How? |\n";

  /** A repository of records 0001 and 0002, its index, and `notes.md`; the check's exit and output. */
  const check = (citing: string, { readme = INDEX, one = ONE } = {}) => {
    const root = mkdtempSync(join(tmpdir(), "adr-citations-"));
    mkdirSync(join(root, "docs/adr"), { recursive: true });
    writeFileSync(join(root, "docs/adr/0001-one.md"), one);
    writeFileSync(join(root, "docs/adr/0002-two.md"), TWO);
    writeFileSync(join(root, "docs/adr/README.md"), readme);
    writeFileSync(join(root, "notes.md"), citing);
    execFileSync("git", ["init", "-q"], { cwd: root });
    const run = spawnSync("node", [join(import.meta.dirname, "../adr-citations.ts")], {
      cwd: root,
      encoding: "utf8",
    });
    return { status: run.status, out: run.stdout + run.stderr };
  };

  it("passes citations that resolve, and a Former numbers table naming records gone", () => {
    const { status, out } = check(
      "ADR 0001, section 1. ADR 0001, Who is signed in. docs/adr/0001-one.md",
      {
        readme: `${INDEX}\n## Former numbers\n\n| 0019 | ADR 0019, section 9 | API | [0002](0002-two.md) |\n`,
      },
    );
    assert.equal(status, 0, out);
  });

  it("fails a number, a section, a part, a file, and a title that do not exist", () => {
    for (const bad of [
      "ADR 0003",
      "ADR 0001, section 2",
      "ADR 0001, Channel and record",
      "docs/adr/0001-two.md",
      "## ADR 0001: Uno",
    ]) {
      const { status, out } = check(bad);
      assert.equal(status, 1, `${bad}: ${out}`);
    }
  });

  it("fails a mention linking to another record's file", () => {
    const { status, out } = check("[ADR 0001](docs/adr/0002-two.md)");
    assert.equal(status, 1);
    assert.match(out, /notes\.md:1: "ADR 0001" links to 0002-two\.md, not 0001-one\.md/);
  });

  it("fails an index row whose link or title is not its record's, and a record it leaves out", () => {
    const rows = (row: string) => `# Records\n\n| ADR | Title | Question |\n|---|---|---|\n${row}`;
    const cases: [string, RegExp][] = [
      [
        rows("| [0001](0002-two.md) | One | Why? |\n| [0002](0002-two.md) | Two | How? |\n"),
        /index: 0001 links to 0002-two\.md/,
      ],
      [
        rows("| [0001](0001-one.md) | Uno | Why? |\n| [0002](0002-two.md) | Two | How? |\n"),
        /index: 0001's title is "One"/,
      ],
      [rows("| [0001](0001-one.md) | One | Why? |\n"), /index: ADR 0002 is not listed/],
    ];
    for (const [readme, problem] of cases) {
      const { status, out } = check("", { readme });
      assert.equal(status, 1, out);
      assert.match(out, problem);
    }
  });

  it("fails a broken relative link in a record, and a link whose text names another number", () => {
    const broken = check("", { one: `${ONE}\nSee [the plan](../missing-plan.md).\n` });
    assert.equal(broken.status, 1);
    assert.match(
      broken.out,
      /docs\/adr\/0001-one\.md:\d+: link to \.\.\/missing-plan\.md, which does not exist/,
    );
    const mislabelled = check("", { one: `${ONE}\nSee [0002](0001-one.md).\n` });
    assert.equal(mislabelled.status, 1);
    assert.match(mislabelled.out, /link text 0002 points at 0001-one\.md/);
  });
});
