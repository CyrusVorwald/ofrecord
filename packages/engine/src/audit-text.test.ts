import { describe, expect, it } from "vitest";
import { auditText } from "./audit-text.ts";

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
    expect(auditText("member.invited", { returning: true }, { affected: "Pat Lee" })).toBe(
      "Invited back Pat Lee.",
    );
    expect(auditText("audit_log.exported", { count: 1204 })).toBe(
      "Exported 1,204 audit events as CSV.",
    );
    expect(auditText("members.exported", { count: 1 })).toBe("Exported 1 member as CSV.");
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
    expect(auditText("project.updated", { archived: true }, { subject: "Finance office" })).toBe(
      "Archived Finance office.",
    );
    expect(auditText("settings.changed", { setting: "checks_ceiling" })).toBe(
      "Changed the setting checks ceiling.",
    );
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
