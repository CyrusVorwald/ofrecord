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

  /** A client holding the session and the preferences, as a page that reports the zone does. */
  const seeded = () => {
    const client = new QueryClient();
    client.setQueryData(keys.session(), session());
    client.setQueryData(keys.notificationPreferences(), {});
    return client;
  };
  /** Whether the session and the preferences are to be read again. */
  const readAgain = (client: QueryClient) =>
    [keys.session(), keys.notificationPreferences()].map(
      (key) => client.getQueryState(key)?.isInvalidated ?? false,
    );

  it("reports the device's zone for a member who has not chosen one, and reads the session again (review S6)", async () => {
    const stored = {
      modes: {
        mentioned: "daily",
        replied: "daily",
        decided: "off",
        commented: "off",
        checks_ceiling_raised: "daily",
        view_matched: "off",
      },
      always_at_once: ["assigned"],
      time_zone: browserTimeZone(),
      summary_hour: 8,
      time_zone_chosen: false,
    };
    const send = vi.spyOn(window, "fetch").mockResolvedValue(json(200, stored));
    const client = seeded();
    const base = session();
    const member = base.member as NonNullable<typeof base.member>;
    const reader = (m: Partial<typeof member>) => ({ ...base, member: { ...member, ...m } });
    const elsewhere = browserTimeZone() === "Asia/Tokyo" ? "Europe/Oslo" : "Asia/Tokyo";
    await reportTimeZone(client, reader({ time_zone: browserTimeZone() ?? null }));
    await reportTimeZone(client, { ...base, member: null });
    await reportTimeZone(client, reader({ time_zone: elsewhere, time_zone_chosen: true }));
    expect(send).not.toHaveBeenCalled();
    await reportTimeZone(client, reader({ time_zone: null }));
    await reportTimeZone(client, reader({ time_zone: elsewhere }));
    expect(send).toHaveBeenCalledTimes(2);
    const [path, init] = send.mock.calls[0] ?? [];
    expect([init?.method, String(path)]).toEqual(["PATCH", "/api/v1/notification-preferences"]);
    expect(JSON.parse(String(init?.body))).toEqual({
      time_zone: browserTimeZone(),
      time_zone_chosen: false,
    });
    expect(readAgain(client)).toEqual([true, true]);
  });

  it("leaves a failed report for the next load", async () => {
    vi.spyOn(window, "fetch").mockResolvedValue(
      json(500, { error: { code: "internal", message: "x" } }),
    );
    const client = seeded();
    const reader = session();
    await reportTimeZone(client, {
      ...reader,
      member: { ...(reader.member as NonNullable<typeof reader.member>), time_zone: null },
    });
    expect(readAgain(client)).toEqual([false, false]);
  });
});
