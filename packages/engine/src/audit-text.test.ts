import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { auditText, settingSentenceNames } from "./audit-text.ts";

describe("the audit log in sentences (SA-3)", () => {
  it("says what was done and to whom, leaving out who acted", () => {
    expect(
      auditText(
        "role.granted",
        {},
        { affected: "Rowan Reviewer", role: "Approver", project: "Purchasing" },
      ),
    ).toBe("Granted Approver in Purchasing to Rowan Reviewer.");
    expect(auditText("role.revoked", {}, { affected: "Rowan Reviewer", role: "Admin" })).toBe(
      "Revoked Admin across the organization from Rowan Reviewer.",
    );
    expect(
      auditText(
        "role.changed",
        {},
        {
          affected: "Riley Requester",
          fromRole: "Requester",
          role: "Approver",
          project: "Purchasing",
        },
      ),
    ).toBe("Changed Riley Requester's role in Purchasing from Requester to Approver.");
    expect(auditText("role.updated", { role_name: "Viewer", removed: ["project.export"] })).toBe(
      "Stopped Viewer from exporting lists as CSV.",
    );
    expect(auditText("role.updated", { role_name: "Viewer", added: ["project.export"] })).toBe(
      "Let Viewer export lists as CSV.",
    );
    expect(
      auditText("profile.renamed", {
        from: "Ana Lima",
        to: "Ana Lima-Souza",
        source: "identity_provider",
      }),
    ).toBe("Took their name from their sign-in: Ana Lima to Ana Lima-Souza.");
    expect(auditText("member.invited", { returning: true }, { affected: "Pat Lee" })).toBe(
      "Invited back Pat Lee.",
    );
    expect(auditText("audit_log.exported", { count: 1204 })).toBe(
      "Exported 1,204 audit events as CSV.",
    );
    expect(auditText("members.exported", { count: 1 })).toBe("Exported 1 member as CSV.");
    expect(auditText("export.ready", { kind: "case_list", counts: { cases: 12_355 } })).toBe(
      "An export of 12,355 cases was built.",
    );
    expect(auditText("export.ready", { kind: "record_list", counts: { records: 1 } })).toBe(
      "An export of 1 record was built.",
    );
    expect(auditText("export.ready", { kind: "organization", counts: { packages: 1 } })).toBe(
      "An export was built.",
    );
    expect(auditText("cases.exported", { count: 34 }, { project: "Purchasing" })).toBe(
      "Exported 34 cases of Purchasing as CSV.",
    );
    expect(
      auditText("records.exported", { count: 1, object_name: "Party", object_plural: "Parties" }),
    ).toBe("Exported 1 party as CSV.");
    expect(
      auditText("records.exported", { count: 6, object_name: "Party", object_plural: "Parties" }),
    ).toBe("Exported 6 parties as CSV.");
    expect(
      auditText(
        "definition.updated",
        { definition: "process", name: "Purchase request", archived: true },
        {},
      ),
    ).toBe("Archived the process Purchase request.");
    expect(
      auditText("definition.updated", { definition: "form", name: "Intake", from: "Request" }, {}),
    ).toBe("Renamed the form Request to Intake.");
    expect(auditText("profile.renamed", { from: "Riley", to: "Riley Quinn" })).toBe(
      "Changed their name from Riley to Riley Quinn.",
    );
    expect(auditText("sessions.ended", { ended: 2 })).toBe("Signed out of 2 other sessions.");
    expect(auditText("member.joined", { email_domain: "agency.org" })).toBe(
      "Joined by their address at agency.org.",
    );
    expect(auditText("project.updated", { archived: true }, { subject: "Finance office" })).toBe(
      "Archived Finance office.",
    );
    expect(auditText("settings.changed", { setting: "some_new_setting" })).toBe(
      "Changed the setting some new setting.",
    );
    // What changed, in words (the owner's walkthrough, 22 October).
    expect(
      auditText("settings.changed", {
        setting: "calendar",
        from: {
          time_zone: "UTC",
          working_days: [0, 1, 2, 3, 4, 5, 6],
          holidays: "none",
          closed_days: [],
        },
        to: {
          time_zone: "America/New_York",
          working_days: [1, 2, 3, 4, 5],
          holidays: "us_federal",
          closed_days: ["2026-12-24"],
        },
      }),
    ).toBe(
      "Changed the working calendar from UTC, every day, with no holidays to America/New_York, Monday to Friday, skipping US federal holidays and 1 closed day.",
    );
    // Each setting the service records says what it changed (review S6).
    const said = (setting: string, from: unknown, to: unknown) =>
      auditText("settings.changed", { setting, from, to });
    expect(said("checks_ceiling", null, "advise")).toBe(
      "Changed the check ceiling from not set to advise.",
    );
    expect(said("checks_ceiling_profile", "advise", "decide")).toBe(
      "The deployment changed its check ceiling from advise to decide.",
    );
    expect(said("join_domains", null, { domains: ["agency.org"], role: "Viewer" })).toBe(
      "Let anyone with a verified address at agency.org join as Viewer.",
    );
    expect(said("join_domains", { domains: ["agency.org"] }, { domains: [] })).toBe(
      "Turned off joining by email domain.",
    );
    expect(
      said("reminders", null, { first_after_days: 1, every_days: 2, warn_before_days: 1, max: 5 }),
    ).toBe(
      "Changed the reminders from the default to first after 1 working day, then every 2 working days, a warning 1 working day before the deadline, at most 5.",
    );
    expect(said("reminders", { first_after_days: 1, every_days: 1, max: 0 }, null)).toBe(
      "Changed the reminders from none to the default.",
    );
    expect(
      said("default_home_view", { kind: "inbox", id: null }, { kind: "view", name: "Open grants" }),
    ).toBe("Changed the default home view from the Inbox to the view Open grants.");
    expect(
      said("default_home_view", { kind: "project", name: "Purchasing" }, { kind: "work" }),
    ).toBe("Changed the default home view from the project Purchasing to My work.");
    expect(said("audit_watch", null, { process_name: "Single audit", starts_cases: true })).toBe(
      "Set the audit watch to start Single audit for each new filing.",
    );
    expect(said("audit_watch", null, { process_name: "Single audit", starts_cases: false })).toBe(
      "Set the audit watch to note new filings for Single audit.",
    );
    expect(said("audit_watch", { process_name: "Single audit" }, null)).toBe(
      "Turned off the audit watch.",
    );
    expect(said("assistant_enabled", null, true)).toBe("Turned the assistant on.");
    // Who an outside participant's email is from (wave 7, outside O1).
    expect(said("short_name", null, "Harbor")).toBe("Set the organization's short name to Harbor.");
    expect(said("short_name", "Harbor", null)).toBe("Cleared the organization's short name.");
    expect(said("assistant_enabled", true, false)).toBe("Turned the assistant off.");
    expect(said("case_mailbox", null, "cases@agency.org")).toBe(
      "Set the case mailbox to cases@agency.org.",
    );
    expect(said("case_mailbox", "cases@agency.org", null)).toBe("Turned off the case mailbox.");
    expect(said("teams_tenant_id", null, "tenant")).toBe("Connected the Microsoft tenant.");
    expect(said("teams_tenant_id", "tenant", null)).toBe("Disconnected the Microsoft tenant.");
    expect(said("meeting_capture", "off", "notes")).toBe(
      "Changed meeting capture from off to notes.",
    );
    expect(said("meeting_ai", "off", "on")).toBe("Changed meeting notes by AI from off to on.");
    expect(said("meeting_capture_rules", [], [{}, {}])).toBe(
      "Changed the meeting capture rules to 2 rules.",
    );
    expect(said("meeting_notice_text", null, "This meeting is recorded.")).toBe(
      "Changed the notice read when a meeting is captured.",
    );
    expect(said("meeting_notice_text", "This meeting is recorded.", null)).toBe(
      "Returned the notice read when a meeting is captured to the default.",
    );
    expect(said("meeting_acknowledgement", "announcement", "all_explicit")).toBe(
      "Changed how attendees acknowledge capture from announcement to all_explicit.",
    );
    expect(said("calendar_reading", null, true)).toBe("Let people connect their own calendars.");
    expect(said("calendar_reading", true, false)).toBe(
      "Stopped people connecting their own calendars.",
    );
    expect(said("calendar_reading", true, null)).toBe(
      "Returned calendar reading to the deployment's default.",
    );
    // A setting with no sentence of its own reads a yes or no as on or off.
    expect(said("some_switch", null, true)).toBe("Changed some switch from not set to on.");
  });

  it("has a sentence for every setting the service records in a settings entry", () => {
    const service = join(import.meta.dirname, "../../service/src");
    const sources = readdirSync(service, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => readFileSync(join(service, f), "utf8"))
      .filter((text) => text.includes('"settings.changed"'));
    const recorded = new Set<string>();
    for (const text of sources) {
      for (const m of text.matchAll(/setting: "([a-z_]+)"/g)) recorded.add(m[1] as string);
      // The meeting settings are recorded by their column, from one map.
      const map = /const meetingColumns = \{([^}]*)\}/.exec(text)?.[1] ?? "";
      for (const m of map.matchAll(/: "([a-z_]+)"/g)) recorded.add(m[1] as string);
    }
    expect(recorded.size).toBeGreaterThan(10);
    expect([...recorded].filter((s) => !settingSentenceNames.includes(s))).toEqual([]);
  });

  it("names someone it cannot resolve as someone, and an unknown kind by its words", () => {
    expect(auditText("member.removed", {})).toBe("Removed someone.");
    expect(auditText("meeting.capture_paused", {})).toBe("Meeting capture paused.");
  });

  it("writes plain sentences", () => {
    for (const kind of ["sign_in.succeeded", "organization.exported", "export.downloaded"]) {
      expect(auditText(kind, {})).toMatch(/^[A-Z][^—!]*\.$/);
    }
  });
});
