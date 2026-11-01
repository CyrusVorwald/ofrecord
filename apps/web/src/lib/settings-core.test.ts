import type { DelegationRow } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import type { Webhook } from "@/lib/tables";
import {
  awayOf,
  cannotDelegateTo,
  delegationFields,
  delegationGroups,
  undoDelegation,
  zonedMidnight,
} from "./delegations";
import { assistantLine, ceilingLine, ceilingWith, loosens } from "./organization-settings";
import { failingText, isFailing, lastDeliveryText, lastFailed } from "./webhook-health";

const at = "2026-10-12T14:02:00.000Z";
const now = new Date("2026-10-12T14:09:00.000Z");

const delegation = (n: number, fields: Partial<DelegationRow> = {}): DelegationRow => ({
  id: `d${n}`,
  project_id: "p1",
  from_actor_id: "me",
  to_actor_id: "lee",
  requirement_kinds: ["approval"],
  starts_at: at,
  ends_at: "2026-10-25T00:00:00.000Z",
  revoked_at: null,
  standing: "in_force",
  text: `Delegation ${n}.`,
  may_revoke: true,
  group_id: null,
  time_zone: null,
  ...fields,
});
const projects = [
  { id: "p1", name: "Purchasing" },
  { id: "p2", name: "Grants" },
];

describe("delegations as the settings show them (SA-6)", () => {
  it("shows those made together as one row naming each project", () => {
    const rows = delegationGroups(
      [
        delegation(1, { group_id: "g" }),
        delegation(2, { group_id: "g", project_id: "p2" }),
        delegation(3),
      ],
      projects,
    );
    expect(rows.map((r) => [r.id, r.projectNames, r.members.length])).toEqual([
      ["g", ["Purchasing", "Grants"], 2],
      ["d3", ["Purchasing"], 1],
    ]);
    expect(delegationGroups([delegation(3)], projects.slice(0, 1))[0]?.projectNames).toEqual([]);
  });

  it("says the reader is away while a delegation they made is in force, and by whom they are covered", () => {
    const names = (id: string) => ({ lee: "Lee Park", sam: "Sam Lee" })[id];
    expect(awayOf([delegation(1)], "me", names)).toMatchObject({
      sentence: "Away until 24 October 2026. Lee Park decides for you.",
      short: "Away until 24 Oct",
    });
    expect(
      awayOf(
        [delegation(1), delegation(2, { to_actor_id: "sam", ends_at: "2026-10-30T00:00:00.000Z" })],
        "me",
        names,
      )?.sentence,
    ).toBe("Away until 29 October 2026. Lee Park and Sam Lee decide for you.");
    expect(awayOf([delegation(1, { standing: "scheduled" })], "me", names)).toBeUndefined();
    expect(awayOf([delegation(1, { from_actor_id: "sam" })], "me", names)).toBeUndefined();
  });

  it("names a delegation's last day in the reader's zone where it names none, as a member's standing does (CMP-3)", () => {
    const pinned = document.documentElement.dataset.timeZone;
    document.documentElement.dataset.timeZone = "America/New_York";
    try {
      // Its last instant is 01:59 on 25 October in UTC, 21:59 on 24 October in New York.
      const late = delegation(1, { ends_at: "2026-10-25T02:00:00.000Z", time_zone: null });
      expect(awayOf([late], "me", () => "Lee Park")?.short).toBe("Away until 24 Oct");
    } finally {
      document.documentElement.dataset.timeZone = pinned;
    }
  });

  it("undoes a revoke by delegating again only what it ended, together for a group", async () => {
    const sent: [string, unknown][] = [];
    const send = async (operation: string, input: unknown) => {
      sent.push([operation, input]);
      return {};
    };
    const [group] = delegationGroups(
      [
        delegation(1, { group_id: "g" }),
        delegation(2, { group_id: "g", project_id: "p2" }),
        // Ended before by a manager of its project: the Undo never brings it back.
        delegation(3, { group_id: "g", project_id: "p3", standing: "revoked", may_revoke: false }),
      ],
      [...projects, { id: "p3", name: "Facilities" }],
    );
    await undoDelegation(group as NonNullable<typeof group>, "Revoked").revert?.(send as never);
    expect(sent).toEqual([
      [
        "delegate-across-projects",
        expect.objectContaining({
          project_ids: ["p1", "p2"],
          reason: "Undo of the revoke a moment before.",
        }),
      ],
    ]);
  });

  it("names days at their local midnight in the reader's zone, so tomorrow never starts today", () => {
    expect(zonedMidnight("2026-10-24", "America/New_York")).toBe("2026-10-24T04:00:00.000Z");
    expect(zonedMidnight("2026-11-02", "America/New_York")).toBe("2026-11-02T05:00:00.000Z");
    expect(zonedMidnight("2026-10-24", "UTC")).toBe("2026-10-24T00:00:00.000Z");
    const data = { to: "lee", starts: "2026-10-24", until: "2026-10-30", reason: " " };
    const sent = delegationFields(data, {
      from: undefined,
      kinds: ["approval"],
      timeZone: "America/New_York",
    });
    expect(sent).toEqual({
      to_actor_id: "lee",
      requirement_kinds: ["approval"],
      starts_at: "2026-10-24T04:00:00.000Z",
      ends_at: "2026-10-31T04:00:00.000Z",
      time_zone: "America/New_York",
    });
    // Planned at 21:00 in New York on 23 October, it has not started yet.
    expect(Date.parse(sent.starts_at ?? "") > Date.parse("2026-10-24T01:00:00Z")).toBe(true);
  });

  it("says the away line's day in the zone it was named in", () => {
    const names = (id: string) => ({ lee: "Lee Park" })[id];
    expect(
      awayOf(
        [delegation(1, { ends_at: "2026-10-31T04:00:00.000Z", time_zone: "America/New_York" })],
        "me",
        names,
      ),
    ).toMatchObject({
      sentence: "Away until 30 October 2026. Lee Park decides for you.",
      short: "Away until 30 Oct",
    });
  });

  it("says why a delegate cannot act in a project, as the server would refuse them", () => {
    const directory = {
      members: [{ id: "m-lee", actor_id: "lee", display_name: "Lee Park", status: "active" }],
      grants: [
        { member_id: "m-lee", role_id: "finance", project_id: "p1" },
        { member_id: "m-lee", role_id: "viewer", project_id: "p2" },
      ],
      roles: [
        { id: "finance", permissions: ["project.cases.read_all", "project.assignments.complete"] },
        { id: "viewer", permissions: ["project.cases.read_all"] },
      ],
    };
    expect(
      cannotDelegateTo("lee", projects[0] as { id: string; name: string }, directory),
    ).toBeUndefined();
    expect(cannotDelegateTo("lee", projects[1] as { id: string; name: string }, directory)).toBe(
      "Lee Park cannot decide in Grants.",
    );
    expect(cannotDelegateTo("lee", { id: "p3", name: "Facilities" }, directory)).toBe(
      "Lee Park cannot read every case or decide in Facilities.",
    );
  });
});

