import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { grants, purchasing, wide } from "@/testing/stories";
import { type FoundRecord, RecordResults } from "./record-results";

const purchasingProject = purchasing();

const record = (n: number, title: string, rest: Partial<FoundRecord> = {}): FoundRecord => ({
  id: `0190a000-0000-7000-8000-0000000003${String(n).padStart(2, "0")}`,
  title,
  object_id: "0190a000-0000-7000-8000-0000000000d9",
  object_slug: "party",
  object_name: "Party",
  project_id: null,
  ...rest,
});
const found = [
  record(1, "Juniper Ridge Food Bank"),
  record(2, "Juniper desks", {
    object_slug: "purchase-request",
    object_name: "Purchase request",
    project_id: grants.id,
  }),
];

const meta = {
  title: "Search/Record results",
  component: RecordResults,
  parameters: { layout: "fullscreen" },
  args: {
    q: "juniper",
    projects: [purchasingProject, grants],
    items: found,
    total: 2,
    error: null,
  },
} satisfies Meta<typeof RecordResults>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Each record found is a row of two lines, its name then its object and, for a project's record
 * where the reader sees several, its project; a Party opens under the first project.
 */
export const Results: Story = {
  globals: wide,
  play: async ({ canvas }) => {
    const [party, request] = canvas.getAllByRole("link");
    await expect(party).toHaveTextContent("Juniper Ridge Food BankParty");
    await expect(party).toHaveAttribute(
      "href",
      `/projects/purchasing/objects/party/records/${found[0]?.id}`,
    );
    await expect(request).toHaveTextContent("Purchase request · Sentinel grants");
    await expect(request).toHaveAttribute(
      "href",
      `/projects/grants/objects/purchase-request/records/${found[1]?.id}`,
    );
  },
};

/** More match than are shown: the page says so, and how to narrow it. */
export const OverTheLimit: Story = {
  name: "Over the limit",
  args: { total: 70 },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("The best 2 of 70 are shown. Add words to narrow the search."),
    ).toBeVisible();
  },
};

/** No record matches: the page says so for what was typed. */
export const NoMatch: Story = {
  name: "No match",
  args: { items: [], total: 0 },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "No records match juniper" })).toBeVisible();
  },
};

/** A reader in no project still sees the record the count names, and why it does not open (N8). */
export const NoProject: Story = {
  name: "No project to open it in",
  args: { projects: [], items: [found[0] as FoundRecord], total: 1 },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Juniper Ridge Food Bank")).toBeVisible();
    await expect(canvas.getByText(/you read none/)).toBeVisible();
    await expect(canvas.queryByRole("link")).toBeNull();
  },
};
