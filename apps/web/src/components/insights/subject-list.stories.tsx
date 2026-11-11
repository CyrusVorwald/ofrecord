import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { type SubjectSearch, subjectInput } from "@/lib/subject-search";
import { json } from "@/testing/fixtures";
import { expectRows } from "@/testing/rows";
import {
  GRANT_ID,
  held,
  mockApi,
  PROJECT_ID,
  page as pageOf,
  people,
  phone,
  processListItem,
  processVersion,
  purchaseDefinition,
  purchasing,
  settled,
  wide,
  withShell,
} from "@/testing/stories";
import { DecisionsList } from "./decisions-list";
import { RequirementsList } from "./requirements-list";

type Item = Output<"list-requirements">["items"][number];
type Decision = Output<"list-decisions">["items"][number];

const item = (n: number, fields: Partial<Item> = {}): Item => ({
  id: `0190a000-0000-7000-8000-0000000d0${String(n).padStart(3, "0")}`,
  case_id: `0190a000-0000-7000-8000-0000000c0${String(n).padStart(3, "0")}`,
  case_number: n,
  case_title: `Sentinel case ${n}`,
  requirement_id: "budget",
  requirement_name: "Sentinel budget review",
  kind: "review",
  status: "open",
  opened_at: "2026-10-01T09:00:00.000Z",
  due_at: "2026-10-03T09:00:00.000Z",
  closed_at: null,
  timeliness: "overdue",
  waiting_on_short: "Sentinel Finance role",
  waiting_on: "sentinel waiting on anyone with the Finance role",
  no_one_able: false,
  no_one_able_reason: null,
  ...fields,
});

const items = [
  item(12),
  item(14, { timeliness: "due_within_week", waiting_on_short: "You" }),
  item(3, {
    requirement_name: "Sentinel legal review",
    status: "satisfied",
    timeliness: "on_time",
    closed_at: "2026-10-02T09:00:00.000Z",
    waiting_on_short: null,
    waiting_on: null,
  }),
  // No one can act on it: its mark, and why, for whoever manages assignments (CL-1).
  item(8, {
    requirement_name: "Sentinel site visit",
    timeliness: "no_due",
    due_at: null,
    waiting_on_short: "No one",
    waiting_on: "no one is currently able to act on this",
    no_one_able: true,
    no_one_able_reason: "No one holds the Sentinel officer role.",
  }),
];

const page = (search: SubjectSearch) => ({
  pages: [
    {
      items,
      next_cursor: null,
      total: items.length,
      filter_words: search.filter ? "Sentinel timeliness is overdue" : null,
      coverage: { note: "Sentinel counted over 3 requirements you can read now." },
    },
  ],
  pageParams: [undefined],
});

const queryOf = (search: SubjectSearch) => [
  keys.subjectList(PROJECT_ID, "list-requirements", subjectInput(PROJECT_ID, search)),
  page(search),
];

/** The Project's processes, each read for its requirements' names when the Filter needs them. */
const processesApi = () =>
  mockApi([[/GET .*\/processes(\?|\/)/, () => json(200, pageOf([processListItem()]))]]);

const meta = {
  title: "Insights/Subject list",
  component: RequirementsList,
  args: { project: purchasing(), search: {}, onFilter: fn() },
  parameters: { layout: "fullscreen", queries: [queryOf({})] },
  beforeEach: processesApi,
  decorators: [withShell],
} satisfies Meta<typeof RequirementsList>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The requirement leads its row, with its status, whom it waits on, and the overdue mark; its case
 * follows at the end. j moves through the rows from the moment they show (CL-2, CL-6).
 */
