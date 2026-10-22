import type { Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  ALWAYS,
  addWorkingDays,
  endOfDay,
  inaugurationDay,
  localDay,
  localTime,
  nextWorkingDay,
  sameCalendar,
  subtractWorkingDays,
  usFederalHolidays,
  type WorkingCalendar,
} from "./calendar.ts";
import { parseDay } from "./dates.ts";
import { definitionChanges } from "./definition-changes.ts";
import { definitionSentences } from "./definition-sentences.ts";
import { decisionSentence } from "./evaluate/explain.ts";
import { evaluate } from "./evaluate/index.ts";
import {
  names,
  purchaseRequest,
  references,
  withRequirement,
} from "./fixtures/purchase-request.ts";
import { caseWith } from "./fixtures/state.ts";
import { automaticStart, startSentence } from "./history-sentence.ts";
import { refusals } from "./refusals.ts";
import type { References } from "./state.ts";
import { formatDate, formatDateTime, onDay } from "./text.ts";
import { verify } from "./verify.ts";

// The Organization's working calendar and the deadlines it counts (docs/process-definition.md,
// Deadlines): business days, the next business day after a fact, and local midnight.

const newYork: WorkingCalendar = {
  timeZone: "America/New_York",
  workingDays: [1, 2, 3, 4, 5],
  holidays: "us_federal",
};
const day = (s: string) => parseDay(s) as Date;
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe("the US federal holidays", () => {
  it("are the eleven of 5 U.S.C. 6103, each on the day it is observed", () => {
    expect(usFederalHolidays(2026)).toEqual([
      "2026-01-01",
      "2026-01-19",
      "2026-02-16",
      "2026-05-25",
      "2026-06-19",
      // Independence Day falls on a Saturday and is observed the Friday before.
      "2026-07-03",
      "2026-09-07",
      "2026-10-12",
      "2026-11-11",
      "2026-11-26",
      "2026-12-25",
    ]);
  });

  it("observe a Sunday's holiday on the Monday, and a Saturday New Year's Day in the year before", () => {
    // 19 June 2022 was a Sunday; 1 January 2022 a Saturday, observed on 31 December 2021.
    expect(usFederalHolidays(2022)).toContain("2022-06-20");
    expect(usFederalHolidays(2022)).not.toContain("2022-01-01");
    expect(usFederalHolidays(2021)).toContain("2021-12-31");
    // Christmas 2027 and New Year's Day 2028 both fall on a Saturday.
    expect(usFederalHolidays(2027).slice(-2)).toEqual(["2027-12-24", "2027-12-31"]);
  });

  it("keep Juneteenth from 2021, the year it became a legal public holiday", () => {
    expect(usFederalHolidays(2020)).not.toContain("2020-06-19");
    expect(usFederalHolidays(2020)).toHaveLength(10);
    // Signed on 17 June 2021; the 19th was a Saturday, observed on Friday the 18th.
    expect(usFederalHolidays(2021)).toContain("2021-06-18");
  });

  it("add Inauguration Day for the DC area alone, by OPM's rule", () => {
    // 20 January 2025 was also Martin Luther King, Jr.'s birthday: no extra day.
    expect(inaugurationDay(2025)).toBe("2025-01-20");
    // 20 January 2029 is a Saturday: no day in lieu.
    expect(inaugurationDay(2029)).toBeUndefined();
    // 20 January 2041 is a Sunday: the Monday after.
    expect(inaugurationDay(2041)).toBe("2041-01-21");
    expect(inaugurationDay(2026)).toBeUndefined();
    const dc: WorkingCalendar = { ...newYork, holidays: "us_federal_dc" };
    // Thursday 20 January 2033 is a working day nationwide, a holiday in the DC area.
    expect(iso(nextWorkingDay(day("2033-01-20"), newYork))).toBe("2033-01-20");
    expect(iso(nextWorkingDay(day("2033-01-20"), dc))).toBe("2033-01-21");
  });

  it("start Inauguration Day in 1965, then every fourth year", () => {
    // 20 January 1965 was a Wednesday; 1961 came before the statute's first.
    expect(inaugurationDay(1965)).toBe("1965-01-20");
    expect(inaugurationDay(1961)).toBeUndefined();
    expect(inaugurationDay(1969)).toBe("1969-01-20");
  });

  it("skip an organization's own closed days", () => {
    const closing: WorkingCalendar = { ...newYork, closedDays: ["2026-12-24"] };
    // Wednesday 23 December 2026, plus one working day, passes Christmas Eve and Christmas.
    expect(iso(addWorkingDays(day("2026-12-23"), 1, closing))).toBe("2026-12-28");
    expect(iso(addWorkingDays(day("2026-12-23"), 1, newYork))).toBe("2026-12-24");
  });
});

