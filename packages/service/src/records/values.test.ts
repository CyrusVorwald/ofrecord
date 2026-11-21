import { DECIMAL_PLACES_PROBLEM } from "@ofrecord/schemas/value-checks";
import { describe, expect, it } from "vitest";
import {
  type AttributeDef,
  checkElement,
  definitionIssues,
  factFormats,
  recordIssues,
  shownPlaces,
  strayConfig,
  toLiteral,
  valueText,
  withDefaults,
} from "./values.ts";

describe("a value as a person reads it", () => {
  const context = {
    options: [
      { id: "net30", label: "Net 30" },
      { id: "net60", label: "Net 60" },
    ],
    actorName: (id: string) => (id === "a1" ? "Ada Approver" : "Someone"),
  };

  it("reads each type the same wherever it is shown", () => {
    expect(valueText("currency", { amount: "250.00", currency: "USD" }, context)).toBe(
      "250.00 USD",
    );
    expect(valueText("checkbox", false, context)).toBe("No");
    expect(valueText("select", { option_id: "net30" }, context)).toBe("Net 30");
    // A form answer holds the option's id bare.
    expect(valueText("select", "net60", context)).toBe("Net 60");
    expect(valueText("multi_select", ["net30", "net60"], context)).toBe("Net 30, Net 60");
    expect(valueText("actor_reference", { actor_id: "a1" }, context)).toBe("Ada Approver");
    expect(valueText("record_reference", { record_id: "r1" }, context)).toBe("Another record");
    // In the order an address is written, whatever order its parts are stored in.
    expect(
      valueText(
        "location",
        { city: "Springfield", zip: "x", line1: "1 Main St", region: "" },
        context,
      ),
    ).toBe("1 Main St, Springfield");
    expect(
      valueText("record_reference", { record_id: "r1" }, { ...context, recordName: () => "Acme" }),
    ).toBe("Acme");
    expect(valueText("phone", { e164: "+15550100" }, context)).toBe("+15550100");
    expect(valueText("number", 3, context)).toBe("3");
    expect(valueText("text", null, context)).toBe("");
  });

  it("shows an amount with its currency's decimals", () => {
    const shown = (amount: string, currency: string) =>
      valueText("currency", { amount, currency }, context);
    expect(shown("1250.5", "USD")).toBe("1,250.50 USD");
    expect(shown("1250", "USD")).toBe("1,250.00 USD");
    expect(shown("1250", "JPY")).toBe("1,250 JPY");
    expect(shown("1.2", "BHD")).toBe("1.200 BHD");
    // Stored before decimal places were checked, so shown as stored.
    expect(shown("10.555", "USD")).toBe("10.555 USD");
  });

  it("groups the thousands of amounts and numbers and nothing else", () => {
    expect(valueText("currency", { amount: "30000.00", currency: "USD" }, context)).toBe(
      "30,000.00 USD",
    );
    expect(valueText("currency", { amount: "-1234567.505", currency: "EUR" }, context)).toBe(
      "-1,234,567.505 EUR",
    );
    expect(valueText("currency", { amount: "9999999999999.99", currency: "USD" }, context)).toBe(
      "9,999,999,999,999.99 USD",
    );
    expect(valueText("number", 12500, context)).toBe("12,500");
    expect(valueText("number", -0.125, context)).toBe("-0.125");
    expect(valueText("rating", 4, context)).toBe("4");
    expect(valueText("text", "10000", context)).toBe("10000");
    expect(valueText("date", "2026-05-03", context)).toBe("3 May 2026");
    expect(valueText("timestamp", "2026-05-03T14:05:07Z", context)).toBe("3 May 2026, 14:05 UTC");
  });
});

