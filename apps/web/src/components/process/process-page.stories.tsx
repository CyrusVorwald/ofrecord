import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRouterState } from "@tanstack/react-router";
import { expect, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import {
  attributeList,
  checkAccuracy,
  objectList,
  processHealth,
  processList,
  versionList,
} from "@/lib/tables";
import {
  accuracy,
  attributeRow,
  definitionManager,
  directoryQuery,
  draftQueries,
  health,
  inPalette,
  keepDraft,
  mockApi,
  objectRow,
  openPalette,
  PROCESS_ID,
  PROJECT_ID,
  page,
  people,
  processListItem,
  processVersion,
  purchaseDefinition,
  purchaseReport,
  purchaseSentences,
  purchasing,
  session,
  withShell,
  withToaster,
} from "@/testing/stories";
import { ProcessPage } from "./process-page";

const versions = [
  processVersion(3, {
    definition: purchaseDefinition,
    sentences: purchaseSentences,
    verification_report: purchaseReport,
    changes: ["Sentinel version 3 changed the budget review."],
    open_cases: 2,
  }),
  processVersion(2, { open_cases: 1 }),
  processVersion(1),
];
const current = versions[0] as (typeof versions)[number];

/**
 * The reads a process's page makes: the reader, by default one who manages the project's
 * definitions, its process, its versions, and what it cites.
 */
const queries = (options: { saved?: boolean; reader?: ReturnType<typeof session> } = {}) => {
  const saved = options.saved ?? true;
  return [
    directoryQuery,
    [keys.session(), options.reader ?? definitionManager()],
    [
      processList(PROJECT_ID).queryKey,
      page([
        processListItem(
          saved
            ? { current_version_id: current.id, current_version_number: 3, open_cases: 3 }
            : { current_version_id: null, current_version_number: null },
        ),
      ]),
    ],
    [versionList(PROJECT_ID, PROCESS_ID).queryKey, page(saved ? versions : [])],
    [
      attributeList({ process_id: PROCESS_ID }).queryKey,
      page([
        attributeRow(
          7,
          "rush",
          "checkbox",
          {},
          {
            owner_kind: "process",
            object_id: null,
            process_id: PROCESS_ID,
          },
        ),
      ]),
    ],
    [objectList(PROJECT_ID).queryKey, page([objectRow()])],
    [checkAccuracy(PROJECT_ID, PROCESS_ID).queryKey, accuracy()],
    [processHealth(PROJECT_ID, PROCESS_ID).queryKey, health()],
  ];
};

const meta = {
  title: "Process/Process page",
  component: ProcessPage,
  args: { project: purchasing(), slug: "purchase-request" },
  parameters: { layout: "fullscreen", queries: queries() },
  // The reader's own draft is read through the API: none unless a story keeps one.
  beforeEach: () => mockApi([]),
  decorators: [withShell],
} satisfies Meta<typeof ProcessPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The page opens on the process (AU-6): one row of tabs, Process current; the current version,
 * when and by whom it was saved and its open cases, its definition, and its report by level as the
 * server wrote it; the count of open cases beside Edit. The crumbs lead back to the project's
 * settings.
 */
export const Current: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Purchase request", level: 1 })).toBeVisible();
    const tabs = within(canvas.getByRole("navigation", { name: "Process" }));
    await expect(tabs.getAllByRole("link").map((l) => l.textContent)).toEqual([
      "Process",
      "Cases",
      "Health",
      "Versions",
    ]);
    await expect(tabs.getByRole("link", { name: "Process" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(tabs.getByRole("link", { name: "Health" })).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request/health",
    );
    const version = within(canvas.getByRole("region", { name: "Version 3" }));
    await expect(
      version
        .getAllByRole("definition")
        .map((d) => d.textContent)
        .slice(0, 2),
    ).toEqual(["3 September 2026, 09:00 UTC", "Ada Approver"]);
    // What is in use, said once (authoring A30).
    await expect(version.getByText(/^Version 3 is in use for new cases/)).toBeVisible();
    // What it changed is under Versions, and the measures under Health.
    await expect(version.queryByRole("region", { name: "What changed" })).toBeNull();
    await expect(canvas.queryByRole("heading", { name: "How decisions are going" })).toBeNull();
    const report = version.getByRole("heading", { name: "Verification report", level: 3 });
    await expect(
      within(report.parentElement as HTMLElement)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(purchaseReport.findings.map((f) => f.message));
    await expect(version.getByText(purchaseSentences.requirements.documents)).toBeVisible();
    await expect(canvas.getByRole("link", { name: "3 open cases" })).toHaveAttribute(
      "href",
      `/projects/purchasing/cases?process_id=${PROCESS_ID}`,
    );
    await expect(canvas.getByRole("link", { name: "Edit" })).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request/edit",
    );
    const crumbs = within(canvas.getByRole("navigation", { name: "breadcrumb" }));
    await expect(crumbs.getByRole("link", { name: "Projects" })).toHaveAttribute(
      "href",
      "/settings/projects",
    );
    await expect(crumbs.getByRole("link", { name: "Purchasing" })).toHaveAttribute(
      "href",
      "/settings/projects/purchasing",
    );
  },
};

/** The router's path, where the palette's command sends the reader. */
const Address = () => (
  <output aria-label="Address">
    {useRouterState({ select: (state) => state.location.pathname })}
  </output>
);

/** The palette offers whoever may edit the process "Edit process", which opens its editor. */
export const FromThePalette: Story = {
  name: "From the command palette",
  decorators: [
    (Story) => (
      <>
        <Story />
        <Address />
      </>
    ),
    inPalette,
  ],
  play: async ({ canvas, userEvent }) => {
    await openPalette(userEvent);
    await userEvent.click(await screen.findByRole("option", { name: "Edit process" }));
    await waitFor(() =>
      expect(canvas.getByLabelText("Address")).toHaveTextContent(
        "/projects/purchasing/processes/purchase-request/edit",
      ),
    );
  },
};

/** Neither an Edit link nor the palette's command for a reader who may not edit. */
const notEditable = async ({ canvas, userEvent }: Parameters<NonNullable<Story["play"]>>[0]) => {
  await expect(canvas.queryByRole("link", { name: "Edit" })).toBeNull();
  await openPalette(userEvent);
  await expect(screen.queryByRole("option", { name: "Edit process" })).toBeNull();
  await userEvent.keyboard("{Escape}");
};

/** A reader of the project who does not configure it: the crumbs start at its cases, and no Edit. */
export const Reader: Story = {
  parameters: { queries: queries({ reader: session() }) },
  decorators: [inPalette],
  play: async (context) => {
    await notEditable(context);
    const { canvas } = context;
    const crumbs = within(canvas.getByRole("navigation", { name: "breadcrumb" }));
    await expect(crumbs.queryByText("Settings")).toBeNull();
    await expect(crumbs.getByRole("link", { name: "Purchasing" })).toHaveAttribute(
      "href",
      "/projects/purchasing/cases?view=active&final_state=active",
    );
    await expect(canvas.getByRole("navigation", { name: "Process" })).toBeVisible();
    const attributes = within(canvas.getByRole("region", { name: "Attributes" }));
    await expect(attributes.getByText("Sentinel rush")).toBeVisible();
    await expect(attributes.queryByRole("button")).toBeNull();
  },
};

/** The process's own attributes end the page, with Add attribute for one who manages definitions. */
export const Attributes: Story = {
  play: async ({ canvas }) => {
    const section = within(canvas.getByRole("region", { name: "Attributes" }));
    await expect(section.getByRole("button", { name: /^Sentinel rush/ })).toHaveTextContent(
      "Sentinel rushYes or no",
    );
    await expect(section.getByRole("button", { name: "Add attribute" })).toBeVisible();
  },
};

/** In an archived project the process is read, and not edited. */
export const Archived: Story = {
  args: { project: purchasing(true) },
  decorators: [inPalette],
  play: async (context) => {
    await expect(context.canvas.getByRole("navigation", { name: "Process" })).toBeVisible();
    await notEditable(context);
  },
};

/** With a draft kept on the server for the reader, Edit reads Continue editing (AU-11). */
export const ContinueEditing: Story = {
  beforeEach: () => {
    mockApi([]);
    keepDraft({ process_id: PROCESS_ID }, purchaseDefinition, current.id);
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("link", { name: "Continue editing" })).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request/edit",
    );
  },
};

