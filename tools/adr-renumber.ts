/**
 * `node tools/adr-renumber.ts [--apply] [--table <file>]`: rewrites every reference to a former
 * ADR number in the repository through the table under "Former numbers" in docs/adr/README.md
 * (or `--table`, for a branch cut before the consolidation): mentions ("ADR 0018, section 5"),
 * lists ("ADRs 0013 and 0014"), file names, and links whose text is a bare number. A dry run
 * prints what it would change; `--apply` writes it. The records under docs/adr are written by hand
 * and left alone, and so are the paths that keep the numbers they were written with (applied
 * migrations, baselines' reasons, released API snapshots).
 *
 * It runs once per tree: it refuses unless every former record's file is still in docs/adr, since
 * the table read twice would move a reference twice (0016 to 0012, then 0012 to 0011). A reference
 * it cannot rewrite alone, a list of sections that went to different records, is printed for a
 * person to finish, and `pnpm adr-citations` then holds the tree.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { formerTable, repositoryFiles, rewrite, textOf } from "./lib/adr-references.ts";

const argument = (flag: string) => {
  const at = process.argv.indexOf(flag);
  return at === -1 ? undefined : process.argv[at + 1];
};
const apply = process.argv.includes("--apply");
const table = formerTable(readFileSync(argument("--table") ?? "docs/adr/README.md", "utf8"));

const missing = table.filter((f) => !existsSync(`docs/adr/${f.file}`));
if (missing.length > 0) {
  console.error(
    `adr-renumber: docs/adr no longer holds ${missing.map((f) => f.file).join(", ")}, so this tree's references were rewritten already; nothing changed.`,
  );
  process.exit(1);
}

let files = 0;
let references = 0;
const unresolved: string[] = [];
for (const path of repositoryFiles()) {
  if (path.startsWith("docs/adr/")) continue;
  const text = textOf(path);
  if (text === null) continue;
  const done = rewrite(text, table);
  unresolved.push(...done.unresolved.map((u) => `${path}: ${u}`));
  if (done.count === 0) continue;
  files++;
  references += done.count;
  console.log(`${path}: ${done.count}`);
  if (apply) writeFileSync(path, done.text);
}
for (const u of unresolved) console.error(`unresolved ${u}`);
console.log(
  `adr-renumber: ${references} reference(s) in ${files} file(s) ${apply ? "rewritten" : "would be rewritten (dry run; --apply writes)"}; ${unresolved.length} for a person to finish.`,
);