// A change of working calendar is noticed by each of its parts, never by order or repetition, so
// the open deadlines are recounted when it changes and only then (organization settings).
describe("whether a working calendar changed", () => {
  const dc = { ...newYork, holidays: "us_federal_dc" as const };
  it.each([
    ["the zone", { ...newYork, timeZone: "America/Chicago" }],
    ["the holidays", dc],
    ["the working days", { ...newYork, workingDays: [1, 2, 3, 4] }],
    ["a closed day", { ...newYork, closedDays: ["2026-12-24"] }],
  ])("notices %s", (_, changed) => {
    expect(sameCalendar(newYork, changed)).toBe(false);
    expect(sameCalendar(changed, newYork)).toBe(false);
  });

  it("reads days in any order, once each, and no closed days as an empty list", () => {
    expect(sameCalendar(newYork, { ...newYork, workingDays: [5, 4, 3, 2, 1, 1] })).toBe(true);
    expect(sameCalendar(newYork, { ...newYork, closedDays: [] })).toBe(true);
    const twoDays = { ...newYork, closedDays: ["2026-12-31", "2026-12-24"] };
    expect(sameCalendar(twoDays, { ...newYork, closedDays: ["2026-12-24", "2026-12-31"] })).toBe(
      true,
    );
    expect(sameCalendar(newYork, newYork)).toBe(true);
  });

  it("holds no calendar the same only as no calendar", () => {
    expect(sameCalendar(null, null)).toBe(true);
    expect(sameCalendar(null, newYork)).toBe(false);
    expect(sameCalendar(newYork, null)).toBe(false);
  });
});