/**
 * The Versions tab: every version, newest first, each with what it changed, the current one marked
 * Current and not a link to the page it is on, each other a link to its page.
 */
export const Versions: Story = {
  args: { tab: "versions" },
  play: async ({ canvas }) => {
    const list = canvas.getByRole("list", { name: "Versions" });
    await expect(
      within(canvas.getByRole("navigation", { name: "Process" })).getByRole("link", {
        name: "Versions",
      }),
    ).toHaveAttribute("aria-current", "page");
    const rows = within(list)
      .getAllByRole("listitem")
      .filter((r) => r.parentElement === list);
    await expect(rows[0]).toHaveTextContent("Sentinel version 3 changed the budget review.");
    await expect(rows.map((r) => r.querySelector("a, span")?.textContent)).toEqual([
      "Version 3",
      "Version 2",
      "Version 1",
    ]);
    await expect(within(rows[0] as HTMLElement).queryByRole("link")).toBeNull();
    await expect(within(rows[0] as HTMLElement).getByText("Current")).toBeVisible();
    await expect(within(rows[1] as HTMLElement).queryByText("Current")).toBeNull();
    await expect(within(rows[1] as HTMLElement).getByRole("link")).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request/versions/2",
    );
    await expect(rows[1]).toHaveTextContent("Open cases1");
  },
};

