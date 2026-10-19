import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json } from "@/testing/fixtures";
import { administrator, projectAdministrator, session } from "@/testing/stories";
import { keys } from "./keys";
import { browserTimeZone, kindsFor, reportTimeZone, summaryLine, timeZones } from "./notifications";

describe("notification settings", () => {
  it("offers Check ceiling only to whoever manages the whole organization, whom it is sent to", () => {
    expect(kindsFor(session())).toEqual([
      "mentioned",
      "replied",
      "decided",
      "commented",
      "view_matched",
    ]);
    expect(kindsFor(projectAdministrator())).toEqual([
      "mentioned",
      "replied",
      "decided",
      "commented",
      "view_matched",
    ]);
    const definitions = session(undefined, {
      organization: ["org.definitions.manage", "org.members.manage"],
      projects: {},
    });
    expect(kindsFor(definitions)).toEqual([
      "mentioned",
      "replied",
      "decided",
      "commented",
      "view_matched",
    ]);
    expect(kindsFor(administrator())).toEqual([
      "mentioned",
      "replied",
      "decided",
      "commented",
      "checks_ceiling_raised",
      "view_matched",
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("says when the summary comes, by UTC until a zone is known", () => {
    expect(summaryLine("Europe/London", 8)).toBe("Each morning at 08:00, Europe/London.");
    expect(summaryLine(null, 8)).toBe("Each morning at 08:00, UTC.");
  });

  it("offers every zone the browser knows, and a stored one it does not first", () => {
    const known = timeZones("Europe/London");
    expect(known).toContain("Asia/Tokyo");
    expect(known.filter((z) => z === "Europe/London")).toHaveLength(1);
    expect(timeZones("Etc/GMT-9")[0]).toBe("Etc/GMT-9");
  });

  it("reads the browser's own zone", () => {
    expect(browserTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it("reports the browser's zone once for a member whose zone is unknown, and reads the session again", async () => {
    const stored = {
      mentioned: "daily",
      replied: "daily",
      decided: "off",
      commented: "off",
      checks_ceiling_raised: "daily",
      view_matched: "off",
      always_at_once: ["assigned"],
      time_zone: browserTimeZone(),
      summary_hour: 8,
    };
    const send = vi.spyOn(window, "fetch").mockResolvedValue(json(200, stored));
    const client = new QueryClient();
    const again = vi.spyOn(client, "invalidateQueries");
    const reader = session();
    await reportTimeZone(client, reader);
    expect(send).not.toHaveBeenCalled();
    await reportTimeZone(client, { ...reader, member: null });
    expect(send).not.toHaveBeenCalled();
    const unknown = { ...reader, member: { ...(reader.member as object), time_zone: null } };
    await reportTimeZone(client, unknown as typeof reader);
    expect(send).toHaveBeenCalledTimes(1);
    const [path, init] = send.mock.calls[0] ?? [];
    expect([init?.method, String(path)]).toEqual(["PATCH", "/api/v1/notification-preferences"]);
    expect(JSON.parse(String(init?.body))).toEqual({ time_zone: browserTimeZone() });
    expect(again.mock.calls.map(([filter]) => filter?.queryKey)).toEqual([
      keys.session(),
      keys.notificationPreferences(),
    ]);
  });

  it("leaves a failed report for the next load", async () => {
    vi.spyOn(window, "fetch").mockResolvedValue(
      json(500, { error: { code: "internal", message: "x" } }),
    );
    const client = new QueryClient();
    const again = vi.spyOn(client, "invalidateQueries");
    const reader = session();
    await reportTimeZone(client, {
      ...reader,
      member: { ...(reader.member as NonNullable<typeof reader.member>), time_zone: null },
    });
    expect(again).not.toHaveBeenCalled();
  });
});