describe("a value at its attribute's decimal places", () => {
  const context = { options: [], actorName: () => "Someone" };

  it("rounds a number and an amount half away from zero, and pads them", () => {
    expect(valueText("number", 1250.555, { ...context, decimal_places: 2 })).toBe("1,250.56");
    expect(valueText("number", [1250.5, 3], { ...context, decimal_places: 0 })).toBe("1,251, 3");
    const amount = { amount: "1250.50", currency: "USD" };
    expect(valueText("currency", amount, { ...context, decimal_places: 0 })).toBe("1,251 USD");
    expect(valueText("currency", amount, { ...context, decimal_places: 4 })).toBe("1,250.5000 USD");
    expect(valueText("rating", 4, { ...context, decimal_places: 2 })).toBe("4");
  });

  it("takes the setting except where the read keeps money or every value exact", () => {
    const number = { type: "number", config: { decimal_places: 2 } };
    const money = { type: "currency", config: { currency: "USD", decimal_places: 0 } };
    expect(shownPlaces(number)).toBe(2);
    expect(shownPlaces(money)).toBe(0);
    expect(shownPlaces(number, "money")).toBe(2);
    expect(shownPlaces(money, "money")).toBeUndefined();
    expect(shownPlaces(number, "all")).toBeUndefined();
    expect(shownPlaces(money, "all")).toBeUndefined();
    expect(shownPlaces({ type: "number", config: { decimal_places: "2" } })).toBeUndefined();
    expect(shownPlaces({ type: "number", config: {} })).toBeUndefined();
  });

  it("gives the engine each fact's format for a decision's sentence: money exact, a number at its places", () => {
    expect(
      factFormats([
        { slug: "amount", type: "currency", config: { currency: "USD", decimal_places: 0 } },
        { slug: "weight", type: "number", config: { decimal_places: 2 } },
        { slug: "count", type: "number", config: {} },
        { slug: "vendor", type: "text", config: {} },
      ]),
    ).toEqual({ amount: { currency: "USD" }, weight: { decimal_places: 2 } });
  });

  it("shows an amount at its currency's decimals when no places are set, a longer stored one as stored", () => {
    const shown = (amount: string) => valueText("currency", { amount, currency: "USD" }, context);
    expect(shown("1250.5")).toBe("1,250.50 USD");
    expect(shown("10.555")).toBe("10.555 USD");
  });
});

describe("an amount as it is saved", () => {
  const amount = { name: "Amount", type: "currency", config: {} };
  const save =
    (value: unknown, currency = "USD") =>
    () =>
      checkElement(amount, { amount: value, currency });
  const stored = (value: string, currency = "USD") =>
    (save(value, currency)() as { amount: string }).amount;
  const malformed = "Amount must be a number, such as 30,000.00.";
  const commas = "Amount may have a comma only before each group of three digits.";

  it("stores it as typed, less grouping commas and leading zeros", () => {
    for (const [typed, want, currency] of [
      ["0", "0"],
      ["030", "30"],
      ["0,100", "100"],
      ["1250.5", "1250.5"],
      ["30000", "30000"],
      ["30,000.00", "30000.00"],
      [" 1,234,567.5 ", "1234567.5"],
      ["999999999999999", "999999999999999"],
      ["1500.50", "1500.50", "HUF"],
      ["1500", "1500", "JPY"],
      ["1.234", "1.234", "BHD"],
      ["0.0001", "0.0001", "CLF"],
      ["-0", "0"],
      ["-0.00", "0.00"],
    ]) {
      expect(stored(typed as string, currency)).toBe(want);
    }
  });

  it("answers one sentence for what is not an amount", () => {
    for (const typed of [
      "abc",
      "$30,000",
      "+5",
      "1 000",
      "1e5",
      "３０",
      "1.",
      ".5",
      "",
      "1,000.00.00",
    ]) {
      expect(save(typed), typed).toThrow(malformed);
    }
    expect(save(30000)).toThrow(malformed);
    expect(stored("30,000.00")).toBe("30000.00");
  });

  it("says where a comma may go when only the commas are wrong", () => {
    for (const typed of ["1,00,000", "30,00", "1.000,00", "1,0000", ",100", "-30,00"]) {
      expect(save(typed), typed).toThrow(commas);
    }
  });

  it("refuses a negative amount and more digits than a double holds", () => {
    expect(save("-5")).toThrow("Amount cannot be negative.");
    expect(save("-0.01")).toThrow("Amount cannot be negative.");
    expect(save("1234567890123456")).toThrow("Amount may have at most 15 digits.");
    expect(save(`1${"0".repeat(999_999)}`)).toThrow("Amount may have at most 15 digits.");
  });

  it("refuses more decimal places than the currency has", () => {
    expect(save("1250.5", "JPY")).toThrow("Amount may have no decimal places in JPY.");
    expect(save("1250.00", "JPY")).toThrow("Amount may have no decimal places in JPY.");
    expect(save("1.2345", "BHD")).toThrow("Amount may have at most 3 decimal places in BHD.");
    expect(save("10.555")).toThrow("Amount may have at most 2 decimal places in USD.");
  });

  it("asks for a currency code without naming another currency", () => {
    const usd = { ...amount, config: { currency: "USD" } };
    expect(() => checkElement(usd, { amount: "1", currency: "EUR" })).toThrow(
      "Amount must be an amount in USD.",
    );
    for (const value of [{ amount: "1", currency: "dollars" }, { amount: "1" }, 30000]) {
      expect(() => checkElement(amount, value)).toThrow(
        "Amount needs a three-letter currency code.",
      );
    }
  });
});

