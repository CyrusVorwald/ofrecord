import { describe, expect, it } from "vitest";
import { type Asking, remindTargets } from "./remind.ts";

const named = (assignmentId: string, actor: string): Asking => ({
  assignmentId,
  role: null,
  reaches: [actor],
});
const pool = (assignmentId: string, role: string, reaches: string[]): Asking => ({
  assignmentId,
  role,
  reaches,
});
const persons = new Set(["sam", "lee", "kim", "ana", "admin", "esc"]);
const base = {
  persons,
  self: "ana",
  delegations: [] as { from: string; to: string }[],
  addressees: { escalation: [] as string[], administrators: ["admin"] },
};

describe("remindTargets", () => {
  it("tells and names the named people it waits on, and a pool's members by its Role", () => {
    expect(
      remindTargets({
        ...base,
        asking: [named("a1", "sam"), pool("a2", "Finance", ["lee", "kim"])],
      }),
    ).toEqual({
      recipients: [
        { actorId: "sam", assignmentId: "a1" },
        { actorId: "lee", assignmentId: "a2" },
        { actorId: "kim", assignmentId: "a2" },
      ],
      asking: { actorIds: ["sam"], roles: ["Finance"] },
      onlyYou: false,
      unreached: [],
    });
  });

  it("files each member under the pool whose Role reaches them, and names only pools that told someone", () => {
    // A fallback Controller pool beside a Finance pool whose one holder is barred: only the
    // Controller members are told, under the Controller pool's Assignment.
    expect(
      remindTargets({
        ...base,
        asking: [pool("a1", "Finance", []), pool("a2", "Controller", ["lee", "kim"])],
      }),
    ).toEqual({
      recipients: [
        { actorId: "lee", assignmentId: "a2" },
        { actorId: "kim", assignmentId: "a2" },
      ],
      asking: { actorIds: [], roles: ["Controller"] },
      onlyYou: false,
      unreached: [],
    });
  });

  it("leaves out the person reminding, and a pool that holds no one else", () => {
    expect(
      remindTargets({
        ...base,
        self: "sam",
        asking: [named("a1", "kim"), pool("a2", "Finance", ["sam"])],
      }),
    ).toEqual({
      recipients: [{ actorId: "kim", assignmentId: "a1" }],
      asking: { actorIds: ["kim"], roles: [] },
      onlyYou: false,
      unreached: [],
    });
    expect(
      remindTargets({ ...base, self: "sam", asking: [pool("a2", "Finance", ["sam"])] }),
    ).toEqual({
      recipients: [],
      asking: { actorIds: [], roles: [] },
      onlyYou: true,
      unreached: [],
    });
  });

  it("reminds an App or Agent through the escalation, else the administrators, and says when no one is left", () => {
    const app = [named("a1", "filer")];
    expect(remindTargets({ ...base, asking: app })).toMatchObject({
      recipients: [{ actorId: "admin", assignmentId: "a1" }],
      asking: { actorIds: ["admin"], roles: [] },
    });
    const escalated = { escalation: ["esc"], administrators: ["admin"] };
    expect(remindTargets({ ...base, asking: app, addressees: escalated })).toMatchObject({
      recipients: [{ actorId: "esc", assignmentId: "a1" }],
      asking: { actorIds: ["esc"], roles: [] },
    });
    // The administrator reminding is never told, so no one is, and the App is named.
    expect(remindTargets({ ...base, self: "admin", asking: app })).toEqual({
      recipients: [],
      asking: { actorIds: [], roles: [] },
      onlyYou: false,
      unreached: ["filer"],
    });
  });

  it("never tells a delegator their delegate reminds for, and tells a reminder's delegate in their place", () => {
    // Kim is away with a delegation to Sam: Sam's reminder about Kim's work tells no one.
    const away = [{ from: "kim", to: "sam" }];
    expect(
      remindTargets({ ...base, self: "sam", delegations: away, asking: [named("a1", "kim")] }),
    ).toEqual({
      recipients: [],
      asking: { actorIds: [], roles: [] },
      onlyYou: true,
      unreached: [],
    });
    // Kim reminding about her own work, Sam covering it is told and named.
    expect(
      remindTargets({ ...base, self: "kim", delegations: away, asking: [named("a1", "kim")] }),
    ).toEqual({
      recipients: [{ actorId: "sam", assignmentId: "a1" }],
      asking: { actorIds: ["sam"], roles: [] },
      onlyYou: false,
      unreached: [],
    });
  });
});
