import { describe, expect, it } from "vitest";
import {
  type AuditSubject,
  auditFilter,
  channelText,
  narrowed,
  onWhat,
  validateAuditSearch,
  whoActed,
} from "./audit-log";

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

  it("names what an event is about, and links where it is shown (SA-3)", () => {
    const event = (fields: Partial<AuditSubject>): AuditSubject => ({
      subject_kind: null,
      subject_id: null,
      project_id: null,
      subject_name: null,
      detail: {},
      actor_id: null,
      ...fields,
    });
    const slugOf = (id: string) => ({ p1: "purchasing" })[id];
    expect(onWhat(event({ subject_kind: "webhook", subject_id: "w1" }))).toEqual({
      label: "Webhook",
      to: "/settings/webhooks/w1",
    });
    // A case by its label, within its Project; one whose Project the reader cannot read, unlinked.
    const ofCase = { subject_kind: "case", subject_id: "c1", subject_name: "Case 12" };
    expect(onWhat(event({ ...ofCase, project_id: "p1" }), slugOf)).toEqual({
      label: "Case 12",
      to: "/projects/purchasing/cases/c1",
    });
    expect(onWhat(event({ ...ofCase, project_id: "p2" }), slugOf)).toEqual({ label: "Case 12" });
    // A role grant is shown on its member's page.
    expect(
      onWhat(event({ subject_kind: "role_grant", subject_id: "g1", detail: { member_id: "m1" } })),
    ).toEqual({ label: "Role grant", to: "/settings/members/m1" });
    expect(onWhat(event({ subject_kind: "meeting", subject_id: "x" }))).toEqual({
      label: "Meeting",
    });
    expect(onWhat(event({ subject_kind: "meeting_thing", subject_id: "x" }))).toEqual({
      label: "meeting thing",
    });
    // A draft opens for its writer alone.
    const draft = { subject_kind: "draft", subject_id: "d1", actor_id: "a1" };
    expect(onWhat(event(draft), slugOf, "a1")).toEqual({ label: "Draft", to: "/drafts/d1" });
    expect(onWhat(event(draft), slugOf, "a2")).toEqual({ label: "Draft" });
    expect(onWhat(event({}))).toBeNull();
  });
});
