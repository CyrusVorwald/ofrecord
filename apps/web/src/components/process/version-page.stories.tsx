import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { ProjectPage } from "@/components/shell/page-header";
import { keys } from "@/lib/keys";
import { cases, processList, versionList } from "@/lib/tables";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  caseRow,
  commandApi,
  PROCESS_ID,
  PROJECT_ID,
  people,
  preview,
  processListItem,
  processVersion,
  purchaseDefinition,
  purchaseSentences,
  purchasing,
  sent,
  session,
  storyCase,
  versionId,
} from "@/testing/stories";
import { useProcessCrumbs, VersionPage } from "./process-page";

const page = <T,>(items: T[]) => ({ items, next_cursor: null });
const older = processVersion(1, {
  definition: purchaseDefinition,
  sentences: purchaseSentences,
  verification_report: {
    findings: [{ code: "x", level: "warning", message: "Sentinel a finding as it was saved." }],
    blocking: false,
  },
  open_cases: 4,
});

const meta = {
  title: "Process/Version page",
  component: VersionPage,
  args: { project: purchasing(), slug: "purchase-request", number: 1 },
  parameters: {
    layout: "fullscreen",
    queries: [
      ...caseQueries(),
      [processList(PROJECT_ID).queryKey, page([processListItem()])],
      [versionList(PROJECT_ID, PROCESS_ID).queryKey, page([processVersion(2), older])],
    ],
  },
  decorators: [
    (Story) => (
      <SidebarProvider>
        <div className="flex w-full flex-col">
          <Story />
        </div>
      </SidebarProvider>
    ),
  ],
} satisfies Meta<typeof VersionPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * An older version, read-only, with its report as saved, its open cases, its definition in the
 * sentences it was saved with, and, where it changed nothing, a line that says so.
 */
export const Older: Story = {
  play: async ({ canvas }) => {
    const version = within(canvas.getByRole("region", { name: "Version 1" }));
    await expect(version.getByText("Sentinel a finding as it was saved.")).toBeVisible();
    await expect(version.getByRole("region", { name: "What changed" })).toHaveTextContent(
      "No changes",
    );
    await expect(version.getAllByRole("definition")[2]).toHaveTextContent("4");
    await expect(version.getByText(purchaseSentences.requirements.budget)).toBeVisible();
    for (const name of ["Purchase request", "Current version: 2"]) {
      await expect(canvas.getByRole("link", { name })).toHaveAttribute(
        "href",
        "/projects/purchasing/processes/purchase-request",
      );
    }
  },
};

/** A number no version has, or a slug no process has: the header stays and says so. */
export const NotFound: Story = {
  render: function NotFoundPage() {
    return (
      <ProjectPage crumbs={useProcessCrumbs(purchasing())} missing="This version does not exist" />
    );
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("This version does not exist")).toBeVisible();
    await expect(canvas.getByRole("navigation", { name: "breadcrumb" })).toHaveTextContent(
      "Purchasing",
    );
  },
};

/** The open cases on version 1, as the section reads them, `rows` of them. */
const openCases = (rows: number[]) =>
  [
    cases.infiniteListOptions({
      project_id: PROJECT_ID,
      process_id: PROCESS_ID,
      process_version_id: versionId(1),
      final_state: "active",
      limit: 50,
    }).queryKey,
    {
      pages: [
        {
          items: rows.map((n) => caseRow(n, { process_version_id: versionId(1) })),
          next_cursor: null,
          total: rows.length,
          group_totals: null,
        },
      ],
      pageParams: [undefined],
    },
  ] as const;
