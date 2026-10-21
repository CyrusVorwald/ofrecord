import { describe, expect, it } from "vitest";
import { emptyWords } from "./meetings";

describe("emptyWords", () => {
  const upload = { source: "upload", platform_state: null } as const;

  it("tells someone who did not attend a meeting with a transcript that it is the attendees'", () => {
    const theirs = "The transcript is for the people who attended.";
    expect(emptyWords({ ...upload, capture_state: "ended" }, false)).toBe(theirs);
    expect(
      emptyWords({ source: "teams", platform_state: "fetched", capture_state: "ended" }, false),
    ).toBe(theirs);
    for (const capture_state of ["capturing", "ended"] as const)
      expect(emptyWords({ source: "ofrecord", platform_state: null, capture_state }, false)).toBe(
        theirs,
      );
  });

  it("tells someone who did not attend a meeting with no transcript where it stands", () => {
    expect(
      emptyWords({ source: "ofrecord", platform_state: null, capture_state: "scheduled" }, false),
    ).toBe("No transcript yet.");
    expect(
      emptyWords({ source: "teams", platform_state: "waiting", capture_state: "scheduled" }, false),
    ).toBe("Microsoft Teams, transcript after the meeting");
  });

  it("says Listening only while a capture runs, and that an ended one has no line", () => {
    expect(emptyWords({ ...upload, capture_state: "capturing" }, true)).toBe("Listening…");
    expect(emptyWords({ ...upload, capture_state: "starting" }, true)).toBe("Listening…");
    expect(emptyWords({ ...upload, capture_state: "ended" }, true)).toBe("No transcript lines.");
    expect(emptyWords({ ...upload, capture_state: "paused" }, true)).toBe("No transcript lines.");
    expect(emptyWords({ ...upload, capture_state: "scheduled" }, true)).toBe(
      "No transcript yet. Upload the meeting's transcript.",
    );
  });

  it("says where a Teams meeting's transcript stands to an attendee", () => {
    expect(
      emptyWords({ source: "teams", platform_state: "fetched", capture_state: "ended" }, true),
    ).toBe("Transcript from Microsoft Teams");
  });
});
