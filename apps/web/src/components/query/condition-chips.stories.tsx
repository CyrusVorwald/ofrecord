import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";
import type { ListField } from "@/lib/query-fields";
import {
  attributeRow,
  caseQueries,
  mockApi,
  pagedRecords,
  partyObject,
  people,
  recordRow,
  refused,
} from "@/testing/stories";
import { ConditionChips } from "./condition-chips";

const supplier: ListField = {
  key: "attribute:supplier",
  name: "Supplier",
  kind: "reference",
  many: false,
  attribute: attributeRow(9, "supplier", "record_reference", { object_id: partyObject.id }),
};
const reviewer: ListField = {
  key: "attribute:reviewer",
  name: "Reviewer",
  kind: "person",
  many: false,
};
const acme = recordRow(1, { object_id: partyObject.id, project_id: null, title: "Sentinel Acme" });

const meta = {
  title: "Filters/Condition chips",
  component: ConditionChips,
  parameters: { queries: caseQueries() },
  args: {
    tree: undefined,
    fieldOf: (key: string) => [supplier, reviewer].find((f) => f.key === key),
    onChange: fn(),
  },
  beforeEach: () => mockApi(pagedRecords([acme]).routes),
} satisfies Meta<typeof ConditionChips>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A reference's value reads by its record's name, never its id (F-02). */
export const NamesAReferenceValue: Story = {
  name: "Names a reference value",
  args: { tree: { field: supplier.key, op: "any_of", value: [acme.id] } },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole("button", { name: "Supplier is Sentinel Acme" }),
    ).toBeVisible();
    await expect(canvas.queryByText(acme.id, { exact: false })).toBeNull();
  },
};

/** A person by their name, with no label from the caller, as on a records list (F-02). */
export const NamesAPersonOnARecordsList: Story = {
  name: "Names a person on a records list",
  args: { tree: { field: reviewer.key, op: "any_of", value: [people.sam.id] } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "Reviewer is Sam Lee" })).toBeVisible();
  },
};

/** A record the reader cannot see, or that is not an id at all, is "Another record". */
export const SaysAnotherRecordWhenHidden: Story = {
  name: "Says another record when hidden",
  args: {
    tree: {
      and: [
        { field: supplier.key, op: "any_of", value: ["0190a000-0000-7000-8000-00000000ffff"] },
        { field: reviewer.key, op: "is_empty" },
      ],
    },
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole("button", { name: "Supplier is Another record" }),
    ).toBeVisible();
  },
};

/** A read that failed says so: "Another record" means hidden. */
export const SaysNotLoadedWhenTheReadFails: Story = {
  name: "Says not loaded when the read fails",
  args: { tree: { field: supplier.key, op: "any_of", value: [acme.id] } },
  beforeEach: () => mockApi([refused(/POST .*\/records\/by-ids/)]),
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole(
        "button",
        { name: "Supplier is Name not loaded" },
        { timeout: 20_000 },
      ),
    ).toBeVisible();
  },
};

/** Guard: "me" is words already, before any name is read. */
export const SaysMe: Story = {
  name: "Says me",
  args: { tree: { field: reviewer.key, op: "any_of", value: ["me"] } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Reviewer is me" })).toBeVisible();
  },
};

/** A "not" of one condition is named by that condition turned over, not "None of 1 condition". */
export const NamesANotOfOneCondition: Story = {
  name: "Names a not of one condition",
  args: {
    tree: {
      and: [
        { not: { field: reviewer.key, op: "any_of", value: [people.sam.id] } },
        { not: { field: "updated", op: "before", value: "2026-10-05T00:00:00.000Z" } },
      ],
    },
    fieldOf: (key: string) =>
      [
        supplier,
        reviewer,
        { key: "updated", name: "Last change", kind: "instant" as const, many: false },
      ].find((f) => f.key === key),
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Reviewer is not Sam Lee")).toBeVisible();
    await expect(canvas.getByText("Last change on or after 5 Oct")).toBeVisible();
    await expect(canvas.queryByText(/None of/)).toBeNull();
  },
};

/** A group's chip cut in a narrow row shows its words whole in a tooltip on hover (quality web-19, 5). */
export const CutGroupNamesItsWords: Story = {
  name: "A cut group names its words",
  args: {
    tree: {
      or: [
        { field: reviewer.key, op: "is_empty" },
        { field: reviewer.key, op: "any_of", value: [people.sam.id] },
      ],
    },
    onAdvanced: fn(),
  },
  decorators: [
    (Story) => (
      <div className="flex w-24">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole("button", { name: /^Any of 2 conditions/ });
    await userEvent.hover(trigger);
    await waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-content"]')).toHaveTextContent(
        "Any of 2 conditions",
      ),
    );
  },
};
