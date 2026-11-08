import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { json } from "@/testing/fixtures";
import {
  caseRow,
  listQueries,
  mockApi,
  PROCESS_ID,
  PROJECT_ID,
  people,
  session,
  viewRow,
  wide,
} from "@/testing/stories";
import { PinnedViews } from "./pinned-views";

const shared = viewRow({
  id: "0190a000-0000-7000-8000-00000000e002",
  name: "Sentinel team overdue",
  is_shared: true,
  definition: {
    ...viewRow({ id: "x", name: "x" }).definition,
    filter: { field: "overdue", op: "is", value: true },
  },
});
const other = viewRow({
  id: "0190a000-0000-7000-8000-00000000e003",
  name: "Sentinel large",
  is_shared: true,
});
const tab = {
  id: "0190a000-0000-7000-8000-00000000d001",
  project_id: PROJECT_ID,
  view_id: shared.id,
  source: "process",
  process_id: PROCESS_ID,
  record_id: null,
  position: 0,
  created_at: "2026-10-15T09:00:00.000Z",
  updated_at: "2026-10-15T09:00:00.000Z",
  created_by_actor_id: shared.owner_actor_id,
};

const meta = {
  title: "Views/Pinned tabs",
  component: PinnedViews,
  parameters: { layout: "padded", queries: listQueries([shared, other]) },
  args: { project: { id: PROJECT_ID, slug: "purchasing" }, page: { process_id: PROCESS_ID } },
  beforeEach: () =>
    mockApi([
      [/GET .*\/view-tabs/, () => json(200, { items: [tab] })],
      [/POST .*\/view-tabs/, () => json(201, tab)],
      [
        /GET .*\/cases\?/,
        (request) => {
          const late = new URL(request.url).searchParams.get("overdue") === "true";
          return json(200, {
            items: late ? [caseRow(7)] : [caseRow(14), caseRow(13)],
            next_cursor: null,
            total: late ? 1 : 12,
            coverage: null,
            group_totals: null,
            sub_group_totals: null,
            group_keys: null,
            sub_group_keys: null,
            placements: null,
            column_values: null,
          });
        },
      ],
    ]),
} satisfies Meta<typeof PinnedViews>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The page's open cases first, then each pinned View's cases of the page, as Linear's pinned view
 * tabs; a tab shows the first cases and links to the whole list.
 */
export const Tabs: Story = {
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    const tabs = within(canvas.getByRole("tablist", { name: "Case views" }));
    await waitFor(() =>
      expect(tabs.getAllByRole("tab").map((b) => b.textContent)).toEqual([
        "Open cases",
        "Sentinel team overdue",
      ]),
    );
    await expect(tabs.getByRole("tab", { name: "Open cases" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(await canvas.findByRole("link", { name: "All 12 in Cases" })).toBeVisible();
    await userEvent.click(tabs.getByRole("tab", { name: "Sentinel team overdue" }));
    await expect(await canvas.findByRole("link", { name: "Open in Cases" })).toBeVisible();
    await expect(canvas.getByRole("list", { name: "Sentinel team overdue" }).children).toHaveLength(
      1,
    );
  },
};

const AMOUNT = "attribute:0190a000-0000-7000-8000-00000000a0a1";
const withAmount = viewRow({
  ...shared,
  definition: { ...shared.definition, columns: ["number", "open_requirements", AMOUNT] },
});

/**
 * A pinned View's attribute column shows each case's value, as the case list does, never an empty
 * "Value:" (clarity critique, lists).
 */
export const AttributeColumn: Story = {
  globals: wide,
  parameters: { queries: listQueries([withAmount, other]) },
  beforeEach: () =>
    mockApi([
      [/GET .*\/view-tabs/, () => json(200, { items: [tab] })],
      [
        /GET .*\/cases\?/,
        () =>
          json(200, {
            items: [caseRow(7)],
            next_cursor: null,
            total: 1,
            coverage: null,
            group_totals: null,
            sub_group_totals: null,
            group_keys: null,
            sub_group_keys: null,
            placements: null,
            column_values: { [caseRow(7).id]: { [AMOUNT]: "Sentinel 4,200.00 USD" } },
          }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const tabs = within(canvas.getByRole("tablist", { name: "Case views" }));
    await userEvent.click(await tabs.findByRole("tab", { name: "Sentinel team overdue" }));
    const list = await canvas.findByRole("list", { name: "Sentinel team overdue" });
    await expect(await within(list).findByText("Sentinel 4,200.00 USD")).toBeInTheDocument();
  },
};

/** Whoever may share a View pins another, or removes the tab shown, from one quiet menu. */
export const PinAndRemove: Story = {
  name: "Pin and remove",
  globals: wide,
  parameters: {
    queries: [
      ...listQueries([shared, other]),
      [
        keys.session(),
        session(people.ada, {
          organization: [],
          projects: { [PROJECT_ID]: ["project.read", "project.write"] },
        }),
      ],
    ],
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("tab", { name: "Sentinel team overdue" }));
    await userEvent.click(canvas.getByRole("button", { name: "Tabs" }));
    const menu = within(await screen.findByRole("menu"));
    await waitFor(() =>
      expect(menu.getByRole("menuitem", { name: "Sentinel large" })).toBeVisible(),
    );
    await expect(
      menu.getByRole("menuitem", { name: "Remove the tab Sentinel team overdue" }),
    ).toBeVisible();
  },
};

/**
 * The tabs are a tab list (WAI-ARIA Tabs, as the Case page's): the arrow keys move between them
 * and Enter shows the one focused, its panel listing its cases (quality sweep f-15).
 */
export const TabsMoveByArrowKeys: Story = {
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    const tabs = within(canvas.getByRole("tablist", { name: "Case views" }));
    const open = tabs.getByRole("tab", { name: "Open cases" });
    const overdue = await tabs.findByRole("tab", { name: "Sentinel team overdue" });
    open.focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(overdue).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(overdue).toHaveAttribute("aria-selected", "true");
    const panel = await canvas.findByRole("tabpanel", { name: "Sentinel team overdue" });
    await expect(
      (await within(panel).findByRole("list", { name: "Sentinel team overdue" })).children,
    ).toHaveLength(1);
    // Tab reaches the panel, which shows where focus is, as the Case page's panels do.
    await userEvent.tab();
    await expect(panel).toHaveFocus();
    await expect(getComputedStyle(panel).boxShadow).not.toBe("none");
  },
};
