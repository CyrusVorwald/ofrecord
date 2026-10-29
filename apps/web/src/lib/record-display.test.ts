import { describe, expect, it } from "vitest";
import { attributeRow } from "@/testing/stories";
import {
  defaultColumns,
  namingAttribute,
  orderName,
  ordersBy,
  recordDefinition,
  recordViewDisplay,
  shownColumns,
} from "./record-display";

const amount = attributeRow(1, "amount", "currency");
const vendor = attributeRow(2, "vendor", "text");
const code = attributeRow(3, "code", "text");
const tags = attributeRow(4, "tags", "multi_select");
const gone = attributeRow(5, "fax", "phone", {}, { archived_at: "2026-09-02T09:00:00.000Z" });
const attributes = [amount, vendor, code, tags, gone];

describe("a records list's display", () => {
  it("names each record by the attribute chosen, else the first text or record attribute", () => {
    expect(namingAttribute({ title_attribute_id: null }, attributes)).toBe(vendor);
    expect(namingAttribute({ title_attribute_id: code.id }, attributes)).toBe(code);
  });

  it("shows every attribute but the naming one and the archived when no one chose", () => {
    expect(defaultColumns({ title_attribute_id: null }, attributes)).toEqual([
      `attribute:${amount.id}`,
      `attribute:${code.id}`,
      `attribute:${tags.id}`,
    ]);
  });

  it("reads a View's order and columns, leaving out anything a records list has no place for", () => {
    const display = recordViewDisplay(
      {
        definition: {
          sort: "attribute",
          sort_attribute: `attribute:${amount.id}`,
          direction: "desc",
          group: "none",
          columns: ["waiting_on", `attribute:${code.id}`],
        },
      },
      { title_attribute_id: null },
      attributes,
    );
    expect(display).toEqual({
      sort: "attribute",
      sort_attribute: `attribute:${amount.id}`,
      direction: "desc",
      columns: [`attribute:${code.id}`],
    });
    // A case list's order on a View read as the records list's own: last changed first.
    expect(
      recordViewDisplay(
        { definition: { sort: "due", direction: "asc", group: "none" } },
        { title_attribute_id: null },
        attributes,
      ).sort,
    ).toBe("updated");
  });

  it("opens a list no one ordered last changed first, and keeps a View's own order (5.5)", () => {
    const own = (definition?: { sort: "created" | "updated"; direction: "asc" | "desc" }) => {
      const d = recordViewDisplay(
        definition ? { definition: { ...definition, group: "none" } } : null,
        { title_attribute_id: null },
        attributes,
      );
      return [d.sort, d.direction];
    };
    expect(own()).toEqual(["updated", "desc"]);
    expect(own({ sort: "created", direction: "asc" })).toEqual(["created", "asc"]);
    expect(own({ sort: "updated", direction: "asc" })).toEqual(["updated", "asc"]);
    expect(orderName({ sort: "updated", direction: "desc", columns: [] }, attributes)).toBe(
      "Last changed first",
    );
  });

  it("saves a View's definition as a records list keeps it", () => {
    expect(
      recordDefinition({ sort: "created", direction: "asc", columns: [`attribute:${code.id}`] }),
    ).toEqual({
      sort: "created",
      direction: "asc",
      group: "none",
      columns: [`attribute:${code.id}`],
    });
  });

  it("shows the columns in the display's order, an archived or gone one left out", () => {
    const shown = shownColumns(
      {
        sort: "created",
        direction: "asc",
        columns: [
          `attribute:${code.id}`,
          `attribute:${gone.id}`,
          "attribute:0190a000-0000-7000-8000-000000000999",
          `attribute:${amount.id}`,
        ],
      },
      attributes,
    );
    expect(shown).toEqual([code, amount]);
  });

  it("orders by one value of a type the server orders, and names the order", () => {
    expect([amount, vendor, tags].map(ordersBy)).toEqual([true, true, false]);
    expect(orderName({ sort: "created", direction: "desc", columns: [] }, attributes)).toBe(
      "Newest first",
    );
    expect(
      orderName(
        {
          sort: "attribute",
          sort_attribute: `attribute:${amount.id}`,
          direction: "asc",
          columns: [],
        },
        attributes,
      ),
    ).toBe("Sentinel amount ascending");
  });
});