describe("working days", () => {
  it("skip weekends and holidays, forward and back", () => {
    // Thursday 2 July 2026: Friday the 3rd is Independence Day observed.
    expect(iso(addWorkingDays(day("2026-07-02"), 1, newYork))).toBe("2026-07-06");
    expect(iso(nextWorkingDay(day("2026-07-03"), newYork))).toBe("2026-07-06");
    expect(iso(nextWorkingDay(day("2026-07-06"), newYork))).toBe("2026-07-06");
    expect(iso(subtractWorkingDays(day("2026-07-06"), 1, newYork))).toBe("2026-07-02");
    // With no calendar every day is one.
    expect(iso(addWorkingDays(day("2026-07-02"), 3, ALWAYS))).toBe("2026-07-05");
  });

  it("count every day when a calendar works no day of the week, and stop after a year and a week when it names none that exists", () => {
    const noDays = { ...newYork, workingDays: [] };
    // Friday 3 July is a holiday, which a calendar of no weekdays still skips.
    expect(iso(addWorkingDays(day("2026-07-01"), 3, noDays))).toBe("2026-07-05");
    const noReal = { ...ALWAYS, workingDays: [7] };
    expect(iso(nextWorkingDay(day("2026-01-01"), noReal))).toBe("2027-01-16");
    expect(iso(subtractWorkingDays(day("2027-01-16"), 1, noReal))).toBe("2025-12-31");
  });

  it("are counted in the calendar's zone, a clock change included", () => {
    // 02:30 UTC on 9 October is still the 8th in New York.
    expect(iso(localDay(new Date("2026-10-09T02:30:00Z"), "America/New_York"))).toBe("2026-10-08");
    expect(localTime(day("2026-03-09"), 9, "America/New_York").toISOString()).toBe(
      "2026-03-09T13:00:00.000Z",
    );
    expect(localTime(day("2026-11-02"), 9, "America/New_York").toISOString()).toBe(
      "2026-11-02T14:00:00.000Z",
    );
    expect(endOfDay(day("2026-10-14"), newYork).toISOString()).toBe("2026-10-15T04:00:00.000Z");
    expect(endOfDay(day("2026-10-14"), ALWAYS).toISOString()).toBe("2026-10-15T00:00:00.000Z");
    // Where the spring change skips midnight itself, the day ends when the new offset begins: 01:00.
    const santiago = { ...newYork, timeZone: "America/Santiago" };
    expect(endOfDay(day("2026-09-05"), santiago).toISOString()).toBe("2026-09-06T04:00:00.000Z");
    expect(localTime(day("2026-09-06"), 0, "America/Santiago").toISOString()).toBe(
      "2026-09-06T04:00:00.000Z",
    );
    const havana = { ...newYork, timeZone: "America/Havana" };
    expect(endOfDay(day("2026-03-07"), havana).toISOString()).toBe("2026-03-08T05:00:00.000Z");
    // The day after, midnight is there again, at the new offset.
    expect(endOfDay(day("2026-09-06"), santiago).toISOString()).toBe("2026-09-07T03:00:00.000Z");
    // Just after the spring change, the offset read at the wall time taken as UTC is still the old
    // one, so the instant is read again under the new one: 03:00 EDT, not 04:00.
    expect(localTime(day("2026-03-08"), 3, "America/New_York").toISOString()).toBe(
      "2026-03-08T07:00:00.000Z",
    );
    // East of UTC the same: Berlin's change is at 01:00 UTC on 29 March, so 03:00 is CEST.
    expect(localTime(day("2026-03-29"), 3, "Europe/Berlin").toISOString()).toBe(
      "2026-03-29T01:00:00.000Z",
    );
    // A wall time the autumn change repeats is the first of the two.
    expect(localTime(day("2026-11-01"), 1, "America/New_York").toISOString()).toBe(
      "2026-11-01T05:00:00.000Z",
    );
    // A zone the runtime does not know counts in UTC.
    expect(iso(localDay(new Date("2026-10-09T02:30:00Z"), "Nowhere/Else"))).toBe("2026-10-09");
  });
});

const legalIn = (patch: Partial<Requirement>) => withRequirement("legal", patch);

describe("a deadline in business days", () => {
  it("falls due at the local midnight that ends its last working day, and says the day", () => {
    // Legal review opens on Friday 9 October 2026 at 10:00 in New York; Monday the 12th is Columbus
    // Day, so its fifth business day is Monday the 19th.
    const opened = new Date("2026-10-09T14:00:00Z");
    const state = caseWith({
      definition: legalIn({ deadlineBusinessDays: 5 }),
      facts: { amount: 30000 },
      openedAt: { legal: opened },
      calendar: newYork,
    });
    const legal = evaluate(state, new Date("2026-10-13T12:00:00Z")).requirements.find(
      (r) => r.id === "legal",
    );
    expect(legal).toMatchObject({
      dueOn: "2026-10-19",
      dueAt: "2026-10-20T04:00:00.000Z",
      dueSentence: "It is due on 19 October 2026.",
    });
    // Without a calendar it counts every day, in UTC.
    const { calendar: _, ...uncalendared } = state;
    const always = evaluate(uncalendared, opened).requirements.find((r) => r.id === "legal");
    expect(always).toMatchObject({ dueOn: "2026-10-14", dueAt: "2026-10-15T00:00:00.000Z" });
    // One opened on a Saturday counts from Monday: its first business day is Monday.
    const saturday = { ...state, openedAt: { legal: new Date("2026-10-17T15:00:00Z") } };
    const one = evaluate(
      { ...saturday, definition: legalIn({ deadlineBusinessDays: 1 }) },
      opened,
    ).requirements.find((r) => r.id === "legal");
    expect(one?.dueOn).toBe("2026-10-19");
  });

  it("reads as days in the definition and as the old number in a change", () => {
    const five = legalIn({ deadlineBusinessDays: 5 });
    const one = withRequirement("legal", { deadlineBusinessDays: 1 });
    expect(definitionSentences(five, references).requirements.legal).toContain(
      "due within 5 business days",
    );
    expect(definitionSentences(one, references).requirements.legal).toContain(
      "due within 1 business day,",
    );
    expect(definitionChanges(five, one, references)).toEqual([
      "Legal review is now due within 1 business day, not 5.",
    ]);
    expect(
      definitionChanges(
        five,
        legalIn({ deadlineBusinessDays: undefined, deadlineHours: 48 }),
        references,
      ),
    ).toEqual(["Legal review is now due within 48 hours, not within 5 business days."]);
  });
});

