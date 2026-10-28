import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { ImportJob } from "@/lib/imports";
import { importOptions } from "@/lib/imports";
import { keys } from "@/lib/keys";
import { attributeList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  attributeRow,
  caseQueries,
  commenter,
  mockApi,
  objectRow,
  people,
  phone,
  purchasing,
  wide,
} from "@/testing/stories";
import { ImportJobView } from "./import-job";

const ID = "0190a000-0000-7000-8000-00000000f001";
const object = objectRow({ name: "Vendor", plural_name: "Vendors", slug: "vendor" });

const job = (patch: Partial<ImportJob> = {}): ImportJob => ({
  id: ID,
  project_id: object.project_id,
  object_id: object.id,
  file_name: "vendors.csv",
  status: "draft",
  row_count: 3,
  columns: [
    {
      name: "Vendor name",
      samples: ["Acme", "Beta", "Gamma"],
      attribute: "name",
      currency_of: null,
    },
    { name: "Code", samples: ["A-1", "B-2"], attribute: "code", currency_of: null },
    { name: "Notes", samples: ["call first"], attribute: null, currency_of: null },
  ],
  attributes: [
    {
      slug: "name",
      name: "Name",
      type: "text",
      is_required: true,
      is_unique: false,
      not_importable: null,
    },
    {
      slug: "code",
      name: "Code",
      type: "text",
      is_required: false,
      is_unique: true,
      not_importable: null,
    },
    {
      slug: "site",
      name: "Site",
      type: "location",
      is_required: false,
      is_unique: false,
      not_importable: "An address cannot be imported from a spreadsheet yet.",
    },
  ],
  match_attribute: "code",
  counts: { create: 1, update: 1, skip: 1 },
  rows: [
    {
      row: 2,
      outcome: "update",
      record_id: "r1",
      cells: ["Acme", "A-1", "call first"],
      problems: [],
    },
    { row: 3, outcome: "create", record_id: null, cells: ["Beta", "B-2", ""], problems: [] },
    {
      row: 4,
      outcome: "skip",
      record_id: null,
      cells: ["Gamma", "B-2", ""],
      problems: [{ column: 1, message: "Row 3 has the same Code, and it must be unique." }],
    },
  ],
  created_at: "2026-10-22T12:00:00.000Z",
  created_by_actor_id: people.ada.id,
  applied_at: null,
  applied_by_actor_id: null,
  undo_until: null,
  undone_at: null,
  undone_by_actor_id: null,
  values: [],
  value_totals: [],
  kept: null,
  ...patch,
});

const tier = attributeRow(4, "tier", "select", {
  options: [
    { id: "gold", label: "Gold" },
    { id: "silver", label: "Silver" },
  ],
});
const seeded = (shown: ImportJob) => [
  ...caseQueries(),
  [keys.session(), commenter()],
  [importOptions(ID).queryKey, shown],
  [
    attributeList({ object_id: object.id }).queryKey,
    {
      items: [attributeRow(1, "name", "text"), attributeRow(2, "code", "text"), tier],
      next_cursor: null,
    },
  ],
];

const meta = {
  title: "Records/Import",
  component: ImportJobView,
  args: { project: purchasing(), object, importId: ID },
  parameters: { queries: seeded(job()) },
  globals: wide,
} satisfies Meta<typeof ImportJobView>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The plan, as Attio's preview counts it: each column matched to an attribute, an address not
 * importable, how rows find the records they update, the first rows, and every skipped row with why.
 */
export const Plan: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("combobox", { name: "Attribute for Vendor name" })).toHaveValue(
      "name",
    );
    await expect(canvas.getByRole("combobox", { name: "Attribute for Notes" })).toHaveValue("");
    await expect(
      canvas.getAllByRole("option", { name: "Site, cannot be imported" })[0],
    ).toBeDisabled();
    await expect(
      canvas.getByText("1 vendor will be created · 1 will be updated · 1 will be skipped"),
    ).toBeVisible();
    await expect(canvas.getByText("A row updates the vendor with the same Code.")).toBeVisible();
    const skipped = within(canvas.getByRole("region", { name: "1 row is skipped" }));
    await expect(
      skipped.getByText("Row 3 has the same Code, and it must be unique."),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Import 2 vendors" })).toBeEnabled();
  },
};

/**
 * A list's export writes an amount's currency in a column of its own, which no Attribute takes:
 * the mapping step says what it does instead of reading as dropped (re-check R3-N3).
 */
