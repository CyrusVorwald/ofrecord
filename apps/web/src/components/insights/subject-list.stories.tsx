import type { Meta, StoryObj } from "@storybook/react-vite";
import { Link } from "@tanstack/react-router";
import { expect, fn, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import type { ListField } from "@/lib/query-fields";
import { type SubjectSearch, subjectInput } from "@/lib/subject-search";
import { json } from "@/testing/fixtures";
import { expectRows } from "@/testing/rows";
import { held, mockApi, PROJECT_ID, phone, purchasing, wide, withShell } from "@/testing/stories";
import { rowClasses, SubjectListPage, useSubjectList } from "./subject-list";
import { RequirementRow } from "./subject-rows";

type Item = Output<"list-requirements">["items"][number];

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

const fields: ListField[] = [
  {
    key: "timeliness",
    name: "Timeliness",
    kind: "choice",
    many: false,
    options: [{ id: "overdue", label: "Overdue" }],
  },
];

/** The Requirements list as its route lays it out, its rows the list's own. */
function Page({ search, onFilter }: { search: SubjectSearch; onFilter: () => void }) {
  const query = useSubjectList("list-requirements", PROJECT_ID, search);
  return (
    <SubjectListPage<Item>
      project={purchasing()}
      title="Steps"
      noun={["step", "steps"]}
      query={query}
      search={search}
      fields={fields}
      onFilter={onFilter}
      row={(r) => ({
        label: `${r.requirement_name} on Case ${r.case_number}`,
        href: `/cases/${r.case_id}`,
        link: (props) => (
          <Link to="/" {...props} className={rowClasses}>
            <RequirementRow requirement={r} />
          </Link>
        ),
      })}
    />
  );
}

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

const meta = {
  title: "Insights/Subject list",
  component: Page,
  args: { search: {}, onFilter: fn() },
  parameters: { layout: "fullscreen", queries: [queryOf({})] },
  decorators: [withShell],
} satisfies Meta<typeof Page>;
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