/** A reader who may change a case's route in the story's project. */
const router = [
  keys.session(),
  session(people.ada, {
    organization: [],
    projects: { [PROJECT_ID]: ["project.read", "project.route"] },
  }),
] as const;
/** Each dry run confirms the move of the case its path names. */
const moving = (request: Request) => {
  const n = new URL(request.url).pathname.match(/cases\/[^/]*c0(\d+)\//)?.[1];
  return json(200, preview(`Sentinel moving Case ${Number(n)} to version 2.`));
};
const api = (answer?: () => Response | Promise<Response>) => commandApi(moving, answer);
const migrating = (rows: number[]) => ({
  parameters: { queries: [...meta.parameters.queries, router, openCases(rows)] },
});

/**
 * To a reader who may route, each open case on the earlier version by its number and title, a link
 * to it, with its own button to move it to the current version.
 */
export const OpenCasesToMigrate: Story = {
  name: "Open cases to migrate",
  ...migrating([4, 5]),
  beforeEach: api(),
  play: async ({ canvas }) => {
    const section = within(canvas.getByRole("region", { name: "Open cases" }));
    await expect(
      section.getByRole("link", { name: /^Case 4 Sentinel case title 4/ }),
    ).toHaveAttribute("href", "/projects/purchasing/cases/0190a000-0000-7000-8000-0000000c0004");
    await expect(section.getAllByRole("button", { name: "Migrate to version 2" })).toHaveLength(2);
    await expect(sent).toEqual([]);
  },
};

/** A row's button opens its form in place, asks for its confirmation, and puts focus on the act. */
export const RowOpen: Story = {
  name: "A row open",
  ...migrating([4, 5]),
  beforeEach: api(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getAllByRole("button", { name: "Migrate to version 2" })[0] as HTMLElement,
    );
    const form = within(canvas.getByRole("group", { name: "Migrate Case 4" }));
    const act = form.getByRole("button", { name: "Migrate Case 4" });
    await waitFor(() => expect(act).toHaveFocus());
    await waitFor(() =>
      expect(act).toHaveAccessibleDescription("Sentinel moving Case 4 to version 2."),
    );
    await expect(sent[0]).toMatchObject({ process_version_id: versionId(2) });
    await expect(canvas.getAllByRole("button", { name: "Migrate to version 2" })).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(canvas.getAllByRole("button", { name: "Migrate to version 2" })[0]).toHaveFocus(),
    );
  },
};

/** The engine's refusal shows under the act, without a reference, and the row stays. */
export const Refused: Story = {
  ...migrating([4]),
  beforeEach: api(() =>
    json(
      422,
      failure("refused", "Sentinel this case already runs under version 2 or later.", {
        refusal: {
          code: "not-newer",
          message: "Sentinel this case already runs under version 2 or later.",
        },
      }),
    ),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Migrate to version 2" }));
    const act = canvas.getByRole("button", { name: "Migrate Case 4" });
    await waitFor(() => expect(act).not.toHaveAccessibleDescription(""));
    await userEvent.click(act);
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent(
      "Sentinel this case already runs under version 2 or later.",
    );
    await expect(alert).not.toHaveTextContent("Reference");
    await expect(canvas.getByRole("link", { name: /^Case 4/ })).toBeVisible();
  },
};

/** One of two cases moved: it leaves, and focus goes to the next row's button. */
export const OneOfTwoMoved: Story = {
  name: "One of two moved",
  ...migrating([4, 5]),
  beforeEach: api(() => json(200, commandResult(storyCase({ process_version_number: 2 })))),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getAllByRole("button", { name: "Migrate to version 2" })[0] as HTMLElement,
    );
    const act = canvas.getByRole("button", { name: "Migrate Case 4" });
    await waitFor(() => expect(act).not.toHaveAccessibleDescription(""));
    await userEvent.click(act);
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Migrate to version 2" })).toHaveFocus(),
    );
    await expect(canvas.queryByRole("link", { name: /^Case 4/ })).toBeNull();
    await expect(canvas.getByRole("link", { name: /^Case 5/ })).toBeVisible();
  },
};

/**
 * The last case moved: it leaves, the section stays and says so with focus on its name, and what
 * changed is announced.
 */
export const EmptyAfterMigration: Story = {
  name: "Empty after migration",
  ...migrating([4]),
  beforeEach: api(() => {
    const result = commandResult(storyCase({ process_version_number: 2 }));
    return json(200, {
      ...result,
      difference: { ...result.difference, sentences: ["Sentinel Security review was added."] },
    });
  }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Migrate to version 2" }));
    const act = canvas.getByRole("button", { name: "Migrate Case 4" });
    await waitFor(() => expect(act).not.toHaveAccessibleDescription(""));
    await userEvent.click(act);
    await waitFor(() =>
      expect(canvas.getByRole("heading", { level: 3, name: "Open cases" })).toHaveFocus(),
    );
    await expect(canvas.queryByRole("link", { name: /^Case 4/ })).toBeNull();
    await expect(canvas.getByText("No open cases")).toBeVisible();
    await expect(
      within(canvas.getByRole("region", { name: "Open cases" })).getByRole("status"),
    ).toHaveTextContent("Sentinel Security review was added.");
  },
};

/** A reader who may not route sees the count and no list. */
export const OpenCasesHidden: Story = {
  name: "Open cases hidden",
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("region", { name: "Open cases" })).toBeNull();
  },
};
