import { describe, expect, it } from "vitest";
import { defaultCalendar, holidaysForZone } from "./working-calendar.ts";

describe("the working calendar an organization is made with", () => {
  it("counts Monday to Friday in its creator's zone, with that country's holidays where held", () => {
    expect(defaultCalendar("America/Chicago")).toEqual({
      time_zone: "America/Chicago",
      working_days: [1, 2, 3, 4, 5],
      holidays: "us_federal",
      closed_days: [],
    });
    expect(holidaysForZone("America/Indiana/Knox")).toBe("us_federal");
    expect(holidaysForZone("Pacific/Honolulu")).toBe("us_federal");
    // The territories that observe the federal holidays (review N8).
    for (const zone of ["America/St_Thomas", "Pacific/Guam", "Pacific/Saipan", "Pacific/Pago_Pago"])
      expect(holidaysForZone(zone), zone).toBe("us_federal");
    expect(holidaysForZone("Europe/London")).toBe("none");
    expect(holidaysForZone("America/Toronto")).toBe("none");
    expect(holidaysForZone("UTC")).toBe("none");
  });
});
