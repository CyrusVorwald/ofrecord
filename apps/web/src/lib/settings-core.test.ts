import type { DelegationRow } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import type { Webhook } from "@/lib/tables";
import {
  awayOf,
  delegationFields,
  delegationGroups,
  startOfDay,
  undoDelegation,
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

  it("undoes a revoke by delegating the rest of its time again, together for a group", async () => {
    const sent: [string, unknown][] = [];
    const send = async (operation: string, input: unknown) => {
      sent.push([operation, input]);
      return {};
    };
    const [group] = delegationGroups(
      [delegation(1, { group_id: "g" }), delegation(2, { group_id: "g", project_id: "p2" })],
      projects,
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
    expect(startOfDay("2026-10-14")).toBe("2026-10-14T00:00:00.000Z");
    const data = new FormData();
    data.set("to_actor_id", "lee");
    data.set("starts", "2026-10-14");
    data.set("until", "2026-10-20");
    data.set("reason", " ");
    expect(delegationFields(data, { from: undefined, kinds: ["approval"] })).toEqual({
      to_actor_id: "lee",
      requirement_kinds: ["approval"],
      starts_at: "2026-10-14T00:00:00.000Z",
      ends_at: "2026-10-21T00:00:00.000Z",
    });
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
  api_version: "2026-10-21",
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
    ).toBe("Delivered 7 minutes ago");
    const failing = hook({
      last_delivery: { status: "pending", at, status_code: 405 },
      failing_since: at,
    });
    expect(lastDeliveryText(failing, now)).toBe("Last delivery failed, 405, 7 minutes ago");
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
