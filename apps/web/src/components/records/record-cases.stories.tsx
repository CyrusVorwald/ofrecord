import type { CaseListItem } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { recordCases } from "@/lib/tables";
import {
  CASE_ID,
  caseQueries,
  caseRow,
  generator,
  grants,
  openRequirement,
  PROJECT_ID,
  purchasing,
  recordId,
} from "@/testing/stories";
import { RecordCases } from "./record-cases";

const id = recordId(1);
type Listed = { id: string; name: string; slug: string; total: number };
const listed = (project: { id: string; name: string; slug: string }, total: number): Listed => ({
  id: project.id,
  name: project.name,
  slug: project.slug,
  total,
});

/** The read as the server answers it: the rows by project, and each project with its count. */
const answer = (items: CaseListItem[], projects: Listed[], next_cursor: string | null = null) => [
  ...caseQueries(),
  [
    recordCases.infiniteListOptions({ record_id: id, limit: 50 }).queryKey,
    {
      pages: [{ items, next_cursor, total: items.length, projects }],
      pageParams: [undefined],
    },
  ],
];

const meta = {
  title: "Records/Record cases",
  component: RecordCases,
  args: { recordId: id, name: "Sentinel record name" },
  parameters: { queries: answer([], []) },
  decorators: [
    (Story) => (
      <div className="w-96 p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RecordCases>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A record no case is about or names. */
export const Empty: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Cases" })).toBeVisible();
    await expect(canvas.getByText("No cases you can see")).toBeVisible();
  },
};

/**
 * Cases of one project: each the case list's row, an ended one quieter, with no heading for the
 * project, and Show more while the server has more.
 */
export const OneProject: Story = {
  name: "One project",
  parameters: {
    queries: answer(
      [
        caseRow(5, {
          id: CASE_ID,
          summary: {
            active_stages: [{ id: "review", name: "Sentinel review" }],
            open_requirements: [openRequirement({ id: "budget", name: "Sentinel budget" })],
            overdue: false,
            following: false,
            may_remind: false,
          },
        }),
        caseRow(2, { final_state: "approved" }),
      ],
      [listed(purchasing(), 3)],
      "next",
    ),
  },
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Purchasing" }));
    await expect(list.getByRole("link", { name: /^Case 5/ })).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${CASE_ID}`,
    );
    await expect(list.getByText("Sentinel budget")).toBeVisible();
    await expect(list.getByRole("link", { name: /^Case 2/ })).toHaveAccessibleName(/Approved/);
    await expect(canvas.queryByRole("heading", { name: /Purchasing/ })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Show more" })).toBeVisible();
  },
};

const severalProjects = () =>
  answer(
    [
      caseRow(7, {
        project_id: grants.id,
        process_id: "0190a000-0000-7000-8000-0000000000b9",
        process_name: "Sentinel grant",
      }),
      caseRow(4, { project_id: PROJECT_ID }),
    ],
    [listed(grants, 1), listed(purchasing(), 1)],
  );

/**
 * A reader who may generate a package in one of the projects asks for one of its cases there, from
 * that project's menu (wave 7, RL-12): nothing is inserted above the list.
 */
export const AuditPackage: Story = {
  name: "Audit package for these cases",
  parameters: { queries: [...severalProjects(), [keys.session(), generator()]] },
  play: async ({ canvas, userEvent }) => {
    const menus = canvas.getAllByRole("button", { name: /^Actions for the cases in / });
    await expect(menus).toHaveLength(1);
    await userEvent.click(menus[0] as HTMLElement);
    const menu = await within(document.body).findByRole("menu");
    await expect(
      within(menu).getByRole("menuitem", { name: "Audit package for these cases" }),
    ).toBeInTheDocument();
  },
};

/** Cases of several projects, each project under its name and count, each case opening in its own. */
export const SeveralProjects: Story = {
  name: "Several projects",
  parameters: { queries: severalProjects() },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Sentinel grants 1" })).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Purchasing 1" })).toBeVisible();
    const inGrants = within(canvas.getByRole("list", { name: "Sentinel grants" }));
    await expect(inGrants.getByRole("link", { name: /^Case 7/ })).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/projects\/grants\/cases\//),
    );
    await expect(inGrants.getByText("Sentinel grant")).toBeVisible();
    const inPurchasing = within(canvas.getByRole("list", { name: "Purchasing" }));
    await expect(inPurchasing.getByRole("link", { name: /^Case 4/ })).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/projects\/purchasing\/cases\//),
    );
  },
};

/**
 * On a record's page a case titled by the record's own name leads with its process, and a long
 * "waiting on", in the engine's short form, wraps in the narrow column rather than being cut
 * (OBJ-X1, OR-1, CL-X1).
 */
export const TitledByTheRecord: Story = {
  name: "Titled by the record",
  parameters: {
    queries: answer(
      [
        caseRow(3, {
          title: "Sentinel record name",
          summary: {
            active_stages: [{ id: "review", name: "Sentinel review" }],
            open_requirements: [
              openRequirement({
                id: "approval",
                name: "Sentinel approval",
                waiting_on: "Sentinel waiting on Marisol Tan of Brindle Creek Food Pantry",
                waiting_on_short: "Sentinel Marisol Tan of Brindle Creek Food Pantry",
                due_text: "Due 9 November 2026",
                due_short: "9 Nov",
              }),
            ],
            overdue: false,
            following: false,
            may_remind: false,
          },
        }),
      ],
      [listed(purchasing(), 1)],
    ),
  },
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link", { name: /^Case 3/ });
    await expect(within(row).queryByText("Sentinel record name")).toBeNull();
    await expect(within(row).getByText("Sentinel purchase")).toBeVisible();
    // Whom it waits on, in the engine's short form, wraps in the narrow column rather than being cut.
    const who = within(row).getByText("Sentinel Marisol Tan of Brindle Creek Food Pantry");
    await expect(who).toBeVisible();
    await expect(who.scrollWidth).toBeLessThanOrEqual(who.clientWidth);
    await expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    await expect(within(row).getByText("9 Nov")).toBeVisible();
  },
};

/**
 * A Party's cases say how many, and open in the case list filtered by the Party, every state, as
 * Attio's related lists open their own (records-lists RL-15): one link for one project, else one
 * beside each project's heading.
 */
export const PartyInOneProject: Story = {
  name: "A party's cases, one project",
  args: { party: true },
  parameters: { queries: answer([caseRow(5), caseRow(2)], [listed(purchasing(), 2)]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Cases 2" })).toBeVisible();
    await expect(
      canvas.getByRole("link", { name: "Open in case list of Purchasing" }),
    ).toHaveAttribute("href", `/projects/purchasing/cases?view=all&party_record_id=${id}`);
  },
};

export const PartyInSeveralProjects: Story = {
  name: "A party's cases, several projects",
  args: { party: true },
  parameters: { queries: severalProjects() },
  play: async ({ canvas }) => {
    const links = canvas.getAllByRole("link", { name: /^Open in case list of / });
    await expect(links.map((l) => l.getAttribute("href"))).toEqual([
      `/projects/grants/cases?view=all&party_record_id=${id}`,
      `/projects/purchasing/cases?view=all&party_record_id=${id}`,
    ]);
  },
};
