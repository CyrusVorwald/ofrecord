import type { CaseDetail } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useSuspenseQuery } from "@tanstack/react-query";
import { expect, waitFor, within } from "storybook/test";
import { Facts } from "@/components/facts";
import { caseOptions } from "@/lib/case";
import { keys } from "@/lib/keys";
import { recordCases } from "@/lib/tables";
import { commandResult, json } from "@/testing/fixtures";
import {
  attributeRow,
  CASE_ID,
  caseQueries,
  categoryRefused,
  commenter,
  factFieldQueries,
  mockApi,
  PROCESS_ID,
  PROJECT_ID,
  preview,
  recordRow,
  refusedCategoryClears,
  session,
  storyCase,
} from "@/testing/stories";
import { useFactCells } from "./case-facts";

/** The record the story case is about. */
const RECORD = "0190a000-0000-7000-8000-0000000000dd";

/** The story case with its values, and `set-fact` offered to the reader unless `may` is false. */
const factsCase = (may = true): CaseDetail => {
  const base = storyCase();
  return {
    ...base,
    values: {
      amount: { amount: "30000", currency: "USD" },
      vendor: "Northwind",
      category: "Equipment",
    },
    evaluation: {
      ...base.evaluation,
      actions: [...base.evaluation.actions, ...(may ? [{ command: "set-fact" as const }] : [])],
    },
  };
};

const queries = (detail: CaseDetail, write = true, openCases = 2) => [
  ...caseQueries(),
  // A reader who may change values in the Project, the record's included, unless `write` is false.
  [keys.session(), write ? commenter() : session()],
  [keys.caseDetail(CASE_ID), detail],
  ...factFieldQueries(
    [
      attributeRow(1, "amount", "currency", { currency: "USD" }, { name: "Amount" }),
      attributeRow(2, "vendor", "text", {}, { name: "Vendor" }),
    ],
    [
      attributeRow(
        3,
        "category",
        "text",
        {},
        { name: "Category", owner_kind: "process", object_id: null, process_id: PROCESS_ID },
      ),
    ],
  ),
  [
    recordCases.infiniteListOptions({ record_id: RECORD, limit: 50 }).queryKey,
    {
      pages: [
        {
          items: [],
          next_cursor: null,
          total: openCases,
          rechecks: { any: openCases > 0, count: openCases },
          projects: [],
        },
      ],
      pageParams: [undefined],
    },
  ],
];

/** The case's heading facts and their Save bar, as the case page draws them from the cache. */
function HeadingFacts() {
  const detail = useSuspenseQuery(caseOptions(PROJECT_ID, CASE_ID)).data;
  const { cells, bar } = useFactCells(detail);
  return (
    <div className="flex flex-col gap-2">
      <Facts facts={cells("heading", detail.facts)} />
      {bar("heading")}
    </div>
  );
}

