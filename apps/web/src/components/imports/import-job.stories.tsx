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
  untilAnswered,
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
      auto_mapped: true,
    },
    {
      name: "Code",
      samples: ["A-1", "B-2"],
      attribute: "code",
      currency_of: null,
      auto_mapped: true,
    },
    {
      name: "Notes",
      samples: ["call first"],
      attribute: null,
      currency_of: null,
      auto_mapped: false,
    },
  ],
  attributes: [
    {
      slug: "name",
      name: "Name",
      type: "text",
      is_required: true,
      is_unique: false,
      not_importable: null,
      parts: [],
    },
    {
      slug: "code",
      name: "Code",
      type: "text",
      is_required: false,
      is_unique: true,
      not_importable: null,
      parts: [],
    },
    {
      slug: "site",
      name: "Site",
      type: "location",
      is_required: false,
      is_unique: false,
      not_importable: "Choose a part of Site, such as City.",
      parts: [
        { key: "site.city", name: "City" },
        { key: "site.postal_code", name: "Postal code" },
      ],
    },
  ],
  match_attribute: "code",
  match_by: "unique",
  on_match: "skip",
  plan_version: 1,
  possible_duplicates: null,
  counts: { create: 1, update: 1, skip: 1, left_empty: 0 },
  rows: [
    {
      row: 2,
      outcome: "update",
      record_id: "r1",
      cells: ["Acme", "A-1", "call first"],
      problems: [],
      left_empty: [],
      skip_reason: null,
      matched_by: "unique",
    },
    {
      row: 3,
      outcome: "create",
      record_id: null,
      cells: ["Beta", "B-2", ""],
      problems: [],
      left_empty: [],
      skip_reason: null,
      matched_by: null,
    },
    {
      row: 4,
      outcome: "skip",
      record_id: null,
      cells: ["Gamma", "B-2", ""],
      problems: [{ column: 1, message: "Row 3 has the same Code, and it must be unique." }],
      left_empty: [],
      skip_reason: "problem",
      matched_by: null,
    },
  ],
  created_at: "2026-10-22T12:00:00.000Z",
  created_by_actor_id: people.ada.id,
  applied_at: null,
  applied_by_actor_id: null,
  undo_until: null,
  undone_at: null,
  undone_by_actor_id: null,
  discarded_at: null,
  discarded_by_actor_id: null,
  applying_at: null,
  apply_error: null,
  undoing_at: null,
  undo_error: null,
  values: [],
  value_totals: [],
  kept: null,
  too_large: null,
  ...patch,
});

