import { describe, expect, it } from "vitest";
import { auditFilter, channelText, narrowed, validateAuditSearch, whoActed } from "./audit-log";

describe("the audit log's search (SA-3)", () => {
  it("keeps what it knows from the address and drops the rest", () => {
    expect(
      validateAuditSearch({
        q: "  grant ",
        actor: "a1",
        time: "week",
        own: "true",
        kind: "",
        x: 1,
      }),
    ).toEqual({ q: "grant", actor: "a1", time: "week", own: true });
    expect(validateAuditSearch({ time: "year", own: "no" })).toEqual({});
    expect(narrowed({})).toBe(false);
    expect(narrowed({ own: true })).toBe(true);
  });

  it("asks the server with the window counted back from now", () => {
    const now = new Date("2026-10-21T12:00:00Z");
    expect(auditFilter({ q: "x", actor: "a1", own: true, time: "day" }, now)).toEqual({
      q: "x",
      actor_id: "a1",
      own: true,
      from: "2026-10-20T12:00:00.000Z",
    });
  });

  it("names who acted and how", () => {
    expect(whoActed(null, () => null)).toBe("OfRecord");
    expect(whoActed("a", () => null)).toBe("Someone");
    expect(whoActed("a", () => "Avery Admin")).toBe("Avery Admin");
    expect(channelText("mcp:claude-code")).toBe("MCP client claude-code");
    expect(channelText("web")).toBe("Web");
  });
});
