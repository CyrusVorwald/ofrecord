import { describe, expect, it } from "vitest";
import {
  participantMatches,
  participantStanding,
} from "@/components/settings/outside-participants";
import { countsLine } from "@/components/settings/projects";
import { administrator } from "@/testing/stories";
import { sectionMatches, settingsGroups } from "./settings-nav";

describe("the settings navigation's search", () => {
  it("finds a section by its name or a keyword, every word typed", () => {
    expect(sectionMatches("Webhooks", "web")).toBe(true);
    expect(sectionMatches("Profile", "TIME zone")).toBe(true);
    expect(sectionMatches("Profile", "zone webhooks")).toBe(false);
  });

  it("leaves out a group with no section that matches", () => {
    expect(settingsGroups(administrator(), false, "invite").map((g) => g.label)).toEqual([
      "Organization",
    ]);
  });
});

describe("a project's counts", () => {
  it("says each count in one line, one and many", () => {
    expect(countsLine({ project_id: "p", open_cases: 1, processes: 2, people: 1 })).toBe(
      "1 open case · 2 processes · 1 person",
    );
    expect(countsLine(undefined)).toBe("");
  });
});

describe("an outside participant's row", () => {
  const nora = {
    actor_id: "a",
    display_name: "Nora Vance",
    email: "nora@ferncliff.example",
    party_record_id: "r",
    party_name: "Ferncliff Housing Alliance",
    invited_by_actor_id: "x",
    invited_at: "2026-10-01T00:00:00.000Z",
    last_acted_at: null,
    last_asked_at: "2026-10-19T09:00:00.000Z",
    disabled_at: null,
    disabled_by_actor_id: null,
    email_state: null,
    disabling: null,
  };
  it("says when a case last asked them, or that they are disabled", () => {
    expect(participantStanding(nora, new Date("2026-10-22T09:00:00.000Z"))).toBe(
      "Last asked 3d ago",
    );
    expect(participantStanding({ ...nora, last_asked_at: null })).toBe("Not asked yet");
    expect(participantStanding({ ...nora, disabled_at: "2026-10-20T00:00:00.000Z" })).toBe(
      "Disabled",
    );
  });
  it("is found by name, address, or party", () => {
    expect(participantMatches(nora, "ferncliff housing")).toBe(true);
    expect(participantMatches(nora, "marrow")).toBe(false);
    expect(participantMatches(nora, undefined)).toBe(true);
  });
});
