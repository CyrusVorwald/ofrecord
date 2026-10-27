import type { FormField } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  fieldOfAttribute,
  fieldOfForm,
  formValues,
  matchingProcesses,
  newCaseSearch,
  onlyProcess,
  processToStart,
  startableAcross,
} from "./intake";
import type { Attribute } from "./tables";

const options = [
  { id: "equipment", label: "Equipment" },
  { id: "services", label: "Services" },
];
const fields: FormField[] = [
  { slug: "reason", label: "Reason", type: "text" },
  { slug: "count", label: "Count", type: "number" },
  { slug: "amount", label: "Amount", type: "currency", currency: "USD" },
  { slug: "needed_by", label: "Needed by", type: "date" },
  { slug: "call_at", label: "Call at", type: "timestamp" },
  { slug: "urgent", label: "Urgent", type: "checkbox" },
  { slug: "category", label: "Category", type: "select", options },
  { slug: "areas", label: "Areas", type: "multi_select", options },
  { slug: "contact", label: "Contact", type: "email" },
  { slug: "phone", label: "Phone", type: "phone" },
];

/** The form's data as the browser reads it on submit: each entry as a control submits it. */
function formData(entries: [string, string][]) {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

/** What an intake form sends. */
const intakeValues = (data: FormData) =>
  formValues(
    fields.map((f) => fieldOfForm(f)),
    data,
  );

describe("formValues over an intake form", () => {
  it("shapes each of the ten types as the API takes it", () => {
    const values = intakeValues(
      formData([
        ["reason", "Replacement laptops"],
        ["count", "12.5"],
        ["amount", "30,000.00"],
        ["needed_by", "2026-10-01"],
        ["call_at", "2026-10-01T09:30"],
        ["urgent", "true"],
        ["category", "equipment"],
        ["areas", "equipment"],
        ["areas", "services"],
        ["contact", "ada@example.com"],
        ["phone", "+1 555 0100"],
      ]),
    );
    expect(values).toEqual({
      reason: "Replacement laptops",
      count: 12.5,
      // The amount as typed, in the field's currency; the server reads the grouping.
      amount: { amount: "30,000.00", currency: "USD" },
      needed_by: "2026-10-01",
      // The zone times are shown in gives the wall time its offset: UTC, as tests pin it (R2-S5).
      call_at: "2026-10-01T09:30:00.000Z",
      urgent: true,
      category: { option_id: "equipment" },
      areas: [{ option_id: "equipment" }, { option_id: "services" }],
      contact: "ada@example.com",
      phone: "+1 555 0100",
    });
  });

  it("sends an unchecked checkbox as no", () => {
    expect(intakeValues(formData([["urgent", "false"]]))).toEqual({ urgent: false });
  });

  it("leaves out what was left empty", () => {
    // A multi_select with nothing chosen submits no entry; spaces alone are empty too.
    const empty = fields.flatMap((f): [string, string][] =>
      f.type === "multi_select" ? [] : [[f.slug, f.type === "text" ? "  " : ""]],
    );
    expect(intakeValues(formData(empty))).toEqual({});
  });

  it("sends what it cannot shape as typed, for the server to say why", () => {
    expect(
      intakeValues(
        formData([
          ["count", "twelve"],
          ["call_at", "soon"],
        ]),
      ),
    ).toEqual({ count: "twelve", call_at: "soon" });
  });
});

/** An attribute as `list-attribute-definitions` reads it, of the fields a form reads. */
const attribute = (slug: string, type: string, fields: Partial<Attribute> = {}) =>
  ({
    slug,
    name: slug,
    type,
    is_required: false,
    is_multi_value: false,
    config: {},
    ...fields,
  }) as Attribute;

describe("formValues over a record's attributes", () => {
  const attributes = [
    attribute("vendor", "text"),
    attribute("tags", "text", { is_multi_value: true }),
    attribute("score", "rating", { config: { max: 10 } }),
    attribute("budget", "currency", { config: { currency: "EUR" } }),
    attribute("areas", "multi_select", {
      is_multi_value: true,
      config: { options: [{ id: "north", label: "North" }] },
    }),
    attribute("site", "location", { is_multi_value: true }),
    attribute("parent", "record_reference", { config: { object_id: "object-1" } }),
    attribute("owner", "actor_reference"),
    attribute("emails", "email", { is_multi_value: true }),
  ];
  const recordValues = (entries: [string, string][]) =>
    formValues(attributes.map(fieldOfAttribute), formData(entries));

  it("shapes every type, a list for each that holds several, and one address from its parts", () => {
    expect(
      recordValues([
        ["vendor", "Acme"],
        ["tags", "red"],
        ["tags", " "],
        ["tags", "blue"],
        ["score", "7"],
        ["budget", "1,250.5"],
        ["areas", "north"],
        ["site.line1", "1 Main Street"],
        ["site.line2", ""],
        ["site.city", "Springfield"],
        ["site.country", "US"],
        ["parent", "record-9"],
        ["owner", "actor-3"],
        ["emails", "a@example.com"],
      ]),
    ).toEqual({
      vendor: "Acme",
      tags: ["red", "blue"],
      score: 7,
      budget: { amount: "1,250.5", currency: "EUR" },
      areas: [{ option_id: "north" }],
      site: { line1: "1 Main Street", city: "Springfield", country: "US" },
      parent: { record_id: "record-9" },
      owner: { actor_id: "actor-3" },
      emails: ["a@example.com"],
    });
  });

  it("leaves out a field with several values when all are empty, and an address with no part", () => {
    expect(
      recordValues([
        ["tags", ""],
        ["tags", "  "],
        ["site.line1", " "],
        ["parent", ""],
      ]),
    ).toEqual({});
  });

  it("reads Choices and an address by their own controls, not as a field of several values", () => {
    const [areas, site] = attributes
      .filter((a) => a.slug === "areas" || a.slug === "site")
      .map(fieldOfAttribute);
    expect(areas).toMatchObject({ multiple: false, options: [{ id: "north", label: "North" }] });
    expect(site?.multiple).toBe(false);
    expect(fieldOfAttribute(attributes[2] as Attribute).max).toBe(10);
  });
});

describe("fieldOfForm", () => {
  it("chooses a record field's records from the object of the attribute it saves to", () => {
    const payee: FormField = {
      slug: "payee",
      label: "Payee",
      type: "record_reference",
      attribute: "payee",
    };
    const saved = attribute("payee", "record_reference", { config: { object_id: "object-1" } });
    expect(fieldOfForm(payee, [attribute("vendor", "text"), saved]).objectId).toBe("object-1");
    expect(fieldOfForm(payee).objectId).toBeUndefined();
  });
});

describe("the process the new case page starts under", () => {
  const purchase = { slug: "purchase-request" };
  const subaward = { slug: "subaward-monitoring" };
  const year = { slug: "single-audit-follow-up" };

  it("is the only one, whatever the address names", () => {
    expect(processToStart([purchase])).toBe(purchase);
    expect(processToStart([purchase], "single-audit-follow-up")).toBe(purchase);
  });

  it("of several is the one the address names, and none is a choice", () => {
    expect(processToStart([subaward, year], "single-audit-follow-up")).toBe(year);
    expect(processToStart([subaward, year])).toBeUndefined();
    expect(processToStart([subaward, year], "purchase-request")).toBeUndefined();
    expect(processToStart([])).toBeUndefined();
  });

  it("reads the address's process as a slug, and an empty one as none", () => {
    expect(newCaseSearch({ process: "subaward-monitoring" })).toEqual({
      process: "subaward-monitoring",
    });
    expect(newCaseSearch({ process: "" })).toEqual({ process: undefined });
    expect(newCaseSearch({ process: 3 })).toEqual({ process: undefined });
  });
});

describe("what the reader may start across the projects (CMP-8)", () => {
  const project = (id: string, name: string, archived = false) => ({
    id,
    name,
    slug: name.toLowerCase(),
    archived_at: archived ? "2026-10-01T00:00:00.000Z" : null,
  });
  const process = (
    id: string,
    project_id: string,
    name: string,
    { current = true, archived = false } = {},
  ) => ({
    id,
    project_id,
    name,
    slug: name.toLowerCase().replaceAll(" ", "-"),
    current_version_id: current ? `${id}-v1` : null,
    archived_at: archived ? "2026-10-01T00:00:00.000Z" : null,
  });
  const purchasing = project("p1", "Purchasing");
  const grants = project("p2", "Grants");
  const old = project("p3", "Archive", true);
  const processes = [
    process("a", "p1", "Purchase request"),
    process("b", "p2", "Subaward monitoring"),
    process("c", "p2", "Single audit follow-up"),
    process("d", "p2", "Draft process", { current: false }),
    process("e", "p2", "Retired", { archived: true }),
    process("f", "p3", "Old request"),
  ];
  const mayStart = (p: { archived_at: string | null }) => p.archived_at === null;

  it("lists each project the reader may start in, in order, with its startable processes by name", () => {
    expect(startableAcross([purchasing, grants, old], processes, mayStart)).toEqual([
      {
        project: { id: "p1", name: "Purchasing", slug: "purchasing" },
        processes: [{ id: "a", name: "Purchase request", slug: "purchase-request" }],
      },
      {
        project: { id: "p2", name: "Grants", slug: "grants" },
        processes: [
          { id: "c", name: "Single audit follow-up", slug: "single-audit-follow-up" },
          { id: "b", name: "Subaward monitoring", slug: "subaward-monitoring" },
        ],
      },
    ]);
  });

  it("leaves out a project the reader may not start in, and one with nothing to start", () => {
    expect(startableAcross([purchasing, grants], processes, (p) => p !== grants)).toHaveLength(1);
    expect(startableAcross([project("p9", "Empty")], processes, mayStart)).toEqual([]);
  });

  it("finds by a process's name, or keeps a project's every process by its name", () => {
    const groups = startableAcross([purchasing, grants], processes, mayStart);
    expect(matchingProcesses(groups, "AUDIT").map((g) => g.processes.map((p) => p.id))).toEqual([
      ["c"],
    ]);
    expect(matchingProcesses(groups, "grants").map((g) => g.processes.length)).toEqual([2]);
    expect(matchingProcesses(groups, "  ")).toEqual(groups);
    expect(matchingProcesses(groups, "nothing")).toEqual([]);
  });

  it("carries each process's one line, and finds a process by it", () => {
    const described = [
      { ...process("a", "p1", "Purchase request"), description: "Buy what the team needs." },
    ];
    const groups = startableAcross([purchasing], described, mayStart);
    expect(groups[0]?.processes[0]?.description).toBe("Buy what the team needs.");
    expect(matchingProcesses(groups, "team NEEDS")).toEqual(groups);
    expect(
      startableAcross([purchasing], processes, mayStart)[0]?.processes[0]?.description,
    ).toBeUndefined();
  });

  it("opens the one process at once only when there is exactly one", () => {
    const one = startableAcross([purchasing], processes, mayStart);
    expect(onlyProcess(one)).toEqual({
      projectSlug: "purchasing",
      process: { id: "a", name: "Purchase request", slug: "purchase-request" },
    });
    expect(onlyProcess(startableAcross([purchasing, grants], processes, mayStart))).toBeUndefined();
    expect(onlyProcess([])).toBeUndefined();
  });

  it("reads New case as where the form's choice came from", () => {
    expect(newCaseSearch({ process: "purchase-request", from: "new" })).toEqual({
      process: "purchase-request",
      from: "new",
    });
    expect(newCaseSearch({ from: "elsewhere" })).toEqual({ process: undefined });
  });
});