/** To a reader who may route, an earlier version's open cases link to the list where they move. */
export const OpenCasesLink: Story = {
  name: "Open cases link",
  args: { tab: "versions" },
  parameters: {
    queries: queries({
      reader: session(undefined, {
        organization: [],
        projects: { [PROJECT_ID]: ["project.read", "project.route"] },
      }),
    }),
  },
  play: async ({ canvas }) => {
    const list = canvas.getByRole("list", { name: "Versions" });
    const rows = within(list)
      .getAllByRole("listitem")
      .filter((r) => r.parentElement === list);
    await expect(within(rows[1] as HTMLElement).getByRole("link", { name: "1" })).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request/versions/2#open-cases",
    );
    await expect(within(rows[0] as HTMLElement).queryAllByRole("link")).toHaveLength(0);
  },
};

/** On a phone each version's link, and the count of its open cases, is a 44 px target. */
export const OpenCasesLinkOnAPhone: Story = {
  tags: ["touch"],
  ...OpenCasesLink,
  name: "Open cases link on a phone",
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Versions" }));
    for (const link of list.getAllByRole("link")) {
      link.scrollIntoView({ block: "center" });
      const box = link.getBoundingClientRect();
      await expect(box.height).toBeGreaterThanOrEqual(44);
      await expect(box.width).toBeGreaterThanOrEqual(44);
      await expect(document.elementFromPoint(box.left + 2, box.top + 2)?.closest("a")).toBe(link);
    }
  },
};

/** A process created and never saved says so, and shows nothing else. */
export const NoVersion: Story = {
  parameters: { queries: queries({ saved: false }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No version yet.")).toBeVisible();
    await expect(canvas.queryByRole("heading", { name: "Verification report" })).toBeNull();
    await expect(canvas.queryByRole("list", { name: "Versions" })).toBeNull();
  },
};

/** At 390 px the rows stack and nothing scrolls sideways. */
export const Phone: Story = {
  args: { tab: "versions" },
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("list", { name: "Versions" })).toBeVisible();
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

/**
 * On a tab's own address only that tab is current: the Process tab's address begins the others',
 * which never marks it current too (clarity critique, lists: two tabs selected at once).
 */
export const OneTabCurrent: Story = {
  args: { tab: "versions" },
  parameters: { url: "/projects/purchasing/processes/purchase-request/versions" },
  play: async ({ canvas }) => {
    const tabs = within(canvas.getByRole("navigation", { name: "Process" }));
    await expect(tabs.getByRole("link", { name: "Versions" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    for (const name of ["Process", "Cases", "Health"])
      await expect(tabs.getByRole("link", { name })).not.toHaveAttribute("aria-current");
  },
};

/** The Health tab: how decisions are going, the checks' figures, and the process's health. */
export const Health: Story = {
  args: { tab: "health" },
  play: async ({ canvas }) => {
    await expect(
      within(canvas.getByRole("navigation", { name: "Process" })).getByRole("link", {
        name: "Health",
      }),
    ).toHaveAttribute("aria-current", "page");
    await expect(canvas.getByRole("heading", { name: "Process health" })).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "Version 3" })).toBeNull();
  },
};

/** Another definer's unsaved draft is said under the name, by who and when, never what (AU-11). */
export const AnotherAdminsDraft: Story = {
  parameters: {
    queries: [...queries(), ...draftQueries("process", PROCESS_ID, { others: [people.ada.id] })],
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText(/has an unsaved draft, changed 2h ago\.$/),
    ).toHaveTextContent("Ada Approver has an unsaved draft, changed 2h ago.");
  },
};