/** Applied a minute ago by Ada, with nine minutes left to undo it. */
const applied = (patch: Partial<ImportJob> = {}) =>
  job({
    status: "applied",
    applied_at: new Date(Date.now() - 60_000).toISOString(),
    applied_by_actor_id: people.ada.id,
    undo_until: new Date(Date.now() + 9 * 60_000).toISOString(),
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
 * The plan, as Attio's preview counts it: each column matched to an attribute, the ones its header
 * named marked so, an address offered by its parts, how rows find the records they update, the
 * first rows, and every skipped row with why.
 */
export const Plan: Story = {
  play: async ({ canvas }) => {
    const vendor = canvas.getByRole("combobox", { name: "Attribute for Vendor name" });
    await expect(vendor).toHaveValue("name");
    // Said once for the file: two columns kept what their headers named.
    await expect(canvas.getByText("Matched by name: 2 of 3 columns.")).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Attribute for Notes" })).toHaveValue("");
    await expect(canvas.getAllByRole("option", { name: "Site › City" })[0]).toBeEnabled();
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
          {
            name: "Vendor name",
            samples: ["Acme"],
            attribute: "name",
            currency_of: null,
            auto_mapped: true,
          },
          {
            name: "Code",
            samples: ["A-1"],
            attribute: "code",
            currency_of: null,
            auto_mapped: true,
          },
          {
            name: "Code currency",
            samples: ["USD"],
            attribute: null,
            currency_of: "code",
            auto_mapped: false,
          },
        ],
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Gives Code its currency")).toBeVisible();
  },
};

/**
 * A change plans again with no other press (records-lists RL-5b): the last plan stays, busy, with
 * a thin bar, and Import reads "Checking…" until the new one arrives, which then says what Import does.
 */
export const Replans: Story = {
  beforeEach: () =>
    mockApi([
      [
        /PATCH .*\/imports\//,
        async () => {
          await new Promise((done) => setTimeout(done, 400));
          return json(
            200,
            job({
              columns: job().columns.map((c, n) =>
                n === 2 ? { ...c, attribute: "site.city" } : c,
              ),
              counts: { create: 2, update: 1, skip: 0, left_empty: 0 },
            }),
          );
        },
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Attribute for Notes" }),
      "site.city",
    );
    const preview = canvas.getByRole("region", { name: "Preview" });
    await expect(preview).toHaveAttribute("aria-busy", "true");
    await expect(canvas.getByRole("button", { name: "Checking…" })).toBeVisible();
    await expect(
      await canvas.findByRole("progressbar", { name: "Planning the import again" }),
    ).toBeVisible();
    await expect(canvas.queryByText("The preview is for the columns as they were.")).toBeNull();
    await expect(
      await canvas.findByRole("button", { name: "Import 3 vendors" }, { timeout: 3000 }),
    ).toBeEnabled();
    await expect(preview).not.toHaveAttribute("aria-busy");
    await expect(canvas.getByText("2 vendors will be created · 1 will be updated")).toBeVisible();
  },
};

/**
 * A refused mapping shows at its select in the server's words and keeps the last plan; Import then
 * sends nothing and takes focus to the column to fix, and a change after it is checked again.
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
            : json(200, job()),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const notes = canvas.getByRole("combobox", { name: "Attribute for Notes" });
    await userEvent.selectOptions(notes, "name");
    await waitFor(() => expect(notes).toHaveAccessibleDescription("Column 1 already fills Name."));
    await userEvent.click(canvas.getByRole("button", { name: "Import 2 vendors" }));
    await expect(notes).toHaveFocus();
    await userEvent.selectOptions(notes, "");
    await waitFor(() => expect(notes).not.toHaveAttribute("aria-invalid"));
  },
};

/** A refused mapping that names no one column is said as an alert under the columns (IN-5). */
export const MappingRefusedWhole: Story = {
  beforeEach: () =>
    mockApi([
      [
        /PATCH .*\/imports\//,
        () =>
          json(
            400,
            failure("invalid", "Sentinel map a column to Name.", {
              issues: [{ path: ["mapping"], message: "Sentinel map a column to Name." }],
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Attribute for Notes" }),
      "name",
    );
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Sentinel map a column to Name.",
    );
  },
};

/**
 * Rows whose name a vendor already has (records-lists RL-5c): one sentence, one choice for all of
 * them, skipped by default; choosing plans again with that choice.
 */
export const Duplicates: Story = {
  parameters: {
    queries: seeded(
      job({
        match_attribute: null,
        possible_duplicates: { attribute: "name", count: 1, names: ["Acme"] },
        counts: { create: 1, update: 0, skip: 2, left_empty: 0 },
      }),
    ),
  },
  beforeEach: () =>
    mockApi([
      [
        /PATCH .*\/imports\//,
        (_request, body) =>
          json(
            200,
            job({
              match_attribute: null,
              on_match: body.on_match as ImportJob["on_match"],
              possible_duplicates: { attribute: "name", count: 1, names: ["Acme"] },
              counts: { create: 2, update: 0, skip: 1, left_empty: 0 },
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const choice = within(
      canvas.getByRole("group", { name: "1 row matches a vendor already here by name: Acme." }),
    );
    await expect(choice.getByRole("radio", { name: "Skip it" })).toBeChecked();
    await userEvent.click(choice.getByRole("radio", { name: "Create anyway" }));
    await expect(choice.getByRole("radio", { name: "Create anyway" })).toBeChecked();
    await expect(await canvas.findByRole("button", { name: "Import 2 vendors" })).toBeEnabled();
  },
};

/**
 * Applied: who confirmed it and when, what it did, each row a link to its record, and Undo with the
 * time its window closes.
 */
export const Applied: Story = {
  parameters: {
    queries: seeded(
      applied({
        rows: job().rows.map((r) => (r.outcome === "create" ? { ...r, record_id: "r2" } : r)),
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Imported 2 vendors")).toBeVisible();
    await expect(canvas.getByText(/confirmed it/)).toHaveTextContent(
      new RegExp(
        `^${people.ada.name} confirmed it 1m ago, .* · 1 created · 1 updated · 1 skipped$`,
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

/**
 * An Undo that changes more than 15 records asks first, with what it does and focus on Cancel
 * (interaction standard FB-4); one of fewer acts at once, as Applied shows.
 */
export const UndoAsksFirst: Story = {
  name: "Undo of many asks first",
  parameters: {
    queries: seeded(applied({ counts: { create: 18, update: 2, skip: 0, left_empty: 0 } })),
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Undo import" }));
    const dialog = within(await within(document.body).findByRole("alertdialog"));
    await waitFor(() =>
      expect(
        dialog.getByText(
          "The 18 vendors it created are archived, and the values it changed on 2 vendors are put back. Any vendors someone changed since are kept.",
        ),
      ).toBeVisible(),
    );
    await expect(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(canvas.getByRole("button", { name: "Undo import" })).toHaveFocus());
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
  {
    name: "Vendor name",
    samples: ["Acme"],
    attribute: "name",
    currency_of: null,
    auto_mapped: true,
  },
  {
    name: "Tier",
    samples: ["Gold", "Bronze"],
    attribute: "tier",
    currency_of: null,
    auto_mapped: true,
  },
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

/**
 * A choice the server refuses goes back to what the import holds, and says so (review S2).
 */
export const ChoiceRefused: Story = {
  parameters: {
    queries: seeded(
      job({
        match_attribute: null,
        match_by: "name",
        possible_duplicates: { attribute: "name", count: 2, names: ["Acme", "Beta"] },
      }),
    ),
  },
  beforeEach: () =>
    mockApi([
      [
        /PATCH .*\/imports\//,
        () => json(422, failure("refused", "This import was discarded. Restore it to change it.")),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const choice = within(canvas.getByRole("group", { name: /^2 rows match vendors/ }));
    await userEvent.click(choice.getByRole("radio", { name: "Update the vendors" }));
    await expect(
      await choice.findByText("That choice was not saved, so the plan is as it was."),
    ).toBeVisible();
    await expect(choice.getByRole("radio", { name: "Skip them" })).toBeChecked();
  },
};

/**
 * Changes made while a plan is asked for wait for it and go as one, so the server plans twice for
 * three changes, in order, and Import sends the version of the plan on screen (review B2, S4).
 */
export const ReplansInOrder: Story = {
  beforeEach: () => {
    const sent: unknown[] = [];
    mockApi([
      [
        /PATCH .*\/imports\//,
        async (_request, body) => {
          sent.push(body.mapping);
          await new Promise((done) => setTimeout(done, 300));
          return json(200, job({ plan_version: 1 + sent.length }));
        },
      ],
      [
        /POST .*\/imports\/.*\/apply$/,
        (_request, body) => {
          (window as unknown as { applied: unknown }).applied = body;
          return json(200, applied());
        },
      ],
    ]);
    (window as unknown as { sent: unknown[] }).sent = sent;
  },
  play: async ({ canvas, userEvent }) => {
    const notes = canvas.getByRole("combobox", { name: "Attribute for Notes" });
    await userEvent.selectOptions(notes, "site.city");
    await untilAnswered(/PATCH .*\/imports\//);
    await userEvent.selectOptions(notes, "site.postal_code");
    await userEvent.selectOptions(notes, "");
    const importButton = await canvas.findByRole(
      "button",
      { name: "Import 2 vendors" },
      { timeout: 4000 },
    );
    await waitFor(() => expect(importButton).not.toHaveAttribute("aria-busy"), { timeout: 4000 });
    const sent = (window as unknown as { sent: unknown[] }).sent;
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)).toEqual(["name", "code", null]);
    await userEvent.click(importButton);
    await waitFor(() =>
      expect((window as unknown as { applied?: { plan_version: number } }).applied).toMatchObject({
        plan_version: 3,
      }),
    );
  },
};

/**
 * A row whose optional value names an option the attribute does not have is imported with it left
 * empty, and the plan says so by row, never skipping it (clarity critique, lists).
 */
export const ValueLeftEmpty: Story = {
  parameters: {
    queries: seeded(
      job({
        counts: { create: 1, update: 0, skip: 0, left_empty: 1 },
        rows: [
          {
            row: 2,
            outcome: "create",
            record_id: null,
            cells: ["Party C", "C-9", "Org"],
            problems: [],
            left_empty: [
              {
                column: 2,
                message: "Kind has no option Org. Its options are Person, Organization.",
              },
            ],
            skip_reason: null,
            matched_by: null,
          },
        ],
      }),
    ),
  },
  play: async ({ canvas }) => {
    const left = within(canvas.getByRole("region", { name: "1 row has a value left empty" }));
    await expect(
      left.getByText("Kind has no option Org. Its options are Person, Organization."),
    ).toBeVisible();
    await expect(canvas.queryByRole("region", { name: /skipped/ })).toBeNull();
  },
};

/**
 * The rows left with a value empty are counted over the whole file, not the rows listed, and say
 * when only the first are (clarity review, major 3).
 */
export const ValueLeftEmptyPastTheList: Story = {
  parameters: {
    queries: seeded(
      job({
        row_count: 450,
        counts: { create: 450, update: 0, skip: 0, left_empty: 250 },
        rows: [2, 23].map((row) => ({
          row,
          outcome: "create" as const,
          record_id: null,
          cells: ["Party C", "C-9", "Org"],
          problems: [],
          left_empty: [
            { column: 2, message: "Kind has no option Org. Its options are Person, Organization." },
          ],
          skip_reason: null,
          matched_by: null,
        })),
      }),
    ),
  },
  play: async ({ canvas }) => {
    const left = within(canvas.getByRole("region", { name: "250 rows have a value left empty" }));
    await expect(left.getByText("The first 2 are listed.")).toBeVisible();
    await expect(left.getByText("Row 23")).toBeVisible();
  },
};

/**
 * A row skipped by the person's choice, or merged into another, reads neutral; one skipped by a
 * problem reads as an error (review S9).
 */
export const SkippedByChoice: Story = {
  parameters: {
    queries: seeded(
      job({
        match_attribute: null,
        match_by: "name",
        possible_duplicates: { attribute: "name", count: 1, names: ["Acme"] },
        rows: [
          {
            row: 2,
            outcome: "skip",
            record_id: null,
            cells: ["Acme", "A-1", ""],
            problems: [{ column: 0, message: "Already here, skipped as chosen above." }],
            left_empty: [],
            skip_reason: "chosen",
            matched_by: null,
          },
          {
            row: 3,
            outcome: "skip",
            record_id: null,
            cells: ["Beta", "", ""],
            problems: [{ column: 1, message: "Code is required." }],
            left_empty: [],
            skip_reason: "problem",
            matched_by: null,
          },
        ],
      }),
    ),
  },
  play: async ({ canvas }) => {
    const table = within(canvas.getByRole("region", { name: "Rows" }));
    const [chosen, problem] = table.getAllByText("Skipped");
    await expect(chosen?.closest("td")).toHaveClass("text-muted-foreground");
    await expect(problem?.closest("td")).toHaveClass("text-destructive");
  },
};

/** A draft discarded: it says so, and Restore brings it back (owner decision b). */
export const Discarded: Story = {
  parameters: {
    queries: seeded(
      job({ discarded_at: "2026-10-28T12:00:00.000Z", discarded_by_actor_id: people.ada.id }),
    ),
  },
  beforeEach: () => mockApi([[/POST .*\/imports\/.*\/restore$/, () => json(200, job())]]),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Discarded")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Restore" }));
    await expect(
      await canvas.findByRole("combobox", { name: "Attribute for Vendor name" }),
    ).toBeVisible();
  },
};

/** Being applied in the background: it says so and how its importer hears (records-lists R2-S4). */
export const Applying: Story = {
  parameters: {
    queries: seeded(
      job({
        applying_at: "2026-10-28T12:00:00.000Z",
        counts: { create: 300, update: 0, skip: 2, left_empty: 0 },
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Importing 300 vendors")).toBeVisible();
    await expect(canvas.getByText(/Your Inbox says when it is done/)).toBeVisible();
  },
};

/** A background apply set back, with why, above Import; the plan is as it stands now (R2-S4). */
export const SetBack: Story = {
  parameters: {
    queries: seeded(
      job({
        apply_error: "The records changed since the preview. Look over the plan and import again.",
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(
        "Not imported: The records changed since the preview. Look over the plan and import again.",
      ),
    ).toBeVisible();
  },
};

/** Another person's draft: its preview, without Import, which only its importer presses (R3-N4). */
export const SomeoneElsesDraft: Story = {
  parameters: { queries: seeded(job({ created_by_actor_id: people.riley.id })) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/who started this import, can import it\./)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /^Import / })).toBeNull();
  },
};

/** Too large to write in one transaction: why, and how to split it, before Import (R3-S1). */
export const TooLarge: Story = {
  parameters: {
    queries: seeded(
      job({
        row_count: 5_000,
        counts: { create: 5_000, update: 0, skip: 0, left_empty: 0 },
        too_large:
          "This import counts 305,000 against the 300,000 one import writes at most: each value it writes counts once. Split the file into parts of 4,918 rows or fewer, or map fewer columns.",
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText(
        /^This import counts 305,000 against the 300,000 one import writes at most/,
      ),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: /^Import / })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};