export const Requirements: Story = {
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    const rows = canvas.getAllByRole("link", { name: /Sentinel case/ });
    await expect(rows).toHaveLength(4);
    // A screen reader hears whom it waits on in full, and why no one can act (CL-6, CL-1).
    await expect(rows[0]).toHaveAccessibleName(
      /Sentinel budget review.*sentinel waiting on anyone with the Finance role/,
    );
    const stuck = rows[3] as HTMLElement;
    await expect(within(stuck).getByText("No one can act")).toBeVisible();
    await expect(stuck).toHaveAccessibleName(
      /no one is currently able to act on this, No one holds the Sentinel officer role/,
    );
    const first = rows[0] as HTMLElement;
    // Each row opens its case on the requirement, at the route's own address.
    await expect(first).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${items[0]?.case_id}?requirement=budget`,
    );
    await expect(within(first).getByText("Overdue")).toBeVisible();
    await expect(first).toHaveTextContent(/Sentinel budget review.*Open · Sentinel Finance role/);
    await expect(rows[2]).toHaveTextContent(/Satisfied · Decided on time · closed/);
    await userEvent.keyboard("j");
    await expect(first).toHaveFocus();
    await userEvent.keyboard("j");
    await expect(rows[1]).toHaveFocus();
  },
};

/** A filter shows as a chip beside the Filter menu, said in the server's words, with Clear filters. */
export const Filtered: Story = {
  globals: wide,
  args: { search: { filter: { field: "timeliness", op: "any_of", value: ["overdue"] } } },
  parameters: {
    queries: [queryOf({ filter: { field: "timeliness", op: "any_of", value: ["overdue"] } })],
  },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByText("Sentinel timeliness is overdue")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear filters" }));
    await expect(args.onFilter).toHaveBeenCalledWith(undefined);
  },
};

/** On a phone each row is the requirement, then what it stands at, then its case, with no scrolling sideways. */
export const RequirementsOnAPhone: Story = {
  name: "Requirements, phone",
  globals: phone,
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("link", { name: /Sentinel case/ })).toHaveLength(4);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/** Each row keeps the row standard (VS-1, VS-2): 44 px and its title 13 px at 500, 16 px on a phone. */
export const RowStandardWide: Story = {
  name: "Row standard, wide",
  globals: wide,
  play: async ({ canvas }) => {
    await expectRows(canvas.getAllByRole("link", { name: /Sentinel case/ }));
  },
};
export const RowStandardPhone: Story = {
  name: "Row standard, phone",
  globals: phone,
  play: async ({ canvas }) => {
    await expectRows(canvas.getAllByRole("link", { name: /Sentinel case/ }));
  },
};

/**
 * While the list's first read is out, its bar says what it reads, under the header, the filter bar
 * and the crumbs, not "Loading the page" (quality sweep f-26).
 */
export const LoadingNamesTheList: Story = {
  globals: wide,
  parameters: { queries: [] },
  beforeEach: () => mockApi([[/GET .*\/requirements/, held(() => json(200, {}))]]),
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole("progressbar", { name: "Loading the steps" }),
    ).toBeInTheDocument();
    await expect(canvas.queryByRole("progressbar", { name: "Loading the page" })).toBeNull();
  },
};

const decision = (n: number, fields: Partial<Decision> = {}): Decision => ({
  id: `0190a000-0000-7000-8000-0000000e0${String(n).padStart(3, "0")}`,
  case_id: `0190a000-0000-7000-8000-0000000c0${String(n).padStart(3, "0")}`,
  case_number: n,
  case_title: `Sentinel case ${n}`,
  requirement_id: "budget",
  requirement_name: "Sentinel budget review",
  outcome: "Approve",
  effect: "satisfies",
  decided_by: { id: people.sam.id, name: people.sam.name },
  on_behalf_of: null,
  decided_at: "2026-10-02T09:00:00.000Z",
  channel: "web",
  how_identified: "signed_in",
  evidence_named: 2,
  evidence_opened: 1,
  draft: null,
  ...fields,
});

/**
 * The Decisions list as its route draws it: each decision with how it was made, a draft edited
 * before it was sent, an agent's, and its case at the end; each opens its case on the requirement.
 */
export const Decisions: StoryObj<typeof DecisionsList> = {
  render: (args) => <DecisionsList {...args} />,
  globals: wide,
  parameters: {
    queries: [
      [
        keys.subjectList(PROJECT_ID, "list-decisions", subjectInput(PROJECT_ID, {})),
        {
          pages: [
            {
              items: [
                decision(21, { draft: "sent_edited" }),
                decision(22, { how_identified: "agent", outcome: "Return" }),
              ],
              next_cursor: null,
              total: 2,
              filter_words: null,
              coverage: { note: "Sentinel counted over 2 decisions you can read now." },
            },
          ],
          pageParams: [undefined],
        },
      ],
    ],
  },
  play: async ({ canvas }) => {
    const rows = canvas.getAllByRole("link", { name: /Sentinel case/ });
    await expect(rows).toHaveLength(2);
    await expect(rows[0]).toHaveTextContent(/Approve by Sam Lee.*draft edited/);
    await expect(rows[1]).toHaveTextContent(/Return by Sam Lee.*by an agent/);
    await expect(rows[1]).toHaveAttribute(
      "href",
      "/projects/purchasing/cases/0190a000-0000-7000-8000-0000000c0022?requirement=budget",
    );
  },
};

/** What the K-8 story's mock API was asked: the process list, and each process's definition. */
const processReads = { list: 0, each: [] as string[] };

/**
 * The page reads no process's definition on open: the Filter menu's requirement and process values
 * are read once the Filter control is pointed at (quality web-10, K-8).
 */
export const OpensWithNoProcessReads: Story = {
  globals: wide,
  beforeEach: () => {
    processReads.list = 0;
    processReads.each = [];
    const grant = processListItem({ id: GRANT_ID, name: "Sentinel grant" });
    mockApi([
      [
        /GET .*\/processes\?/,
        () => {
          processReads.list += 1;
          return json(200, pageOf([processListItem(), grant]));
        },
      ],
      [
        /GET .*\/processes\/[^/?]+$/,
        (request) => {
          const id = new URL(request.url).pathname.split("/").at(-1) ?? "";
          processReads.each.push(id);
          return json(200, {
            process: id === GRANT_ID ? grant : processListItem(),
            current_version: processVersion(2, { definition: purchaseDefinition }),
            intake_form: null,
            object_attributes: [],
          });
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getAllByRole("link", { name: /Sentinel case/ })).toHaveLength(4);
    await settled();
    await expect(processReads).toEqual({ list: 0, each: [] });
    await userEvent.hover(canvas.getByRole("combobox", { name: "Filter" }));
    await waitFor(() => expect(processReads.each).toHaveLength(2));
    await expect(processReads.list).toBe(1);
  },
};