const fiscal = { slug: "fiscal_year_end", name: "Fiscal year end", type: "date" } as const;
const refs: References = { ...references, attributes: [...references.attributes, fiscal] };

describe("a deadline from a fact, to the next business day", () => {
  const rolled = withRequirement("legal", {
    deadlineBusinessDays: undefined,
    deadlineFrom: { fact: "fiscal_year_end", months: 9, monthEnd: true, nextBusinessDay: true },
  });
  const state = (calendar?: WorkingCalendar) =>
    caseWith({
      definition: rolled,
      facts: { amount: 30000, fiscal_year_end: "2026-01-31" },
      openedAt: { legal: new Date("2026-02-02T15:00:00Z") },
      names: { ...names, attributes: { ...names.attributes, fiscal_year_end: fiscal.name } },
      ...(calendar ? { calendar } : {}),
    });

  it("moves a due day that is not a working day to the next one (2 CFR 200.512(a)(1))", () => {
    // 31 January plus nine months, month end to month end, is Saturday 31 October 2026.
    const legal = evaluate(state(newYork), new Date("2026-10-01T12:00:00Z")).requirements.find(
      (r) => r.id === "legal",
    );
    expect(legal).toMatchObject({
      dueOn: "2026-11-02",
      dueAt: "2026-11-03T05:00:00.000Z",
      dueSentence:
        "It is due on 2 November 2026, 9 months after Fiscal year end (31 January 2026), or the next business day.",
    });
    // Every day works without a calendar, so the day stands, and falls due at midnight UTC.
    expect(
      evaluate(state(), new Date("2026-10-01T12:00:00Z")).requirements.find(
        (r) => r.id === "legal",
      ),
    ).toMatchObject({ dueOn: "2026-10-31", dueAt: "2026-11-01T00:00:00.000Z" });
    expect(definitionSentences(rolled, refs).requirements.legal).toContain(
      "due 9 months after Fiscal year end, from month end to month end, or the next business day",
    );
  });
});

describe("200.512's next business day, by the observed holiday (owner decided 2026-10-11)", () => {
  it("passes over the day federal offices close, not the day the holiday names", () => {
    // 4 July 2026 is a Saturday; offices close on Friday the 3rd, so a single audit due on the 3rd
    // is due on Monday the 6th, and one due on Saturday the 4th is due then too.
    const fact = (day: string) =>
      caseWith({
        definition: withRequirement("legal", {
          deadlineBusinessDays: undefined,
          deadlineFrom: { fact: "fiscal_year_end", days: 0, months: 9, nextBusinessDay: true },
        }),
        facts: { amount: 30000, fiscal_year_end: day },
        openedAt: { legal: new Date("2025-10-01T15:00:00Z") },
        calendar: newYork,
      });
    const dueOn = (day: string) =>
      evaluate(fact(day), new Date("2026-06-01T12:00:00Z")).requirements.find(
        (r) => r.id === "legal",
      )?.dueOn;
    expect(dueOn("2025-10-03")).toBe("2026-07-06");
    expect(dueOn("2025-10-04")).toBe("2026-07-06");
    // 2 July is a working day and stands.
    expect(dueOn("2025-10-02")).toBe("2026-07-02");
  });
});

