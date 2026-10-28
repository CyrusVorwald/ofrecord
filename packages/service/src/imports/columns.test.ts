import { describe, expect, it } from "vitest";
import { autoMap, keyOf, partsOf } from "./columns.ts";

/** A Party's attributes, as bootstrap.ts makes them. */
const parties = [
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
      autoMap(["Organization name", "Type", "E-mail", "Phone number", "City"], parties, "name"),
    ).toEqual(["name", "kind", "email", "phone", "address.city"]);
  });

  it("maps each part of an address, and a plural header to its singular", () => {
    expect(
      autoMap(["Street", "Town", "State", "Zip code", "Country", "Emails"], parties, "name"),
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
    expect(autoMap(["Company", "Name", "Phone", "Mobile"], parties, "name")).toEqual([
      null,
      "name",
      "phone",
      null,
    ]);
  });

  it("names a record by its object's own name, and never by a first, last or file name (review S3)", () => {
    const party = { one: "Party", many: "Parties" };
    expect(autoMap(["Party name"], parties, "name", party)).toEqual(["name"]);
    expect(autoMap(["Vendor name"], parties, "name", party)).toEqual([null]);
    expect(
      autoMap(
        ["First name", "Last name", "Contact name", "Username", "File name", "Project name"],
        parties,
        "name",
        party,
      ),
    ).toEqual([null, null, null, null, null, null]);
    expect(autoMap(["Full name"], parties, "name", party)).toEqual(["name"]);
    expect(
      autoMap(["Email"], [{ ...parties[2], archived_at: "2026-10-01T00:00:00Z" }] as never, "name"),
    ).toEqual([null]);
  });

  it("reads a list's own Record ID column as the records' ids", () => {
    expect(autoMap(["Record ID", "Name"], parties, "name")).toEqual(["@id", "name"]);
    expect(autoMap(["id"], parties, "name")).toEqual(["@id"]);
    expect(keyOf("@id")).toEqual({ slug: "@id", part: null });
  });

  it("folds accents and other scripts, and never matches a header of no letters (review N1)", () => {
    const named = [
      { slug: "telephone", name: "Téléphone", type: "text", archived_at: null },
      { slug: "imya", name: "Имя", type: "text", archived_at: null },
    ];
    expect(autoMap(["telephone", "ИМЯ", "—", "###"], named, null)).toEqual([
      "telephone",
      "imya",
      null,
      null,
    ]);
  });

  it("leaves a header it cannot read unmapped", () =>
    expect(autoMap(["Notes", ""], parties, "name")).toEqual([null, null]));
});

describe("keyOf and partsOf", () => {
  it("read a part of an address, and nothing else as a part", () => {
    expect(keyOf("address.city")).toEqual({ slug: "address", part: "city" });
    expect(keyOf("name")).toEqual({ slug: "name", part: null });
    expect(keyOf("address.moon")).toEqual({ slug: "address", part: null });
    expect(partsOf(parties[4] as never).map((p) => p.key)).toContain("address.postal_code");
    expect(partsOf(parties[0] as never)).toEqual([]);
  });
});