export const CurrencyColumn: Story = {
  name: "A currency column",
  parameters: {
    queries: seeded(
      job({
        columns: [
          { name: "Vendor name", samples: ["Acme"], attribute: "name", currency_of: null },
          { name: "Code", samples: ["A-1"], attribute: "code", currency_of: null },
          { name: "Code currency", samples: ["USD"], attribute: null, currency_of: "code" },
        ],
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Gives Code its currency")).toBeVisible();
  },
};

/**
 * A changed column holds Import until the preview is updated; the server's problem shows at its
 * select, and after it each change is checked again as it is made.
 */
export const MappingRefused: Story = {
  beforeEach: () =>
    mockApi([
      [
        /PATCH .*\/imports\//,
        (_request, body) =>
          (body.mapping as (string | null)[])[2] === "name"
            ? json(
                400,
                failure("invalid", "Column 1 already fills Name.", {
                  issues: [{ path: ["mapping", 2], message: "Column 1 already fills Name." }],
                }),
              )
            : json(
                200,
                job({ columns: job().columns.map((c) => ({ ...c, attribute: c.attribute })) }),
              ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const notes = canvas.getByRole("combobox", { name: "Attribute for Notes" });
    await userEvent.selectOptions(notes, "name");
    await expect(canvas.getByText("The preview is for the columns as they were.")).toBeVisible();
    // Disabled, and still focusable, as every command button is.
    await expect(canvas.getByRole("button", { name: "Import 2 vendors" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Update preview" }));
    await waitFor(() => expect(notes).toHaveAccessibleDescription("Column 1 already fills Name."));
    await userEvent.selectOptions(notes, "");
    await waitFor(() => expect(notes).not.toHaveAttribute("aria-invalid"));
  },
};

/**
 * Applied: who confirmed it and when, what it did, each row a link to its record, and Undo with the
 * time its window closes.
 */
export const Applied: Story = {
  parameters: {
    queries: seeded(
      job({
        status: "applied",
        applied_at: new Date(Date.now() - 60_000).toISOString(),
        applied_by_actor_id: people.ada.id,
        undo_until: new Date(Date.now() + 9 * 60_000).toISOString(),
        rows: job().rows.map((r) => (r.outcome === "create" ? { ...r, record_id: "r2" } : r)),
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Imported 2 vendors")).toBeVisible();
    await expect(canvas.getByText(/confirmed it/)).toHaveTextContent(
      new RegExp(
        `^${people.ada.name} confirmed it 1 minute ago, .* · 1 created · 1 updated · 1 skipped$`,
      ),
    );
    await expect(canvas.getByRole("link", { name: "Created" })).toHaveAttribute(
      "href",
      "/projects/purchasing/objects/vendor/records/r2",
    );
    await expect(canvas.getByRole("button", { name: "Undo import" })).toBeEnabled();
    await expect(canvas.getByText(/^You can undo it until .*, \d{2}:\d{2} \S+\.$/)).toBeVisible();
  },
};

/** Applied on a phone: the table scrolls inside itself, and Undo stays in reach. */
export const AppliedOnAPhone: Story = {
  ...Applied,
  globals: phone,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Undo import" })).toBeVisible();
  },
};

/** Undone: who undid it, and what was kept since someone changed it. */
export const Undone: Story = {
  parameters: {
    queries: seeded(
      job({
        status: "undone",
        applied_at: "2026-10-22T12:00:00.000Z",
        applied_by_actor_id: people.ada.id,
        undo_until: "2026-10-22T12:10:00.000Z",
        undone_at: "2026-10-22T12:05:00.000Z",
        undone_by_actor_id: people.ada.id,
        kept: { records: 1, values: 0, problems: [] },
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Undone")).toBeVisible();
    await expect(
      canvas.getByText("1 vendor was kept, since someone changed it or a case names it."),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Undo import" })).toBeNull();
  },
};

/**
 * The review of values in place (Attio's Review values): a choice the attribute lacks, with how
 * many rows hold it and why it cannot be read, opened for a choice that every such row takes.
 */
const tierColumns: ImportJob["columns"] = [
  { name: "Vendor name", samples: ["Acme"], attribute: "name", currency_of: null },
  { name: "Tier", samples: ["Gold", "Bronze"], attribute: "tier", currency_of: null },
];
const bronze = (override: ImportJob["values"][number]["override"]) => ({
  column: 1,
  raw: "Bronze",
  rows: 3,
  reads_as: null,
  problem: "Tier has no option Bronze. Its options are Gold, Silver.",
  override,
});

export const Values: Story = {
  parameters: {
    queries: seeded(
      job({
        columns: tierColumns,
        value_totals: [{ column: 1, distinct: 2 }],
        values: [
          bronze(null),
          { column: 1, raw: "Gold", rows: 12, reads_as: "Gold", problem: null, override: null },
        ],
      }),
    ),
  },
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/imports\/.*\/values$/,
        (_request, body) =>
          json(
            200,
            job({
              columns: tierColumns,
              value_totals: [{ column: 1, distinct: 2 }],
              values: [bronze({ value: (body as { value: unknown }).value })],
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const values = within(canvas.getByRole("region", { name: "Values" }));
    await expect(values.getByText("3 rows")).toBeVisible();
    await expect(
      values.getByText("Tier has no option Bronze. Its options are Gold, Silver."),
    ).toBeVisible();
    await userEvent.click(values.getAllByRole("button", { name: "Choose" })[0] as HTMLElement);
    // Chosen beside Choose, in a popover, not a form inserted under the row (CT-2).
    const form = within(
      await within(document.body).findByRole("form", { name: "What Bronze imports as" }),
    );
    await userEvent.selectOptions(form.getByRole("combobox"), "silver");
    await userEvent.click(form.getByRole("button", { name: "Import as this" }));
    await expect(await values.findByText("Imports as Silver")).toBeVisible();
  },
};
