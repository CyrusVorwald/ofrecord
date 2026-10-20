import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type InProject, type Person, run } from "./demo-common.ts";
import { repoRoot } from "./env.ts";

/**
 * What the Cedar & Pike case has connected from other apps (ADR 0016, section 1; ADR 0014, section
 * 7): the Teams threads, the vendor's mail, and the Slack thread in `dev/context-items.json`, each
 * linked by the reviewer pasting its link, as a person does. The dev profile's fixture connectors
 * answer the links (`context.ofrecord.test`), so nothing calls out.
 */
interface FixtureItem {
  source: string;
  id: string;
}

const fixtureUrl = (i: FixtureItem) =>
  `https://context.ofrecord.test/${i.source}/${encodeURIComponent(i.id)}`;

export async function seedContext(d: InProject, caseId: string, by: Person = "reviewer") {
  const { items } = JSON.parse(
    readFileSync(resolve(repoRoot, "dev/context-items.json"), "utf8"),
  ) as { items: FixtureItem[] };
  for (const item of items)
    await run(d, by, "link-context", {
      project_id: d.projectId,
      case_id: caseId,
      url: fixtureUrl(item),
    });
}
