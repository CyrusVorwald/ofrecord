import { describe, expect, it } from "vitest";
import { exportCounts, exportStanding, exportTitle, sizeText } from "./exports";
import type { ExportRow } from "./tables";

const row = (over: Partial<ExportRow>): ExportRow => ({
  id: "e1",
  kind: "organization",
  filters: {},
  status: "ready",
  failure_reason: null,
  as_of: "2026-10-21T12:00:00Z",
  counts: { cases: 2, packages: 1, members: 4, audit_events: 90 },
  left_out: [],
  size_bytes: 4_404_019,
  sha256: "a".repeat(64),
  ready_at: "2026-10-21T12:01:00Z",
  expires_at: "2026-10-28T12:01:00Z",
  requested_by_actor_id: "a1",
  created_at: "2026-10-21T12:00:00Z",
  ...over,
});

describe("an export's row (SET-X6)", () => {
  it("says sizes as a person reads them", () => {
    expect(sizeText(820)).toBe("820 bytes");
    expect(sizeText(14_336)).toBe("14 KB");
    expect(sizeText(4_404_019)).toBe("4.2 MB");
  });

  it("names what it holds and where it stands", () => {
    expect(exportTitle(row({}))).toBe("Everything the organization holds");
    expect(
      exportTitle(
        row({
          kind: "audit_log",
          filters: {
            kind: "role.granted",
            own: true,
            actor_id: "a1",
            from: "2026-10-14T00:00:00Z",
          },
        }),
        () => "Ada Approver",
      ),
    ).toBe(
      "Audit log: Roles granted, by Ada Approver, acts on their own item, from 14 October 2026",
    );
    expect(exportStanding(row({}))).toBe("Ready, 4.2 MB. Available until 28 October 2026.");
    expect(exportStanding(row({ status: "building" }))).toBe(
      "Being built. You are emailed when it is ready.",
    );
    expect(exportStanding(row({ status: "failed", failure_reason: "It failed." }))).toBe(
      "It failed.",
    );
    expect(exportCounts(row({}))).toBe("2 cases in 1 audit package, 4 members, 90 audit events");
  });
});
