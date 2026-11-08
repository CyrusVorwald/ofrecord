import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { recordCases } from "@/lib/tables";
import { viewList } from "@/lib/views";
import { failure, json } from "@/testing/fixtures";
import {
  caseRow,
  grants,
  listQueries,
  mockApi,
  PROCESS_ID,
  PROJECT_ID,
  page,
  people,
  purchasing,
  type Route,
  recordId,
  session,
  settled,
  viewRow,
  wide,
} from "@/testing/stories";
import { PartyViews, PinnedViews } from "./pinned-views";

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

/** The page's tabs and their cases read, a pin answered by `pin`. */
const tabsApi = (pin: Route[1]) => () =>
  mockApi([
    [/GET .*\/view-tabs/, () => json(200, { items: [tab] })],
    [/POST .*\/view-tabs/, pin],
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
  ]);

const meta = {
  title: "Views/Pinned tabs",
  component: PinnedViews,
  parameters: { layout: "padded", queries: listQueries([shared, other]) },
  args: { project: { id: PROJECT_ID, slug: "purchasing" }, page: { process_id: PROCESS_ID } },
  beforeEach: tabsApi(() => json(201, tab)),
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

/** The reads of a page shown to whoever may share a View, and so pin one. */
const pinnerQueries = [
  ...listQueries([shared, other]),
  [
    keys.session(),
    session(people.ada, {
      organization: [],
      projects: { [PROJECT_ID]: ["project.read", "project.write"] },
    }),
  ],
];

/** Whoever may share a View pins another, or removes the tab shown, from one quiet menu. */
export const PinAndRemove: Story = {
  name: "Pin and remove",
  globals: wide,
  parameters: { queries: pinnerQueries },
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

/** A pin the server refuses says its sentence under the tabs (quality web-9b, C). */
export const PinRefused: Story = {
  globals: wide,
  parameters: { queries: pinnerQueries },
  beforeEach: tabsApi(() =>
    json(422, failure("refused", "Sentinel the view may not be pinned here.")),
  ),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("tab", { name: "Sentinel team overdue" });
    await userEvent.click(canvas.getByRole("button", { name: "Tabs" }));
    const menu = within(await screen.findByRole("menu"));
    await userEvent.click(await menu.findByRole("menuitem", { name: "Sentinel large" }));
    const section = canvas.getByRole("region", { name: "Cases" });
    await expect(await within(section).findByRole("alert")).toHaveTextContent(
      "Sentinel the view may not be pinned here.",
    );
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

const party = recordId(1);
/** A shared View of `project`, pinned on the Party's page as its tab at `position`. */
const pinnedOn = (project: { id: string }, n: number, name: string) => {
  const view = viewRow({
    id: `0190a000-0000-7000-8000-0000000e1${project.id.slice(-2)}${n}`,
    name,
    project_id: project.id,
    is_shared: true,
  });
  const pinned = {
    ...tab,
    id: `0190a000-0000-7000-8000-0000000d1${project.id.slice(-2)}${n}`,
    project_id: project.id,
    view_id: view.id,
    source: "record",
    process_id: null,
    record_id: party,
    position: n,
  };
  return { view, pinned };
};
const inPurchasing = [
  pinnedOn(purchasing(), 0, "Sentinel purchasing first"),
  pinnedOn(purchasing(), 1, "Sentinel purchasing second"),
];
const inGrants = [
  pinnedOn(grants, 0, "Sentinel grants first"),
  pinnedOn(grants, 1, "Sentinel grants second"),
];

const partyParameters = {
  queries: [
    ...listQueries(inPurchasing.map((p) => p.view)),
    [
      viewList(grants.id).queryKey,
      page(inGrants.map((p) => p.view)),
      { model: "view", scope: `project:${grants.id}` },
    ],
    [
      recordCases.infiniteListOptions({ record_id: party, limit: 50 }).queryKey,
      {
        pages: [
          {
            items: [],
            next_cursor: null,
            total: 2,
            projects: [
              { ...purchasing(), total: 1 },
              { ...grants, total: 1 },
            ].map(({ id, name, slug, total }) => ({ id, name, slug, total })),
          },
        ],
        pageParams: [undefined],
      },
    ],
  ],
};

/** The pins on the Party's page, by Project: none in Sentinel grants unless `inBoth`. */
const partyApi = (inBoth: boolean) => () =>
  mockApi([
    [
      /GET .*\/view-tabs/,
      (request) =>
        json(200, {
          items: (request.url.includes(grants.id) ? (inBoth ? inGrants : []) : inPurchasing).map(
            (p) => p.pinned,
          ),
        }),
    ],
    [
      /GET .*\/cases\?/,
      () =>
        json(200, {
          items: [],
          next_cursor: null,
          total: 0,
          coverage: null,
          group_totals: null,
          sub_group_totals: null,
          group_keys: null,
          sub_group_keys: null,
          placements: null,
          column_values: null,
        }),
    ],
  ]);

/**
 * On a Party's page with Views pinned in two Projects, the number keys open no tab: each Project's
 * tabs would bind 1 to 9, and the later would win (quality sweep f-16).
 */
export const PartyWithTwoProjectsBindsNoNumberKeys: StoryObj<typeof PartyViews> = {
  globals: wide,
  render: () => <PartyViews recordId={party} />,
  parameters: partyParameters,
  beforeEach: partyApi(true),
  play: async ({ canvas, userEvent }) => {
    // Each Project's tabs, first chosen; 2 then chooses neither's second.
    const chosen = async (name: string) =>
      expect(await canvas.findByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
    await chosen("Sentinel purchasing first");
    await chosen("Sentinel grants first");
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("2");
    await settled();
    await chosen("Sentinel purchasing first");
    await chosen("Sentinel grants first");
  },
};

/**
 * A Party with cases in two Projects but Views pinned in one keeps its number keys: only one tab
 * list shows, so nothing collides (quality sweep f-16).
 */
export const PartyWithPinsInOneProjectKeepsNumberKeys: StoryObj<typeof PartyViews> = {
  globals: wide,
  render: () => <PartyViews recordId={party} />,
  parameters: partyParameters,
  beforeEach: partyApi(false),
  play: async ({ canvas, userEvent }) => {
    const second = await canvas.findByRole("tab", { name: "Sentinel purchasing second" });
    await expect(canvas.getAllByRole("tablist")).toHaveLength(1);
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("2");
    await waitFor(() => expect(second).toHaveAttribute("aria-selected", "true"));
  },
};
