import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { formerTable, mentions, paths, rewrite } from "./adr-references.ts";

const readme = `# Architecture decision records

## Former numbers

| Former | Former file | Former title | Now | Sections |
|---|---|---|---|---|
| 0012 | \`0012-events.md\` | The events table | [0011](0011-events.md) | |
| 0013 | \`0013-undo.md\` | Undo in a toast | [0003](0003-writes.md), section 5 | |
| 0016 | \`0016-inbox.md\` | Inbox | [0012](0012-inbox.md) | |
| 0017 | \`0017-assistant.md\` | Assistant | [0013](0013-assistant.md) | |
| 0018 | \`0018-integrations.md\` | Integrations | [0014](0014-integrations.md) | 1 → 0013, section 2; 5 → 4; 9 → 0015 |
| 0019 | \`0019-api-versioning.md\` | API versioning | [0015](0015-api-versioning.md) | 5 → 7; 9 → 11 |
`;
const table = formerTable(readme);
const once = (text: string, insideAdr = false) => rewrite(text, table, insideAdr).text;

describe("formerTable", () => {
  it("reads each former record, where it is now, and where its sections went", () => {
    const integrations = table.find((f) => f.number === "0018");
    assert.deepEqual(integrations, {
      number: "0018",
      file: "0018-integrations.md",
      title: "Integrations",
      to: "0014",
      toFile: "0014-integrations.md",
      sections: {
        "1": { record: "0013", section: "2" },
        "5": { section: "4" },
        "9": { record: "0015" },
      },
    });
    assert.equal(table.find((f) => f.number === "0013")?.toSection, "5");
  });
});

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

describe("rewrite", () => {
  it("renumbers a mention, a list once each, and keeps what follows", () => {
    assert.equal(once("(ADR 0016)."), "(ADR 0012).");
    assert.equal(once("ADRs 0012 and 0016"), "ADRs 0011 and 0012");
    assert.equal(once("ADRs 0013 and 0013"), "ADR 0003");
    assert.equal(once("(ADR 0003, ADR 0016)"), "(ADR 0003, ADR 0012)");
  });

  it("names the section a merged record became, but not before a possessive", () => {
    assert.equal(once("undo (ADR 0013)."), "undo (ADR 0003, section 5).");
    assert.equal(once("ADR 0013's sentence"), "ADR 0003's sentence");
  });

  it("moves cited sections, to another record where the table says", () => {
    assert.equal(once("(ADR 0018, section 5, core 2)"), "(ADR 0014, section 4, core 2)");
    assert.equal(once("ADR 0019 (section 9)"), "ADR 0015 (section 11)");
    assert.equal(once("ADR 0019, sections 5 and 9"), "ADR 0015, sections 7 and 11");
    assert.equal(once("ADR 0018, section 1"), "ADR 0013, section 2");
    assert.equal(once("ADR 0018 section 9"), "ADR 0015");
    assert.equal(once("ADR 0018, Who is signed in"), "ADR 0014, Who is signed in");
  });

  it("points a link at the record its sections went to", () => {
    assert.equal(
      once("[ADR 0018](docs/adr/0018-integrations.md), section 5"),
      "[ADR 0014](docs/adr/0014-integrations.md), section 4",
    );
    assert.equal(
      once("[ADR 0018](docs/adr/0018-integrations.md), section 1"),
      "[ADR 0013](docs/adr/0013-assistant.md), section 2",
    );
  });

  it("rewrites a file name and a bare link once, never twice", () => {
    assert.equal(once("docs/adr/0016-inbox.md"), "docs/adr/0012-inbox.md");
    assert.equal(once("| [0012](0012-events.md) |", true), "| [0011](0011-events.md) |");
    // 0012-inbox.md is a file now, never read again as the former 0012.
    assert.equal(once(once("docs/adr/0016-inbox.md")), "docs/adr/0012-inbox.md");
  });

  it("leaves for a person what the table cannot rewrite alone", () => {
    const done = rewrite("ADR 0018, sections 1 and 5", table);
    assert.equal(done.text, "ADR 0018, sections 1 and 5");
    assert.equal(done.unresolved.length, 1);
  });
});

describe("adr-citations", () => {
  /** A repository of one record, 0001, and one file citing `citing`; the check's exit and output. */
  const check = (citing: string) => {
    const root = mkdtempSync(join(tmpdir(), "adr-citations-"));
    mkdirSync(join(root, "docs/adr"), { recursive: true });
    writeFileSync(
      join(root, "docs/adr/0001-one.md"),
      "# ADR 0001: One\n\n## Decision\n\n### 1. First\n\n**Who is signed in.** A part.\n",
    );
    writeFileSync(
      join(root, "docs/adr/README.md"),
      "# Records\n\n| ADR | Title | Question |\n|---|---|---|\n| [0001](0001-one.md) | One | Why? |\n",
    );
    writeFileSync(join(root, "notes.md"), citing);
    execFileSync("git", ["init", "-q"], { cwd: root });
    const run = spawnSync("node", [join(import.meta.dirname, "../adr-citations.ts")], {
      cwd: root,
      encoding: "utf8",
    });
    return { status: run.status, out: run.stdout + run.stderr };
  };

  it("passes citations that resolve", () => {
    const { status, out } = check(
      "ADR 0001, section 1. ADR 0001, Who is signed in. docs/adr/0001-one.md",
    );
    assert.equal(status, 0, out);
  });

  it("fails a number, a section, a part, a file, and a title that do not exist", () => {
    for (const bad of [
      "ADR 0002",
      "ADR 0001, section 2",
      "ADR 0001, Channel and record",
      "docs/adr/0001-two.md",
      "## ADR 0001: Two",
    ]) {
      const { status, out } = check(bad);
      assert.equal(status, 1, `${bad}: ${out}`);
    }
  });
});