const attribute = (slug: string, type: string, multi = false): AttributeDef => ({
  id: slug,
  object_id: "o",
  process_id: null,
  slug,
  name: slug[0]?.toUpperCase() + slug.slice(1),
  type,
  is_required: true,
  is_unique: false,
  is_multi_value: multi,
  is_builtin: false,
  default_value: null,
  config: { options: [{ id: "a", label: "A" }] },
  archived_at: null,
});

describe("a value as the engine reads it", () => {
  it.each([
    ["an amount", attribute("amount", "currency"), { amount: "250.50", currency: "USD" }, 250.5],
    ["a choice", attribute("tier", "select"), { option_id: "a" }, "a"],
    ["choices", attribute("areas", "multi_select", true), [{ option_id: "a" }, null], ["a"]],
    ["nothing", attribute("vendor", "text"), null, null],
    ["no choices", attribute("areas", "multi_select", true), null, []],
    ["an address", attribute("site", "location"), { city: "Springfield" }, null],
    ["a type it does not know", attribute("odd", "unknown"), "x", null],
  ])("reduces %s to its literal", (_, a, value, literal) => {
    expect(toLiteral(a, value)).toEqual(literal);
  });
});

describe("a required value", () => {
  const attributes = [attribute("vendor", "text"), attribute("areas", "multi_select", true)];
  const messages = (values: Record<string, unknown>) =>
    recordIssues(attributes, values).map((i) => `${i.path.join(".")}: ${i.message}`);
  const required = ["values.vendor: Vendor is required.", "values.areas: Areas is required."];

  it("is missing when absent, null, blank text, or an empty list, and named once", () => {
    expect(messages({})).toEqual(required);
    expect(messages({ vendor: null, areas: null })).toEqual(required);
    for (const blank of ["", "  "])
      expect(messages({ vendor: blank, areas: [] })).toEqual(required);
    expect(messages({ vendor: "Northwind", areas: [{ option_id: "a" }] })).toEqual([]);
  });
});

