import type { CaseListItem } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { ProjectPage, useDefinitionCrumbs } from "@/components/shell/page-header";
import { keys } from "@/lib/keys";
import { cases, processList, versionList } from "@/lib/tables";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  caseRow,
  commandApi,
  definitionManager,
  keepDraft,
  mockApi,
  PROCESS_ID,
  PROJECT_ID,
  page,
  people,
  preview,
  processListItem,
  processVersion,
  purchaseDefinition,
  purchaseSentences,
  purchasing,
  type Route,
  sent,
  session,
  storyCase,
  versionId,
  withShell,
} from "@/testing/stories";
import { VersionPage } from "./process-page";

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
  decorators: [withShell],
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
    await expect(version.getAllByRole("definition")[2]).toHaveTextContent(/^4$/);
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
      <ProjectPage
        crumbs={useDefinitionCrumbs(purchasing())}
        missing="This process or version does not exist"
      />
    );
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("This process or version does not exist")).toBeVisible();
    await expect(canvas.getByRole("navigation", { name: "breadcrumb" })).toHaveTextContent(
      "Purchasing",
    );
  },
};

/** The open cases on version 1, as the section reads them, `rows` of them. */
const openCases = (rows: number[], fields: Partial<CaseListItem> = {}) =>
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
          items: rows.map((n) => caseRow(n, { process_version_id: versionId(1), ...fields })),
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
const migrating = (rows: number[], fields?: Partial<CaseListItem>) => ({
  parameters: { queries: [...meta.parameters.queries, router, openCases(rows, fields)] },
});
/** An open case as a real one reads: a title, and a requirement with whom it waits on. */
const waitingOnFinance: Partial<CaseListItem> = {
  title: "Office chairs",
  summary: {
    active_stages: [],
    overdue: false,
    following: false,
    open_requirements: [
      {
        id: "look",
        name: "Look",
        due_at: null,
        due_text: null,
        due_short: null,
        overdue: false,
        waiting_on_actor_ids: [],
        waiting_on_role: "Finance",
        waiting_on_you: false,
        waiting_on: "waiting on anyone with the Finance role",
        waiting_on_short: "Finance role",
        no_one_able: false,
        no_one_able_reason: null,
      },
    ],
  },
};
/**
 * A row's requirement inside the row's box and clear of its time, whole: whom it waits on wraps
 * onto a second line rather than being cut (wave 7, product principle 1).
 */
const requirementWhole = async (item: HTMLElement) => {
  const requirement = within(item).getByText("Look").parentElement as HTMLElement;
  const box = requirement.getBoundingClientRect();
  const link = item.querySelector("a") as HTMLElement;
  const row = link.getBoundingClientRect();
  const time = (item.querySelector("time") as HTMLElement).getBoundingClientRect();
  await expect(box.height).toBeLessThanOrEqual(48);
  await expect(link.scrollWidth).toBeLessThanOrEqual(link.clientWidth);
  await expect(box.bottom).toBeLessThanOrEqual(row.bottom);
  await expect(box.right).toBeLessThanOrEqual(row.right);
  await expect(box.right <= time.left || box.top >= time.bottom).toBe(true);
};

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

