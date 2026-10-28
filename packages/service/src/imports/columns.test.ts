import { describe, expect, it } from "vitest";
import { autoMap, keyOf, partsOf } from "./columns.ts";

/** A Party's attributes, as bootstrap.ts makes them. */
const party = [
  { slug: "name", name: "Name", type: "text", archived_at: null },
  { slug: "kind", name: "Kind", type: "select", archived_at: null },
  { slug: "email", name: "Email", type: "email", archived_at: null },
  { slug: "phone", name: "Phone", type: "phone", archived_at: null },
  { slug: "address", name: "Address", type: "location", archived_at: null },
  { slug: "external_id", name: "External id", type: "text", archived_at: null },
];

describe("autoMap", () => {
  it("maps the walkthrough's headers by a common name for each attribute", () => {
    expect(
      autoMap(["Organization name", "Type", "E-mail", "Phone number", "City"], party, "name"),
    ).toEqual(["name", "kind", "email", "phone", "address.city"]);
  });

  it("maps each part of an address, and a plural header to its singular", () => {
    expect(
      autoMap(["Street", "Town", "State", "Zip code", "Country", "Emails"], party, "name"),
    ).toEqual([
      "address.line1",
      "address.city",
      "address.region",
      "address.postal_code",
      "address.country",
      "email",
    ]);
  });

  it("gives an attribute to one column, an exact name before a common one", () => {
    expect(autoMap(["Company", "Name", "Phone", "Mobile"], party, "name")).toEqual([
      null,
      "name",
      "phone",
      null,
    ]);
  });

  it("names a record by another header ending in name, last, and never an archived attribute", () => {
    expect(autoMap(["Vendor name"], party, "name")).toEqual(["name"]);
    expect(autoMap(["Vendor name"], party, null)).toEqual([null]);
    expect(
      autoMap(["Email"], [{ ...party[2], archived_at: "2026-10-01T00:00:00Z" }] as never, "name"),
    ).toEqual([null]);
  });

  it("leaves a header it cannot read unmapped", () =>
    expect(autoMap(["Notes", ""], party, "name")).toEqual([null, null]));
});

describe("keyOf and partsOf", () => {
  it("read a part of an address, and nothing else as a part", () => {
    expect(keyOf("address.city")).toEqual({ slug: "address", part: "city" });
    expect(keyOf("name")).toEqual({ slug: "name", part: null });
    expect(keyOf("address.moon")).toEqual({ slug: "address", part: null });
    expect(partsOf(party[4] as never).map((p) => p.key)).toContain("address.postal_code");
    expect(partsOf(party[0] as never)).toEqual([]);
  });
});
