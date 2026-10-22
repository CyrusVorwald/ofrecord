import { describe, expect, it } from "vitest";
import { remindTargets } from "./remind.ts";

const named = (id: string, actor: string) => ({
  id,
  assignee_actor_id: actor,
  assignee_role: null,
});
const pool = (id: string, role: string) => ({ id, assignee_actor_id: null, assignee_role: role });
const persons = new Set(["sam", "lee", "kim", "ana"]);

describe("remindTargets", () => {
  it("tells and names the named people it waits on, and a pool's other members by its Role", () => {
    expect(
      remindTargets({
        open: [named("a1", "sam"), pool("a2", "Finance")],
        waitingOn: ["sam", "lee", "kim"],
        persons,
        self: "ana",
      }),
    ).toEqual({
      recipients: [
        { actorId: "sam", assignmentId: "a1" },
        { actorId: "lee", assignmentId: "a2" },
        { actorId: "kim", assignmentId: "a2" },
      ],
      asking: { actorIds: ["sam"], roles: ["Finance"] },
      onlyYou: false,
    });
  });

  it("tells neither nor names one it does not wait on, nor an Actor who is not a person", () => {
    expect(
      remindTargets({
        open: [named("a1", "sam"), named("a2", "app"), named("a3", "lee")],
        waitingOn: ["app", "lee"],
        persons,
        self: "ana",
      }),
    ).toEqual({
      recipients: [{ actorId: "lee", assignmentId: "a3" }],
      asking: { actorIds: ["lee"], roles: [] },
      onlyYou: false,
    });
  });

  it("leaves out the person reminding, and a pool that holds no one else", () => {
    const yours = remindTargets({
      open: [named("a1", "kim"), pool("a2", "Finance")],
      waitingOn: ["kim", "sam"],
      persons,
      self: "sam",
    });
    expect(yours).toEqual({
      recipients: [{ actorId: "kim", assignmentId: "a1" }],
      asking: { actorIds: ["kim"], roles: [] },
      onlyYou: false,
    });
    expect(
      remindTargets({ open: [pool("a2", "Finance")], waitingOn: ["sam"], persons, self: "sam" }),
    ).toEqual({ recipients: [], asking: { actorIds: [], roles: [] }, onlyYou: true });
  });
});