/** Opens the header's More menu and chooses `item` (AU-4). */
async function chooseMore(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (e: Element) => Promise<void> },
  item: string,
) {
  await userEvent.click(canvas.getByRole("button", { name: "More actions for Purchase request" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: item }));
}

/** The header's More menu (AU-4), as Attio's workflow menu: Rename, Duplicate, and Archive. */
export const MoreMenu: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "More actions for Purchase request" }),
    );
    const menu = within(await screen.findByRole("menu"));
    await expect(menu.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Rename",
      "Duplicate",
      "Archive",
    ]);
  },
};

/** Archive is at once, said in a toast with Undo, which restores it (AU-4; Notion's "Archived page"). */
export const Archive: Story = {
  decorators: [withToaster],
  beforeEach: () =>
    mockApi([
      [
        /^POST .*\/processes\/[^/]+\/archive$/,
        () =>
          Response.json(processListItem({ archived_at: "2026-10-22T12:00:00.000Z" }), {
            status: 200,
          }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await chooseMore(canvas, userEvent, "Archive");
    await expect(await screen.findByText("Archived Purchase request")).toBeVisible();
    await expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  },
};

/** An archived process says so under its name, with Restore; Edit and the menu are gone. */
export const ArchivedProcess: Story = {
  parameters: {
    queries: [
      ...queries(),
      [
        processList(PROJECT_ID).queryKey,
        page([
          processListItem({
            current_version_id: current.id,
            current_version_number: 3,
            archived_at: "2026-10-20T12:00:00.000Z",
            archived_by_actor_id: people.ada.id,
          }),
        ]),
      ],
    ],
  },
  play: async ({ canvas }) => {
    // Who archived it, as Notion's archived page names them (review S9).
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Archived by Ada Approver on 20 October 2026. No new case starts under it; open cases run on.",
    );
    await expect(canvas.getByRole("button", { name: "Restore" })).toBeVisible();
    // It starts no case, so no version is said to be in use for new ones.
    await expect(canvas.queryByText(/in use for new cases/)).toBeNull();
    await expect(canvas.queryByRole("link", { name: "Edit" })).toBeNull();
    await expect(
      canvas.queryByRole("button", { name: "More actions for Purchase request" }),
    ).toBeNull();
  },
};

/** Rename opens the name in place; saved, a toast names the new name with Undo. */
export const Rename: Story = {
  decorators: [withToaster],
  beforeEach: () =>
    mockApi([
      [
        /^PATCH .*\/processes\/[^/]+$/,
        (_request, body) => Response.json(processListItem({ name: String(body.name) })),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await chooseMore(canvas, userEvent, "Rename");
    const name = await canvas.findByRole("textbox", { name: "Name" });
    await expect(name).toHaveFocus();
    await userEvent.clear(name);
    await userEvent.type(name, "Purchases{Enter}");
    await expect(await screen.findByText("Renamed Purchase request to Purchases")).toBeVisible();
  },
};

/** Duplicate asks for a name and a slug, the slug following the name until it is edited. */
export const Duplicate: Story = {
  play: async ({ canvas, userEvent }) => {
    await chooseMore(canvas, userEvent, "Duplicate");
    // A small dialog over the page (inline-reveal-2), portalled out of the canvas.
    const form = within(await screen.findByRole("form", { name: "Duplicate Purchase request" }));
    const name = form.getByRole("textbox", { name: "Name" });
    await expect(name).toHaveValue("Copy of Purchase request");
    await expect(form.getByRole("textbox", { name: "Slug" })).toHaveValue("purchase-request-copy");
    await userEvent.clear(name);
    await userEvent.type(name, "Travel request");
    await expect(form.getByRole("textbox", { name: "Slug" })).toHaveValue("travel-request");
  },
};
