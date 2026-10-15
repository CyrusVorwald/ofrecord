import { describe, expect, it } from "vitest";
import { excludedSpeaker } from "./speaker-exclusion.ts";

const ana = { id: "a1", actorId: null, name: "Ana Ruiz", platformIdentity: "ana@ferncliff.org" };
const rowan = { id: "a2", actorId: "rowan", name: "Rowan Reviewer", platformIdentity: null };

describe("speaker exclusion (ADR 0018, section 6, layer 6)", () => {
  it("leaves out the capturing person's own channel when they are excluded, and no one else on it", () => {
    expect(excludedSpeaker({ channel: 0, speakerLabel: null }, [rowan], "rowan")).toBe(rowan);
    expect(excludedSpeaker({ channel: 0, speakerLabel: null }, [ana], "rowan")).toBeNull();
  });

  it("keeps the others' channel, whose speakers cannot be told apart without a voiceprint", () => {
    expect(excludedSpeaker({ channel: 1, speakerLabel: null }, [ana, rowan], "rowan")).toBeNull();
  });

  it("matches a platform's speaker by name or platform identity, whatever the case and spaces", () => {
    expect(excludedSpeaker({ channel: null, speakerLabel: " ana ruiz" }, [ana], null)).toBe(ana);
    expect(excludedSpeaker({ channel: null, speakerLabel: "ANA@ferncliff.org" }, [ana], null)).toBe(
      ana,
    );
    expect(excludedSpeaker({ channel: null, speakerLabel: "Rowan" }, [ana], null)).toBeNull();
    expect(excludedSpeaker({ channel: null, speakerLabel: null }, [ana], null)).toBeNull();
  });
});
