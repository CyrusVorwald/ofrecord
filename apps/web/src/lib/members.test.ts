import { describe, expect, it } from "vitest";
import type { Member } from "@/lib/tables";
import {
  emailsOf,
  formatMonth,
  lastSeenText,
  memberGroups,
  membersShown,
  standingOf,
  validateMembersSearch,
} from "./members";

const at = "2026-10-01T09:00:00.000Z";
const now = new Date("2026-10-21T12:00:00.000Z");
const member = (name: string, status: Member["status"], more: Partial<Member> = {}): Member => ({
  id: name,
  actor_id: name,
  email: `${name.toLowerCase().replace(" ", ".")}@example.com`,
  display_name: name,
  status,
  created_at: at,
  email_state: null,
  joined_at: status === "invited" ? null : at,
  last_seen_at: null,
  away_until: null,
  away_time_zone: null,
  invited_at: status === "invited" ? at : null,
  ...more,
});
const everyone = [
  member("Rowan Reviewer", "active"),
  member("Ada Approver", "active"),
  member("Pat Planner", "invited"),
  member("Quinn Former", "removed"),
];

describe("the members table", () => {
  it("reads its address, keeping a known status and a search with words", () => {
    expect(validateMembersSearch({ q: " rowan ", status: "invited", invite: "true" })).toEqual({
      q: "rowan",
      status: "invited",
      invite: true,
    });
    expect(validateMembersSearch({ q: " ", status: "gone" })).toEqual({});
  });

  it("searches name and email, filters by status, sorts by name, and groups Active, Invited, Removed", () => {
    expect(membersShown(everyone, {}).map((m) => m.display_name)).toEqual([
      "Ada Approver",
      "Pat Planner",
      "Quinn Former",
      "Rowan Reviewer",
    ]);
    expect(membersShown(everyone, { q: "ROWAN.re" }).map((m) => m.id)).toEqual(["Rowan Reviewer"]);
    expect(membersShown(everyone, { status: "removed" }).map((m) => m.id)).toEqual([
      "Quinn Former",
    ]);
    expect(
      memberGroups(membersShown(everyone, {})).map((g) => [g.status, g.members.length]),
    ).toEqual([
      ["active", 2],
      ["invited", 1],
      ["removed", 1],
    ]);
  });

  it("says a member's standing, month joined, and last seen in words", () => {
    expect(standingOf(member("Pat", "invited"), now)).toBe("Invited 1 October 2026");
    expect(
      standingOf(member("Sam", "active", { away_until: "2026-10-25T00:00:00.000Z" }), now),
    ).toBe("Away until 24 October 2026");
    // In the zone its days were named in, wherever the reader is (final review I7): New York's
    // midnight ending 24 October is 04:00 UTC on the 25th.
    expect(
      standingOf(
        member("Lee", "active", {
          away_until: "2026-10-25T04:00:00.000Z",
          away_time_zone: "America/New_York",
        }),
        now,
      ),
    ).toBe("Away until 24 October 2026");
    expect(standingOf(member("Ada", "active"), now)).toBeUndefined();
    expect(formatMonth(at)).toBe("Oct 2026");
    expect(lastSeenText(member("Ada", "active"), now)).toBe("Never");
    expect(lastSeenText(member("Ada", "active", { last_seen_at: now.toISOString() }), now)).toBe(
      "Just now",
    );
    expect(standingOf(member("Quinn", "removed", { joined_at: null }), now)).toBe(
      "Invitation cancelled",
    );
    expect(
      standingOf(member("Pat", "invited", { invited_at: "2026-10-20T12:00:00.000Z" }), now),
    ).toBe("Invited 1 day ago");
    expect(
      lastSeenText(member("Ada", "active", { last_seen_at: "2026-10-21T10:00:00.000Z" }), now),
    ).toBe("2 hours ago");
  });

  it("splits the addresses an invite names, each once", () => {
    expect(emailsOf("a@x.gov, b@x.gov;c@x.gov\n a@x.gov  ")).toEqual([
      "a@x.gov",
      "b@x.gov",
      "c@x.gov",
    ]);
    expect(emailsOf("  ")).toEqual([]);
  });
});
