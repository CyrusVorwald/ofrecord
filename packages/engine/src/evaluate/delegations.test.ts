import { describe, expect, it } from "vitest";
import { run } from "../commands/run.ts";
import { names } from "../fixtures/purchase-request.ts";
import { at, actors as caseActors, caseWith, decision, document } from "../fixtures/state.ts";
import { expectWritten, name, sampleNames } from "../fixtures/writing.ts";
import { historySentence } from "../history-sentence.ts";
import type { Delegation } from "../state.ts";
import { delegationNotice, delegationSentence, delegationStanding } from "./delegations.ts";
import { evaluate } from "./index.ts";

const actors = { sam: "Sam Lee", lee: "Lee Park" };

/**
 * A delegation named in days of the delegator's own time zone (wave 7, SA-6): planned at 21:00 in
 * New York on 23 October for leave from 24 October through 30 October, it starts and ends at New
 * York midnight, waits through that evening, and its sentence names those days, never UTC's.
 */
describe("a delegation named in a time zone", () => {
  const d: Delegation = {
    from: "sam",
    to: "lee",
    kinds: ["approval"],
    startsAt: new Date("2026-10-24T04:00:00Z"),
    endsAt: new Date("2026-10-31T04:00:00Z"),
    timeZone: "America/New_York",
  };
  const newYorkEvening = new Date("2026-10-24T01:00:00Z");

  it("waits through the evening before the day it starts", () => {
    expect(delegationStanding(d, newYorkEvening)).toBe("scheduled");
    expect(delegationStanding(d, new Date("2026-10-24T04:00:00Z"))).toBe("in_force");
  });

  it("names its days in its zone", () => {
    expect(delegationSentence(d, actors, newYorkEvening)).toBe(
      "Sam Lee delegated approvals to Lee Park from 24 October 2026 until 30 October 2026.",
    );
    // Read in UTC, its last instant falls on 31 October; in New York it is still 30 October.
    const { timeZone: _, ...inUtc } = d;
    expect(delegationSentence(inUtc, actors, newYorkEvening)).toBe(
      "Sam Lee delegated approvals to Lee Park from 24 October 2026 until 31 October 2026.",
    );
  });
});

