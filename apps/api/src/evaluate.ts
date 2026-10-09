import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { repoRoot } from "./env.ts";
import { entry, parseSet, proposedBound, runSet } from "./evaluation.ts";
import { loadProfile } from "./profile.ts";

/**
 * Measures the typed-decision adapter the profile selects on the evaluation set and prints the
 * DECISIONS.md entry (docs/assisted-submission.md, The evaluation set). Against a live adapter it
 * runs by hand, with a key, under the profile OFRECORD_PROFILE names:
 * `pnpm --filter @ofrecord/api evaluate -- --set dev/evaluation/purchase-request.json [--cold]`.
 * `--accuracy`, `--ece`, and `--recall` replace the proposed bound's figures.
 */
const { values } = parseArgs({
  // pnpm passes the `--` that separates its own options on.
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    set: { type: "string" },
    cold: { type: "boolean", default: false },
    accuracy: { type: "string" },
    ece: { type: "string" },
    recall: { type: "string" },
  },
});
if (!values.set) throw new Error("Name the --set.");

const bound = { ...proposedBound };
for (const key of ["accuracy", "ece", "recall"] as const) {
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
const calls = await runSet(model as Parameters<typeof runSet>[0], set);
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