/** A row's button opens its form in a dialog, asks for its confirmation, and puts focus on the act. */
export const RowOpen: Story = {
  name: "A row open",
  ...migrating([4, 5]),
  beforeEach: api(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getAllByRole("button", { name: "Migrate to version 2" })[0] as HTMLElement,
    );
    const form = within(await screen.findByRole("dialog", { name: "Migrate Case 4" }));
    const act = form.getByRole("button", { name: "Migrate Case 4" });
    await waitFor(() => expect(act).toHaveFocus());
    await waitFor(() =>
      expect(act).toHaveAccessibleDescription("Sentinel moving Case 4 to version 2."),
    );
    await expect(sent[0]).toMatchObject({ process_version_id: versionId(2) });
    // The row's button stays where it was, under the dialog.
    await expect(
      canvas.getAllByRole("button", { name: "Migrate to version 2", hidden: true }),
    ).toHaveLength(2);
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
    const act = await screen.findByRole("button", { name: "Migrate Case 4" });
    await waitFor(() => expect(act).not.toHaveAccessibleDescription(""));
    await userEvent.click(act);
    const alert = await screen.findByRole("alert");
    await expect(alert).toHaveTextContent(
      "Sentinel this case already runs under version 2 or later.",
    );
    await expect(alert).not.toHaveTextContent("Reference");
    await expect(canvas.getByRole("link", { name: /^Case 4/, hidden: true })).toBeVisible();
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
    const act = await screen.findByRole("button", { name: "Migrate Case 4" });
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
    const act = await screen.findByRole("button", { name: "Migrate Case 4" });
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

/** At 1440 px a row beside its button keeps its requirement whole, on a line of its own. */
export const OpenCasesBesideTheButton: Story = {
  name: "Open cases beside the button",
  globals: { viewport: { value: "desktop" } },
  ...migrating([4], waitingOnFinance),
  beforeEach: api(),
  play: async ({ canvas }) => {
    const item = within(canvas.getByRole("region", { name: "Open cases" })).getByRole("listitem");
    await requirementWhole(item);
    await expect(item.getBoundingClientRect().height).toBeLessThan(80);
  },
};

/**
 * On a phone the button says only "Migrate", so the title has room, and the requirement shows
 * whole, or ends in an ellipsis where it cannot.
 */
export const OpenCasesOnAPhone: Story = {
  name: "Open cases on a phone",
  globals: { viewport: { value: "phone" } },
  ...migrating([4, 5], waitingOnFinance),
  beforeEach: api(),
  play: async ({ canvas }) => {
    const items = within(canvas.getByRole("region", { name: "Open cases" })).getAllByRole(
      "listitem",
    );
    for (const item of items) {
      const title = within(item).getByText("Office chairs");
      await expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
      await requirementWhole(item);
      const button = within(item).getByRole("button", { name: "Migrate to version 2" });
      // "Migrate" alone shows; the rest of the name is for a screen reader.
      await expect(button.getBoundingClientRect().width).toBeLessThan(100);
      await expect(button.getBoundingClientRect().top).toBeLessThan(
        title.getBoundingClientRect().bottom,
      );
    }
  },
};

/** A reader who may not route sees the count and no list. */
export const OpenCasesHidden: Story = {
  name: "Open cases hidden",
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("region", { name: "Open cases" })).toBeNull();
  },
};

/** What a comparison answers: its sentences, which the page lists. */
const compared = (): Route => [
  /^GET .*\/processes\/[^/]+\/compare\?/,
  () => json(200, { changes: ["Sentinel Legal review now applies from 10,000."] }),
];

/** The reader manages the project's definitions, so may restore a version. */
const asManager = {
  queries: [
    ...meta.parameters.queries,
    [keys.session(), definitionManager()] as [readonly unknown[], unknown],
  ],
};

/**
 * Compare with (AU-3), as Snowflake compares with the current version: the current one chosen first
 * for an earlier version, and what going from the older to the newer changes.
 */
export const Compare: Story = {
  beforeEach: () => mockApi([compared()]),
  play: async ({ canvas }) => {
    const compare = within(canvas.getByRole("region", { name: "Compare" }));
    await expect(compare.getByRole("combobox", { name: "Compare with" })).toHaveDisplayValue(
      "Version 2 (current)",
    );
    await expect(compare.getByText("From version 1 to version 2")).toBeVisible();
    await expect(
      await compare.findByText("Sentinel Legal review now applies from 10,000."),
    ).toBeVisible();
  },
};

/** An earlier version offers Edit from this version to one who may save the next (AU-3). */
export const EditFromThisVersion: Story = {
  parameters: asManager,
  beforeEach: () => mockApi([compared()]),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Edit from this version" })).toBeVisible();
  },
};

/**
 * With a draft kept, Edit from this version asks first, in place, as Attio warns that the draft will
 * be replaced; Cancel has focus.
 */
export const ReplaceDraft: Story = {
  parameters: asManager,
  beforeEach: () => {
    mockApi([compared()]);
    keepDraft({ process_id: PROCESS_ID }, purchaseDefinition, versionId(2));
  },
  play: async ({ canvas, userEvent }) => {
    await waitFor(async () =>
      expect(canvas.getByRole("button", { name: "Edit from this version" })).toBeEnabled(),
    );
    // The kept draft is read before the press asks.
    await new Promise((resolve) => setTimeout(resolve, 200));
    await userEvent.click(canvas.getByRole("button", { name: "Edit from this version" }));
    // Asked in a dialog over the page, Cancel focused.
    const asked = await within(document.body).findByRole("alertdialog", {
      name: "Replace your draft?",
    });
    await expect(asked).toHaveAccessibleDescription(
      "Your draft will be replaced with version 1. Its unsaved changes will be lost.",
    );
    await waitFor(() =>
      expect(within(asked).getByRole("button", { name: "Cancel" })).toHaveFocus(),
    );
  },
};

/** The current version names none to edit from; Compare starts at the version before it. */
export const CurrentCompare: Story = {
  args: { number: 2 },
  parameters: asManager,
  beforeEach: () => mockApi([compared()]),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: "Edit from this version" })).toBeNull();
    await expect(canvas.getByRole("combobox", { name: "Compare with" })).toHaveDisplayValue(
      "Version 1",
    );
  },
};