describe("how delegation is said", () => {
  it("writes the sentences of delegation by the rules", () => {
    const sampleActors = { ...names, actors: { ...names.actors, sam: name.actor } };
    const d: Delegation = {
      from: "sam",
      to: "lee",
      kinds: ["review", "approval"],
      startsAt: at(0),
      endsAt: new Date("2026-05-10T00:00:00Z"),
    };
    const s = caseWith({
      names: sampleActors,
      evidence: [
        document(2, "documents", "doc-quote", "v1"),
        document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
      ],
      decisions: [decision(3, "documents", "ana", { outcome: "Submit" })],
      delegations: [d],
      lastSequence: 3,
    });
    const offered = evaluate(s, at(4), caseActors.lee, "lee");
    const decided = run(
      s,
      {
        command: "decide",
        requirementId: "budget",
        decisionId: "d-sam",
        outcome: "Approve",
        onBehalfOf: "sam",
      },
      caseActors.lee,
      at(4),
    );
    if (!decided.ok) throw new Error(decided.refusal.message);
    const refused = run(
      { ...s, delegations: [] },
      {
        command: "decide",
        requirementId: "budget",
        decisionId: "d-no",
        outcome: "Approve",
        onBehalfOf: "sam",
      },
      caseActors.lee,
      at(4),
    );
    const actorsNamed = sampleActors.actors;
    const sentences = [
      offered.requirements.find((x) => x.id === "budget")?.whyYouMayAct as string,
      refused.ok ? "" : refused.refusal.message,
      decided.after.requirements.find((x) => x.id === "budget")?.explanation as string,
      delegationSentence(d, actorsNamed, at(4)),
      delegationSentence({ ...d, by: "sam" }, actorsNamed, at(4), "sam"),
      delegationSentence({ ...d, by: "kim" }, actorsNamed, at(4)),
      delegationSentence({ ...d, startsAt: new Date("2026-05-03T00:00:00Z") }, actorsNamed, at(4)),
      delegationSentence(d, actorsNamed, new Date("2026-05-11T00:00:00Z"), "lee"),
      delegationSentence(
        { ...d, revokedAt: new Date("2026-05-05T00:00:00Z") },
        actorsNamed,
        new Date("2026-05-06T00:00:00Z"),
        "sam",
      ),
      historySentence(
        {
          command: "decide",
          process_version_id: "pv1",
          requirement_id: "budget",
          decision_id: "d-sam",
          attribute_value_id: null,
          actor_id: "lee",
          authority: "delegation",
          on_behalf_of_actor_id: "sam",
          channel: "web",
          reason: null,
          milestones_before: [],
          milestones_after: [],
          open_requirements_after: [],
          milestone_names_after: [],
          evidence_ids: [],
          detail: { changes: [] },
        },
        {
          actors: actorsNamed,
          requirements: { budget: name.requirement },
          milestones: {},
          attributes: {},
          outcomes: { "d-sam": name.outcome },
          evidence: {},
          values: {},
          processVersions: {},
        },
      ),
    ];
    expect(sentences).toEqual([
      `${name.actor} delegated reviews to you until 9 May 2026.`,
      `Lee Park holds no delegation from ${name.actor} for Budget review.`,
      `Lee Park chose Approve for ${name.actor} on 1 May 2026.`,
      `${name.actor} delegated reviews and approvals to Lee Park until 9 May 2026.`,
      "You delegated reviews and approvals to Lee Park until 9 May 2026.",
      `${name.actor}'s reviews and approvals were delegated to Lee Park by Kim Chen until 9 May 2026.`,
      `${name.actor} delegated reviews and approvals to Lee Park from 3 May 2026 until 9 May 2026.`,
      `${name.actor}'s delegation of reviews and approvals to you ended on 9 May 2026.`,
      "Your delegation of reviews and approvals to Lee Park was revoked on 5 May 2026.",
      `Lee Park chose ${name.outcome} on ${name.requirement} for ${name.actor}.`,
    ]);
    expectWritten(sentences, [...sampleNames, "Budget review", "Lee Park", "Kim Chen", "Approve"]);
    // What the delegate is told (wave 7, daily walkthrough D-5).
    const told = (over: Partial<Delegation>, ended?: "back" | "called_off", endedBy?: string) =>
      delegationNotice(
        { ...d, ...over },
        { from: name.actor, projects: ["Purchasing", "Grants"], now: at(4), ended, endedBy },
      );
    const notices = [
      told({}),
      told({ startsAt: new Date("2026-05-03T00:00:00Z") }),
      told({}, "back"),
      told({ startsAt: new Date("2026-05-03T00:00:00Z") }, "called_off"),
      told({}, "back", "Kim Chen"),
      told({ startsAt: new Date("2026-05-03T00:00:00Z") }, "called_off", "Kim Chen"),
    ];
    expect(notices).toEqual([
      `${name.actor} is away until 9 May 2026. You decide their reviews and approvals in Purchasing and Grants.`,
      `${name.actor} is away from 3 May 2026 until 9 May 2026. You decide their reviews and approvals in Purchasing and Grants.`,
      `${name.actor} is back. Their decisions return to them.`,
      `${name.actor} will not be away from 3 May 2026 after all. Their decisions stay with them.`,
      `Kim Chen ended ${name.actor}'s delegation to you. Their decisions return to them.`,
      `Kim Chen called off ${name.actor}'s delegation to you from 3 May 2026.`,
    ]);
    expectWritten(notices, [...sampleNames, "Purchasing", "Grants", "Kim Chen"]);
  });
});
