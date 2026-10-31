import { describe, expect, it } from "vitest";
import {
  exportCounts,
  exportKindNames,
  exportSaid,
  exportStanding,
  exportTitle,
  sizeText,
} from "./exports";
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
  filename: null,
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

  it("names a list's export by its list and counts its rows in its own noun (second review S2)", () => {
    const cases = row({
      kind: "case_list",
      filters: { list_name: "Overdue", noun: { one: "case", many: "cases" } },
      counts: { cases: 12_340 },
    });
    expect(exportTitle(cases)).toBe("Case list: Overdue");
    expect(exportCounts(cases)).toBe("12,340 cases");
    expect(exportTitle(row({ kind: "case_list", filters: { list_name: "Cases" } }))).toBe(
      "Case list",
    );
    const parties = row({
      kind: "record_list",
      filters: {
        list_name: "Parties",
        object_plural: "Parties",
        noun: { one: "party", many: "parties" },
      },
      counts: { records: 8_000 },
    });
    expect(exportTitle(parties)).toBe("Parties");
    expect(exportCounts(parties)).toBe("8,000 parties");
    expect(
      exportTitle(
        row({ kind: "record_list", filters: { list_name: "Active", object_plural: "Vendors" } }),
      ),
    ).toBe("Vendors: Active");
    expect(exportCounts(row({ kind: "record_list", counts: { records: 1 } }))).toBe("1 record");
    expect(Object.values(exportKindNames)).toEqual([
      "Organization export",
      "Audit log export",
      "Case list export",
      "Records export",
    ]);
  });
});

describe("an export of another kind than a list, as its toast says it (final review I6)", () => {
  it("is named by its kind", () => {
    expect(exportSaid({ kind: "audit_log", filters: {}, counts: { events: 8 } })).toBe(
      "Audit log export, 8 events",
    );
  });
});