const hook = (fields: Partial<Webhook> = {}): Webhook => ({
  id: "w",
  url: "https://hooks.example/1",
  description: null,
  events: [],
  status: "active",
  disabled_reason: null,
  disabled_at: null,
  owner_actor_id: "me",
  installation_id: null,
  api_version: "2026-10-11",
  secret_hint: "ab12",
  previous_secret_expires_at: null,
  created_at: at,
  last_delivery: null,
  failing_since: null,
  ...fields,
});

describe("a webhook's health in words (SA-7)", () => {
  it("says how the last delivery went", () => {
    expect(lastDeliveryText(hook(), now)).toBe("Nothing sent yet");
    expect(
      lastDeliveryText(hook({ last_delivery: { status: "delivered", at, status_code: 200 } }), now),
    ).toBe("Delivered 7m ago");
    const failing = hook({
      last_delivery: { status: "pending", at, status_code: 405 },
      failing_since: at,
    });
    expect(lastDeliveryText(failing, now)).toBe("Last delivery failed, 405, 7m ago");
    expect(lastFailed(failing)).toBe(true);
    expect(
      lastDeliveryText(hook({ last_delivery: { status: "pending", at, status_code: null } }), now),
    ).toBe("Waiting to send");
  });

  it("says since when an active webhook is failing, and nothing once it is off", () => {
    const failing = hook({ failing_since: at });
    expect(isFailing(failing)).toBe(true);
    expect(failingText(failing)).toBe(
      "On, failing since 12 October 2026, 14:02 UTC. It turns off after three days of failures.",
    );
    expect(failingText(hook({ failing_since: at, status: "disabled" }))).toBeUndefined();
  });
});

const settings = {
  checks_ceiling: null,
  checks_ceiling_default: "advise",
  checks_ceiling_profile: "require",
  checks_ceiling_in_force: "advise",
} as const;

describe("the organization's settings in sentences (SA-8)", () => {
  it("says the ceiling in force and whether a choice loosens it", () => {
    expect(ceilingLine(settings)).toBe(
      "Checks advise the requester and the reviewer. Not set here, so the deployment's default applies. This deployment allows up to require.",
    );
    expect(ceilingWith(settings, "decide")).toBe("require");
    expect(loosens(settings, "require")).toBe(true);
    expect(loosens(settings, "off")).toBe(false);
    expect(loosens(settings, null)).toBe(false);
  });

  it("says whether the assistant is on", () => {
    const assistant = {
      assistant_enabled: false,
      assistant_enabled_default: true,
      assistant_available: true,
      assistant_in_force: false,
    };
    expect(assistantLine(assistant)).toBe("The assistant is off.");
    expect(assistantLine({ ...assistant, assistant_available: false })).toBe(
      "This deployment has no assistant.",
    );
  });
});