describe("verification of deadlines", () => {
  const messages = (requirement: Partial<Requirement>, code: string) =>
    verify(withRequirement("legal", requirement), references)
      .findings.filter((f) => f.code === code)
      .map((f) => f.message);

  it("warns on a review or approval with no deadline, and refuses two", () => {
    expect(messages({ deadlineBusinessDays: undefined }, "review-without-deadline")).toEqual([
      "Legal review has no deadline, so it can wait forever.",
    ]);
    expect(
      verify(purchaseRequest, references).findings.filter(
        (f) => f.code === "review-without-deadline",
      ),
    ).toEqual([]);
    expect(messages({ deadlineHours: 24 }, "deadline-twice")).toEqual([
      "Legal review has two deadlines. Keep one.",
    ]);
    // An escalation counts a deadline in business days.
    expect(
      messages(
        { escalation: { afterHours: 24, to: { role: "Approver" } } },
        "escalation-without-deadline",
      ),
    ).toEqual([]);
  });
});

// Wave 7, CMP-3: a sentence names its days where the case counts them, so "due on" and the row's
// deadline column agree for a reader in that zone, and a case with no calendar keeps UTC.
describe("a sentence's day, in the case calendar's zone", () => {
  it("names an instant deadline's day in the calendar's zone, the day before UTC's late at night", () => {
    // Opened at 16:00 in New York on Monday 19 October; 6 hours later is 02:00 on the 20th in UTC,
    // still 22:00 on the 19th in New York.
    const opened = new Date("2026-10-19T20:00:00Z");
    const state = caseWith({
      definition: legalIn({ deadlineHours: 6, deadlineBusinessDays: undefined }),
      facts: { amount: 30000 },
      openedAt: { legal: opened },
      calendar: newYork,
    });
    const legal = evaluate(state, opened).requirements.find((r) => r.id === "legal");
    expect(legal?.dueSentence).toBe("It is due on 19 October 2026.");
    const { calendar: _, ...uncalendared } = state;
    const utc = evaluate(uncalendared, opened).requirements.find((r) => r.id === "legal");
    expect(utc?.dueSentence).toBe("It is due on 20 October 2026.");
  });

  it("names every act's day in it: a decision, an ending, a removal, a moved deadline's time", () => {
    const late = new Date("2026-10-21T02:57:00Z");
    const ny = "America/New_York";
    const actors = { a: "Sam Lee" };
    const decided = { actorId: "a", deciderId: "a", outcome: "Approve", at: late };
    expect(decisionSentence(actors, decided, undefined, ny)).toBe(
      "Sam Lee chose Approve on 20 October 2026.",
    );
    expect(decisionSentence(actors, decided)).toBe("Sam Lee chose Approve on 21 October 2026.");
    expect(refusals.ended("approved", late, ny).message).toBe(
      "This case ended on 20 October 2026 as approved.",
    );
    expect(refusals.removedRequirement("Legal review", late, ny).message).toBe(
      "Legal review was removed from this case on 20 October 2026.",
    );
    expect(formatDateTime(late, ny)).toBe("20 October 2026, 22:57 EDT");
    expect(formatDateTime(late)).toBe("21 October 2026, 02:57 UTC");
  });

  it("names an act's day there too, and a start's", () => {
    const late = new Date("2026-10-21T02:57:00Z");
    expect(onDay(late, "Done", "America/New_York")).toBe(" on 20 October 2026: Done.");
    expect(onDay(late, "Done")).toBe(" on 21 October 2026: Done.");
    expect(formatDate(late, "UTC")).toBe("21 October 2026");
    expect(startSentence({ a: "Riley Requester" }, "a", late, "America/New_York")).toBe(
      "Started by Riley Requester on 20 October 2026.",
    );
    expect(automaticStart(late, "Asia/Tokyo")).toBe("Started automatically on 21 October 2026.");
  });
});
