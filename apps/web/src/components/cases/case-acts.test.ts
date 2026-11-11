import { describe, expect, it } from "vitest";
import { caseRow, openRequirement } from "@/testing/stories";
import { remindable, remindItem, toFollow, toRead, toRemind, toUnfollow } from "./case-acts";

const waiting = openRequirement({ id: "budget", name: "Budget review" });
const stuck = openRequirement({ id: "site", name: "Site visit", no_one_able: true });
const summary = (open_requirements = [waiting]) => ({
  active_stages: [],
  open_requirements,
  overdue: false,
  following: false,
  may_remind: false,
});

describe("what a list's acts apply to (CL-3)", () => {
  const followed = caseRow(1, {
    unread_comments: 2,
    last_comment_at: "2026-09-26T08:00:00.000Z",
    summary: { ...summary(), following: true },
  });
  const unfollowed = caseRow(2, { summary: summary([stuck]) });

  it("follows what the reader does not, unfollows what they do, and reads what is unread", () => {
    expect(toFollow([followed, unfollowed]).ok.map((r) => r.number)).toEqual([2]);
    expect(toFollow([followed]).skipped[0]?.reason).toBe("You already follow Case 1.");
    expect(toUnfollow([followed, unfollowed]).ok.map((r) => r.number)).toEqual([1]);
    expect(toRead([followed, unfollowed]).skipped).toEqual([
      { id: unfollowed.id, caseNumber: 2, reason: "Case 2 has no comments you have not read." },
    ]);
  });

  it("reminds about each requirement someone else can act on, for whoever started the case", () => {
    expect(remindable(followed).map((r) => r.id)).toEqual(["budget"]);
    expect(remindable(unfollowed)).toEqual([]);
    const legal = openRequirement({ id: "legal", name: "Legal review" });
    expect(
      remindable(caseRow(3, { summary: summary([waiting, stuck, legal]) })).map((r) => r.id),
    ).toEqual(["budget", "legal"]);
    // Whoever may remind, as the server says on each row (engine:K-1).
    const mine = (row: typeof followed) => ({
      ...row,
      summary: { ...row.summary, may_remind: true },
    });
    expect(toRemind([mine(followed), mine(unfollowed)])).toMatchObject({
      ok: [mine(followed)],
      skipped: [{ reason: "Case 2 waits on no one you can remind." }],
    });
    // Someone the server says may not remind is told why.
    expect(toRemind([followed]).skipped[0]?.reason).toBe(
      "You did not start Case 1, so you cannot remind its people.",
    );
    // As of an earlier time the server says no one may remind, the starter too: the list says why.
    expect(toRemind([followed], true).skipped[0]?.reason).toBe(
      "Case 1 is shown as it was at an earlier time. Read the list as of now to remind its people.",
    );
    expect(remindItem(followed, waiting)).toMatchObject({
      caseId: followed.id,
      caseNumber: 1,
      requirementId: "budget",
      requirementName: "Budget review",
    });
  });
});
