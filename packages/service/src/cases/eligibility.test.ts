import type { ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import {
  type PartyFixture,
  partyFixture,
  REPORTS,
  REVIEW,
  submitReports,
} from "../testing/participants.ts";

/**
 * `{ partyAttribute }` (2; docs/process-definition.md, assignment policies): the enabled External
 * Participants of the Party the Case's fact names now, each on an Assignment of their own, at every
 * place a policy resolves, a Condition's owner among them.
 */
describe.skipIf(!hasDatabase())("asking a party's people", () => {
  let h: Harness;
  let f: PartyFixture;
  const people: Record<string, string> = {};
  beforeAll(async () => {
    h = await createHarness();
    f = await partyFixture(h);
    for (const [key, party, email, name] of [
      ["dana", "ferncliff", "dana@ferncliff.example", "Dana Reyes"],
      ["theo", "ferncliff", "theo@ferncliff.example", "Theo Marsh"],
      ["owen", "marrow", "owen@marrow.example", "Owen Pruitt"],
    ] as const) {
      people[key] = (await f.invite(f[party], email, name)).actor_id;
    }
  });
  afterAll(async () => {
    await h?.close();
  });

  const asked = async (caseId: string, requirementId: string) =>
    (await h.openAssignees(caseId, requirementId)).map((a) => a.actor_id).sort();
  const sorted = (...ids: string[]) => [...ids].sort();

  it("asks the two people of the party the case names, and no other party's", async () => {
    const c = await f.start(f.ferncliff);
    expect(await asked(c.id, REPORTS)).toEqual(
      sorted(people.dana as string, people.theo as string),
    );
  });

  it("moves the asks when the party fact changes, and a disabled person drops out", async () => {
    const c = await f.start(f.ferncliff);
    await h.run("update-record", "reviewer", {
      record_id: c.record_id,
      values: { party: { record_id: f.marrow } },
    });
    await h.drain();
    expect(await asked(c.id, REPORTS)).toEqual([people.owen]);
    await h.run("update-record", "reviewer", {
      record_id: c.record_id,
      values: { party: { record_id: f.ferncliff } },
    });
    await h.drain();
    expect(await asked(c.id, REPORTS)).toEqual(
      sorted(people.dana as string, people.theo as string),
    );
    await h.run("disable-external-participant", "admin", { actor_id: people.theo });
    await h.drain();
    expect(await asked(c.id, REPORTS)).toEqual([people.dana]);
    await f.invite(f.ferncliff, "theo@ferncliff.example", "Theo Marsh");
  });

  it("asks the party's people to provide a condition they own", async () => {
    await h.reviseProcess(
      (definition) => ({
        ...definition,
        requirements: definition.requirements.map((r) =>
          r.id === REVIEW
            ? {
                ...r,
                outcomes: [
                  ...(r.outcomes ?? []),
                  {
                    name: "Not excluded, with corrective action",
                    effect: "satisfies_with_condition",
                    condition: {
                      text: "Name the corrective action.",
                      owner: { partyAttribute: "party" },
                      verifier: { role: "Grants manager" },
                      blocks: { closure: true },
                    },
                  },
                ],
              }
            : r,
        ),
      }),
      { projectId: f.projectId, processId: f.processId },
    );
    const c = await f.start(f.marrow);
    const { link } = await f.linkTo("owen@marrow.example");
    await submitReports(h, link);
    const record = await h.seedDocument({
      name: "Exclusion record",
      typeSlug: "sam-exclusion-record",
      projectId: f.projectId,
      by: "reviewer",
    });
    await h.run("add-evidence", "reviewer", {
      project_id: f.projectId,
      case_id: c.id,
      kind: "document",
      document_version_id: record.versionIds[0],
      requirement_id: REVIEW,
    });
    await h.decide("reviewer", c.id, REVIEW, "Not excluded, with corrective action", {
      condition_text: "Reconcile the bank accounts monthly",
    });
    expect(await asked(c.id, `${REVIEW}-condition-1-provide`)).toEqual([people.owen]);
    expect(await asked(c.id, `${REVIEW}-condition-1-verify`)).toEqual([]);
  });
});
