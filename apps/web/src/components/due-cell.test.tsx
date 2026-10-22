import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { holdCalendarZone } from "@/lib/format";
import { DueCell } from "./list-rows";

/** The day the cell shows sighted readers, beside the sentence a screen reader hears. */
const shown = (cell: React.ReactElement) =>
  /<span aria-hidden="true">([^<]+)<\/span>/.exec(renderToStaticMarkup(cell))?.[1];

// A deadline that is a day (business days, or counted from a fact) falls due at the midnight that
// ends the day in the calendar's zone, so `due_at` is the next day's date in UTC; the engine names
// the day itself, and the column names the same day.
describe("DueCell", () => {
  it("shows the day its sentence names, not the next day in UTC", () => {
    const cell = (
      <DueCell
        overdue={false}
        dueAt="2026-10-20T00:00:00.000Z"
        dueOn="2026-10-19"
        sentence="It is due on 19 October 2026."
      />
    );
    expect(shown(cell)).toBe("19 Oct");
  });

  it("shows the day in the calendar's own zone, west of UTC", () => {
    const cell = (
      <DueCell
        overdue={false}
        dueAt="2026-10-28T04:00:00.000Z"
        dueOn="2026-10-27"
        sentence="It is due on 27 October 2026."
      />
    );
    expect(shown(cell)).toBe("27 Oct");
  });

  it("shows the day of a deadline that is an instant, as its sentence does", () => {
    const cell = (
      <DueCell
        overdue={false}
        dueAt="2026-10-20T15:00:00.000Z"
        dueOn={null}
        sentence="It is due on 20 October 2026."
      />
    );
    expect(shown(cell)).toBe("20 Oct");
  });

  it("shows an instant deadline's day in the Organization calendar's zone, and says the zone", () => {
    holdCalendarZone("America/New_York");
    try {
      // 02:00 on 21 October in UTC is 22:00 on the 20th in New York, where the calendar counts.
      const cell = (
        <DueCell
          overdue={false}
          dueAt="2026-10-21T02:00:00.000Z"
          dueOn={null}
          sentence="It is due on 20 October 2026."
        />
      );
      expect(shown(cell)).toBe("20 Oct");
      expect(renderToStaticMarkup(cell)).toContain('title="Deadlines count in America/New_York"');
    } finally {
      holdCalendarZone(null);
    }
  });

  it("shows overdue once passed, with the day it was due and the sentence on hover (IW-5)", () => {
    const html = renderToStaticMarkup(
      <DueCell
        overdue
        dueAt="2026-10-20T00:00:00.000Z"
        dueOn="2026-10-19"
        sentence="It was due on 19 October 2026."
      />,
    );
    expect(html).toContain("Overdue");
    expect(html).toContain("· 19 Oct");
    expect(html).not.toContain("20 Oct");
    expect(html).toContain('title="It was due on 19 October 2026.');
  });
});
