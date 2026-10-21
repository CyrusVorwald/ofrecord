import { describe, expect, it } from "vitest";
import { caseRow, openRequirement, PROJECT_ID, people, session } from "@/testing/stories";
import { remindable, remindItem, toFollow, toRead, toRemind, toUnfollow } from "./case-acts";

const waiting = openRequirement({ id: "budget", name: "Budget review" });
const stuck = openRequirement({ id: "site", name: "Site visit", no_one_able: true });
const summary = (open_requirements = [waiting]) => ({
  active_stages: [],
  open_requirements,
  overdue: false,
  following: false,
});

describe("what a list's acts apply to (CL-3)", () => {
  const followed = caseRow(1, { unread_comments: 2, summary: { ...summary(), following: true } });
  const unfollowed = caseRow(2, { summary: summary([stuck]) });

  it("follows what the reader does not, unfollows what they do, and reads what is unread", () => {
    expect(toFollow([followed, unfollowed]).ok.map((r) => r.number)).toEqual([2]);
    expect(toFollow([followed]).skipped[0]?.reason).toBe("You already follow Case 1.");
    expect(toUnfollow([followed, unfollowed]).ok.map((r) => r.number)).toEqual([1]);
    expect(toRead([followed, unfollowed]).skipped).toEqual([
      { id: unfollowed.id, caseNumber: 2, reason: "Case 2 has no comments you have not read." },
    ]);
  });

  it("reminds about the first requirement someone can act on, for whoever may remind", () => {
    expect(remindable(followed)?.id).toBe("budget");
    expect(remindable(unfollowed)).toBeUndefined();
    const manager = session(people.ada, {
      organization: [],
      projects: { [PROJECT_ID]: ["project.read", "project.assignments.manage"] },
    });
    expect(toRemind([followed, unfollowed], manager)).toMatchObject({
      ok: [followed],
      skipped: [{ reason: "Case 2 waits on no one you can remind." }],
    });
    // Someone who neither started it nor manages assignments is told why.
    expect(toRemind([followed], session()).skipped[0]?.reason).toBe(
      "You did not start Case 1, so you cannot remind its people.",
    );
    expect(remindItem(followed, waiting)).toMatchObject({
      caseId: followed.id,
      caseNumber: 1,
      requirementId: "budget",
      requirementName: "Budget review",
    });
  });
});