const sent: { path: string; body: Record<string, unknown> }[] = [];
const meta = {
  title: "Case/Facts",
  render: () => <HeadingFacts />,
  parameters: { queries: queries(factsCase()) },
  beforeEach: () => {
    sent.length = 0;
    return mockApi([
      [
        /POST .*\/set-fact\?dry_run=true$/,
        () =>
          json(
            200,
            preview(
              "Sentinel changing Category requires Budget review to reconfirm. Waiting on Sam Lee for Budget review.",
            ),
          ),
      ],
      [
        /POST .*\/set-fact$/,
        (_request, body) => {
          sent.push({ path: "set-fact", body });
          const after = factsCase();
          after.case.version += 1;
          after.facts = after.facts.map((f) =>
            f.slug === "category" ? { ...f, text: "Furniture" } : f,
          );
          return json(200, commandResult(after));
        },
      ],
      [
        /PATCH .*\/records\/[^/]+$/,
        (_request, body) => {
          sent.push({ path: "update-record", body });
          return json(200, recordRow(1, { id: RECORD }));
        },
      ],
    ]);
  },
  decorators: [
    (Story) => (
      <div className="@container max-w-3xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A value of the case's own is changed where it stands: its field opens in place, the line under
 * it says what the change reopens before it is sent, Enter sends `set-fact` with the case's version,
 * and the value changes once the server has answered, never before.
 */
export const ChangedInPlace: Story = {
  name: "Changed in place",
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Category: Equipment. Edit" }));
    const form = within(canvas.getByRole("form", { name: "Edit Category" }));
    const field = form.getByRole("textbox", { name: /^Category/ });
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.clear(field);
    await userEvent.type(field, "Furniture");
    await expect(
      await form.findByText(/Sentinel changing Category requires Budget review to reconfirm/),
    ).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(sent).toHaveLength(1));
    await expect(sent[0]).toMatchObject({
      path: "set-fact",
      body: { attribute: "category", value: "Furniture", expected_version: 7 },
    });
    await expect(
      await canvas.findByRole("button", { name: "Category: Furniture. Edit" }),
    ).toHaveFocus();
  },
};

/**
 * A value of the case's record is the record's: its changes collect while open cases use the
 * record, the bar under them says how many cases saving re-checks, and one Save sends them in one
 * `update-record`, each with what its field opened with as `expected`.
 */
export const RecordValuesSavedTogether: Story = {
  name: "Record values saved together",
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Vendor: Northwind. Edit" }));
    const vendor = canvas.getByRole("textbox", { name: /^Vendor/ });
    await waitFor(() => expect(vendor).toHaveFocus());
    await userEvent.clear(vendor);
    await userEvent.type(vendor, "Contoso");
    await expect(
      canvas.getByText("Saving re-checks the 2 open cases that use this record."),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Save 1 change" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await expect(sent[0]).toEqual({
      path: "update-record",
      body: {
        values: { vendor: "Contoso" },
        expected: { vendor: "Northwind" },
      },
    });
  },
};

/** Escape leaves the value as it was, sends nothing, and returns focus to it. */
export const LeftAsItWas: Story = {
  name: "Left as it was",
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Category: Equipment. Edit" }));
    await userEvent.type(canvas.getByRole("textbox", { name: /^Category/ }), " Ltd");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Category: Equipment. Edit" })).toHaveFocus(),
    );
    await expect(sent).toEqual([]);
  },
};

/**
 * A reader the engine offers no `set-fact` reads the case's own values as text; one who may not
 * write in the record's Project reads its values as text too.
 */
export const ReadOnly: Story = {
  name: "Read only",
  parameters: { queries: queries(factsCase(false), false) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Northwind")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /Edit$/ })).toBeNull();
  },
};

/** A value taken from a file says where it came from under it, muted, so no reader takes it for one typed (review B3). */
export const TakenFromAFile: Story = {
  name: "Taken from a file",
  parameters: {
    queries: queries(
      {
        ...factsCase(false),
        facts: factsCase(false).facts.map((f) =>
          f.slug === "amount" ? { ...f, source: "from the quote, accepted by Riley Requester" } : f,
        ),
      },
      false,
    ),
  },
  play: async ({ canvas }) => {
    const source = await canvas.findByText("from the quote, accepted by Riley Requester");
    await expect(source).toBeVisible();
    await expect(source).toHaveClass("text-muted-foreground");
  },
};

/**
 * A value the command refuses shows its problem at the field, and the problem clears as the value
 * changes, the dry run asked again for the new one (D-7).
 */
export const RefusedValueClearsAsChanged: Story = {
  name: "Refused value clears as changed",
  beforeEach: categoryRefused,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Category: Equipment. Edit" }));
    const form = within(canvas.getByRole("form", { name: "Edit Category" }));
    await refusedCategoryClears(form, form.getByRole("textbox", { name: /^Category/ }), () =>
      userEvent.keyboard("{Enter}"),
    );
  },
};