describe("an attribute's definition", () => {
  const issues = (
    type: string,
    config: Record<string, unknown>,
    default_value: unknown = null,
    more: { is_unique?: boolean; process_id?: string; is_multi_value?: boolean } = {},
  ) =>
    definitionIssues({
      name: "Tier",
      type,
      is_multi_value: false,
      is_unique: false,
      process_id: null,
      config,
      default_value,
      ...more,
    }).map((i) => `${i.path.join(".")}: ${i.message}`);

  it("checks each type's configuration at its key", () => {
    expect(issues("select", {})).toEqual(["config.options: Add an option."]);
    expect(issues("multi_select", { options: [{ id: "a", label: "A" }, { id: "b" }] })).toEqual([
      "config.options.1.label: Each option needs a label.",
    ]);
    expect(issues("select", { options: [{ id: "a", label: " " }] })).toEqual([
      "config.options.0.label: Each option needs a label.",
    ]);
    expect(issues("select", { options: [{ label: "A" }] })).toEqual([
      "config.options.0.id: Each option needs an id.",
    ]);
    expect(
      issues("select", {
        options: [
          { id: "a", label: "A" },
          { id: "a", label: "B" },
        ],
      }),
    ).toEqual(["config.options: Two options have the id a."]);
    expect(issues("select", { options: [{ id: "a", label: "A" }] })).toEqual([]);
    expect(issues("currency", { currency: "usd" })).toEqual([
      "config.currency: A currency is three capital letters, such as USD.",
    ]);
    expect(issues("currency", {})).toEqual([
      "config.currency: A currency is three capital letters, such as USD.",
    ]);
    expect(issues("currency", { currency: "USD" })).toEqual([]);
    for (const max of [0, 11, 2.5, "5"])
      expect(issues("rating", { max })).toEqual([
        "config.max: The maximum is a whole number from 1 to 10.",
      ]);
    expect(issues("rating", { max: 10 })).toEqual([]);
    for (const type of ["number", "currency"]) {
      const config = type === "currency" ? { currency: "USD" } : {};
      expect(issues(type, { ...config, decimal_places: 7 })).toEqual([
        `config.decimal_places: ${DECIMAL_PLACES_PROBLEM}`,
      ]);
      expect(issues(type, { ...config, decimal_places: 4 })).toEqual([]);
    }
  });

  const stray = (type: string, config: Record<string, unknown>) =>
    [strayConfig({ type, config })].flatMap((i) =>
      i ? [`${i.path.join(".")}: ${i.message}`] : [],
    );

  it("refuses a setting the attribute's type does not take, at its key (schemas D-2)", () => {
    expect(stray("text", { options: [{ id: "a", label: "A" }] })).toEqual([
      "config.options: A text attribute takes no options.",
    ]);
    expect(stray("select", { options: [{ id: "a", label: "A" }], max: 5 })).toEqual([
      "config.max: A select attribute takes no maximum.",
    ]);
    expect(stray("number", { currency: "USD" })).toEqual([
      "config.currency: A number attribute takes no currency.",
    ]);
    expect(stray("actor_reference", { object_id: "01a14000-0000-7000-8000-000000000000" })).toEqual(
      ["config.object_id: An actor reference attribute takes no object."],
    );
    expect(stray("text", { decimal_places: 2 })).toEqual([
      "config.decimal_places: A text attribute takes no decimal places.",
    ]);
    expect(stray("number", { decimal_places: 2 })).toEqual([]);
    expect(stray("currency", { currency: "USD", decimal_places: 2 })).toEqual([]);
  });

  it("checks a default as a value of the attribute", () => {
    const options = { options: [{ id: "gold", label: "Gold" }] };
    expect(issues("select", options, { option_id: "gold" })).toEqual([]);
    expect(issues("select", options, { option_id: "lead" })).toEqual([
      "default_value: Tier must be one of its options.",
    ]);
    expect(issues("rating", { max: 3 }, 4)).toEqual([
      "default_value: Tier must be a whole number up to 3.",
    ]);
  });

  it("takes a default only on an object's attribute, not unique, of a type naming no row", () => {
    expect(issues("text", {}, "X", { is_unique: true })).toEqual([
      "default_value: A unique attribute takes no default.",
    ]);
    expect(issues("text", {}, "low", { process_id: "p" })).toEqual([
      "default_value: A process's own attribute takes no default.",
    ]);
    for (const type of ["record_reference", "actor_reference", "location"])
      expect(issues(type, {}, { record_id: "r" })).toEqual([
        "default_value: A record, person, or address attribute takes no default.",
      ]);
  });

  it("holds several values only for Choices", () => {
    const options = { options: [{ id: "a", label: "A" }] };
    for (const type of ["select", "checkbox"])
      expect(
        issues(type, type === "select" ? options : {}, null, { is_multi_value: true }),
      ).toEqual(["is_multi_value: Choice and Yes or no hold one value; Choices hold several."]);
    expect(issues("multi_select", options, null, { is_multi_value: true })).toEqual([]);
  });

  it("fills a new record's unset values from the defaults of attributes not archived", () => {
    const def = (slug: string, default_value: unknown, archived_at: string | null = null) =>
      ({ slug, default_value, archived_at }) as AttributeDef;
    const attributes = [def("tier", "gold"), def("old", "x", "2026-01-01"), def("note", null)];
    expect(withDefaults(attributes, {})).toEqual({ tier: "gold" });
    expect(withDefaults(attributes, { tier: null })).toEqual({ tier: "gold" });
    expect(withDefaults(attributes, { tier: "silver" })).toEqual({ tier: "silver" });
  });
});

describe("a date", () => {
  const due = { name: "Due", type: "date", config: {} };
  it("is a day the calendar has", () => {
    expect(checkElement(due, "2028-02-29")).toBe("2028-02-29");
    expect(() => checkElement(due, "2026-02-30")).toThrow("Due must be a date.");
  });
});

describe("a time", () => {
  const at = { name: "Arrived", type: "timestamp", config: {} };
  it("is an instant the calendar and the clock have", () => {
    expect(checkElement(at, "2026-06-01T09:00:00Z")).toBe("2026-06-01T09:00:00Z");
    expect(() => checkElement(at, "2026-13-45T99:99Z")).toThrow("Arrived must be a time.");
  });
});

describe("a phone number and an address", () => {
  it("keep only the parts the data model names", () => {
    const phone = { name: "Phone", type: "phone", config: {} };
    expect(checkElement(phone, { e164: "+15550100", raw: "555 0100", label: "x" })).toEqual({
      e164: "+15550100",
      raw: "555 0100",
    });
    expect(checkElement(phone, "+15550100")).toBe("+15550100");
    const site = { name: "Site", type: "location", config: {} };
    expect(checkElement(site, { line1: "1 Main St", zip: "x", lat: 1.5, note: "y" })).toEqual({
      line1: "1 Main St",
      lat: 1.5,
    });
  });
});

describe("a text value", () => {
  const vendor = { name: "Vendor", type: "text", config: {} };
  it("is at most 10,000 characters", () => {
    expect(checkElement(vendor, "v".repeat(10_000))).toHaveLength(10_000);
    expect(() => checkElement(vendor, "v".repeat(10_001))).toThrow(
      "Vendor is at most 10,000 characters.",
    );
  });
});
