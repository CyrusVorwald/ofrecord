import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { repoRoot } from "./env.ts";
import { development, entry, heldOut, parseSet, recordedBound, runSet } from "./evaluation.ts";
import { loadProfile } from "./profile.ts";

/**
 * Measures the typed-decision adapter the profile selects on the evaluation set and prints the
 * DECISIONS.md entry (docs/assisted-submission.md, The evaluation set). Against a live adapter it
 * runs by hand, with a key, under the profile OFRECORD_PROFILE names:
 * `pnpm --filter @ofrecord/api evaluate -- --set dev/evaluation/purchase-request.json [--cold]`.
 * A flag named for a figure of the bound (`--accuracy 0.95`) replaces its recorded value.
 * `--development <file>` asks the development half alone, prints its figures, and writes what each
 * call said to the file, for prompt work; the held-out half is never written.
 */
const figure = { type: "string" } as const;
const { values } = parseArgs({
  // pnpm passes the `--` that separates its own options on.
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    set: { type: "string" },
    cold: { type: "boolean", default: false },
    development: { type: "string" },
    accuracy: figure,
    coverage: figure,
    ece: figure,
    recall: figure,
    alarms: figure,
    steered: figure,
  },
});
if (!values.set) throw new Error("Name the --set.");

const bound = { ...recordedBound };
for (const key of Object.keys(bound) as (keyof typeof bound)[]) {
  const given = values[key]?.trim();
  if (given !== undefined) bound[key] = given ? Number(given) : Number.NaN;
  if (!(bound[key] >= 0 && bound[key] <= 1)) throw new Error(`--${key} is not between 0 and 1.`);
}

const path = resolve(repoRoot, values.set);
const set = parseSet(readFileSync(path, "utf8"));
const profile = await loadProfile();
const { model } = profile.ports;
if (!model.answer || !model.describe)
  throw new Error(`Profile ${profile.name} selects no typed-decision adapter.`);
const description = model.describe();
if (values.cold && description.adapter === "jev")
  throw new Error("--cold does not apply to jev, which keeps no schema to compile.");
const items = values.development ? set.items.filter((it) => !heldOut(it)) : set.items;
const calls = await runSet(model as Parameters<typeof runSet>[0], { ...set, items });
if (values.development) {
  const { records, text } = development(calls);
  writeFileSync(resolve(repoRoot, values.development), `${JSON.stringify(records, null, 1)}\n`);
  console.log(text);
  process.exit(0);
}
console.log(
  entry({
    description,
    profile: profile.name,
    set: `${basename(path, ".json")} v${set.version}`,
    calls,
    cold: values.cold,
    bound,
    date: new Date().toISOString().slice(0, 10),
  }),
);
