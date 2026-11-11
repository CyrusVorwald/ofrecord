import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { projectCounts, projectList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import { rowStandardStories } from "@/testing/rows";
import { openSheet } from "@/testing/stability";
import {
  administrator,
  mockApi,
  never,
  offline,
  PROJECT_ID,
  page,
  projectAdministrator,
  type Route,
  settled,
  withShell,
} from "@/testing/stories";
import { ProjectsPage } from "./projects";

const at = "2026-09-20T09:00:00.000Z";
const project = (id: string, name: string, slug: string, archived = false) => ({
  id,
  name,
  slug,
  archived_at: archived ? at : null,
  created_at: at,
  updated_at: at,
});
const projects = [
  project(PROJECT_ID, "Purchasing", "purchasing"),
  project("0190a000-0000-7000-8000-00000000a301", "Field office", "field-office"),
  project("0190a000-0000-7000-8000-00000000a302", "Retired", "retired", true),
];
/** Each project's counts (SA-10): Purchasing busy, Field office new. */
const counts = {
  items: [
    { project_id: PROJECT_ID, open_cases: 12, processes: 2, people: 1 },
    { project_id: "0190a000-0000-7000-8000-00000000a301", open_cases: 0, processes: 0, people: 0 },
  ],
};
const queries = (listed: typeof projects, reader = administrator()) => [
  [projectList.queryKey, page(listed)],
  [projectCounts.queryKey, counts],
  [keys.session(), reader],
];

let sent: Record<string, unknown> | undefined;
/** How many creations a story sent. */
let creations = 0;
const creating = (answer: Route[1]): Route => [
  /POST \/api\/v1\/projects$/,
  (request, body) => {
    sent = body;
    creations++;
    return answer(request, body);
  },
];

const meta = {
  title: "Settings/Projects",
  component: ProjectsPage,
  parameters: { layout: "fullscreen", queries: queries(projects) },
  beforeEach: () => mockApi([]),
  decorators: [withShell],
} satisfies Meta<typeof ProjectsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

type Context = Parameters<NonNullable<Story["play"]>>[0];
/** Names a project in the form, which fills its slug, and presses Create project. */
const create = async ({ canvas, userEvent }: Pick<Context, "canvas" | "userEvent">) => {
  await userEvent.click(canvas.getByRole("button", { name: "New project" }));
  const form = within(await screen.findByRole("form", { name: "New project" }));
  await userEvent.type(form.getByRole("textbox", { name: "Name" }), "Field Office 2");
  // The address follows the name under More, said on its disclosure (admin walkthrough 5.1).
  await expect(form.getByRole("button", { name: "Address: field-office-2" })).toBeVisible();
  await userEvent.click(form.getByRole("button", { name: "Create project" }));
  return form;
};

/**
 * The open projects by name, each with how many open cases, processes and people it has, its slug,
 * and a link to its page, then the archived under their own heading; j moves from one list into
 * the next. New project opens its dialog over the list, focused on Name, and Escape closes it,
 * focus returning to New project.
 */
export const List: Story = {
  play: async ({ canvas, userEvent }) => {
    const open = within(canvas.getByRole("list", { name: "Projects" }));
    await expect(open.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Field office0 open cases · 0 processes · 0 people",
      "Purchasing12 open cases · 2 processes · 1 person",
    ]);
    await expect(open.getByRole("link", { name: /Purchasing/ })).toHaveAttribute(
      "href",
      "/settings/projects/purchasing",
    );
    await expect(canvas.getByRole("heading", { name: "Archived", level: 2 })).toBeVisible();
    const archived = within(canvas.getByRole("list", { name: "Archived projects" }));
    await expect(archived.getByRole("link")).toHaveTextContent(/^Retired/);
    open.getByRole("link", { name: /Purchasing/ }).focus();
    await userEvent.keyboard("j");
    await expect(archived.getByRole("link")).toHaveFocus();
    await expect(within(document.body).queryByRole("form", { name: "New project" })).toBeNull();
    const button = canvas.getByRole("button", { name: "New project" });
    await userEvent.click(button);
    await screen.findByRole("dialog", { name: "New project" });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(button).toHaveFocus());
  },
};

/** An organization with no project: the dialog open, its Name focused, for a first project. */
export const Empty: Story = {
  parameters: { queries: queries([]) },
  play: async ({ canvas }) => {
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await expect(canvas.queryByRole("list", { name: "Projects" })).toBeNull();
    await expect(canvas.queryByRole("heading", { name: "Archived" })).toBeNull();
  },
};

/** A project administrator: their own project, and no form, since only an Admin creates one. */
export const ProjectAdministrator: Story = {
  parameters: { queries: queries(projects, projectAdministrator()) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: "New project" })).toBeNull();
    const open = within(canvas.getByRole("list", { name: "Projects" }));
    await expect(open.getAllByRole("link")).toHaveLength(1);
    await expect(open.getByRole("link")).toHaveTextContent("Purchasing");
  },
};

/**
 * A creation on its way: the button says so, and pressing it again or Cmd or Ctrl with Enter sends
 * nothing more (quality web-14, D-22). This form has a third guard besides the button's and the
 * dialog's: with both removed it still sent once, most likely because TanStack Form starts no
 * second submit while its awaited `onSubmit` is out.
 */
export const Creating: Story = {
  beforeEach: () => {
    creations = 0;
    return mockApi([creating(never)]);
  },
  play: async ({ canvas, userEvent }) => {
    const form = await create({ canvas, userEvent });
    const sending = form.getByRole("button", { name: "Sending" });
    await expect(sending).toHaveAttribute("aria-busy", "true");
    await waitFor(() => expect(sent).toEqual({ name: "Field Office 2", slug: "field-office-2" }));
    await userEvent.click(sending);
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await settled();
    await expect(creations).toBe(1);
  },
};

/** A name the server refuses: its message at Name, which takes focus. */
export const NameProblem: Story = {
  beforeEach: () =>
    mockApi([
      creating(() =>
        json(
          400,
          failure("invalid", "1 field needs changes.", {
            issues: [{ path: ["name"], message: "Sentinel enter a name." }],
          }),
        ),
      ),
    ]),
  play: async ({ canvas, userEvent }) => {
    const form = await create({ canvas, userEvent });
    const name = form.getByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveAccessibleDescription("Sentinel enter a name."));
    await expect(name).toHaveFocus();
    await expect(screen.queryByRole("alert")).toBeNull();
  },
};

/** The commits a story's New project sent, not counting the dry runs. */
let commits = 0;
/** The dry runs a story's New project sent. */
let dryRuns = 0;
const counted = (dryRun: Route[1], commit: Route[1] = never): Route[] => [
  [
    /POST \/api\/v1\/projects\?dry_run=true$/,
    (request, body) => {
      dryRuns++;
      return dryRun(request, body);
    },
  ],
  [
    /POST \/api\/v1\/projects$/,
    (request, body) => {
      commits++;
      return commit(request, body);
    },
  ],
];

/** Opens New project and presses Create project with nothing typed; the form and its Name. */
const createEmpty = async ({ canvas, userEvent }: Pick<Context, "canvas" | "userEvent">) => {
  await userEvent.click(canvas.getByRole("button", { name: "New project" }));
  const form = within(await screen.findByRole("form", { name: "New project" }));
  await userEvent.click(form.getByRole("button", { name: "Create project" }));
  const name = form.getByRole("textbox", { name: "Name" });
  await waitFor(() => expect(name).toHaveAttribute("aria-invalid", "true"));
  return { form, name };
};

/** Counts each story's sends afresh, its dry run answering `dryRun`. */
const countSends = (dryRun: Route[1]) => {
  commits = 0;
  dryRuns = 0;
  mockApi(counted(dryRun));
};

/**
 * Sent empty, the name's problem shows at once, worded as the server words it, from the browser's
 * own check by the contract (owner, 24 October): focus goes to Name and nothing is sent to create
 * a project; the dry run, which finds nothing more, adds nothing. Typing clears it.
 */
export const CheckedInTheBrowser: Story = {
  beforeEach: () =>
    countSends(() =>
      json(
        400,
        failure("invalid", "The request is not valid.", {
          issues: [{ path: ["name"], message: "Enter a value." }],
        }),
      ),
    ),
  play: async ({ canvas, userEvent }) => {
    const { name } = await createEmpty({ canvas, userEvent });
    await expect(name).toHaveFocus();
    await waitFor(() => expect(dryRuns).toBe(1));
    await expect(commits).toBe(0);
    await expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.type(name, "F");
    await waitFor(() => expect(name).not.toHaveAttribute("aria-invalid"));
  },
};

/**
 * The browser's problem and what only the server knows, in one round: Name's problem at once, and
 * the dry run's refusal, a permission the reader lost since the page loaded, beside it in the
 * form's alert as it arrives; still nothing sent to create a project.
 */
export const MergedWithTheServer: Story = {
  beforeEach: () =>
    countSends(() =>
      json(403, failure("not_permitted", "Sentinel you may no longer create projects.")),
    ),
  play: async ({ canvas, userEvent }) => {
    const { form, name } = await createEmpty({ canvas, userEvent });
    await expect(await form.findByRole("alert")).toHaveTextContent(
      "Sentinel you may no longer create projects.",
    );
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(commits).toBe(0);
  },
};

/**
 * A taken slug: the server's message at Slug, which takes focus; a cleared slug follows the name
 * again, and a slug the reader typed is theirs, which a name typed after it leaves.
 */
export const SlugTaken: Story = {
  beforeEach: () =>
    mockApi([
      creating(() =>
        json(
          409,
          failure("conflict", "Sentinel another project has the slug field-office-2.", {
            issues: [
              { path: ["slug"], message: "Sentinel another project has the slug field-office-2." },
            ],
          }),
        ),
      ),
    ]),
  play: async ({ canvas, userEvent }) => {
    const form = await create({ canvas, userEvent });
    // A problem with the address opens it.
    const slug = await form.findByRole("textbox", { name: "Address" });
    await waitFor(() =>
      expect(slug).toHaveAccessibleDescription(
        /Sentinel another project has the slug field-office-2\.$/,
      ),
    );
    await expect(slug).toHaveFocus();
    await expect(slug).toHaveAttribute("aria-invalid", "true");
    await userEvent.clear(slug);
    await expect(slug).toHaveValue("field-office-2");
    await userEvent.tripleClick(slug);
    await userEvent.keyboard("field-office-east");
    await userEvent.type(form.getByRole("textbox", { name: "Name" }), " East");
    await expect(slug).toHaveValue("field-office-east");
  },
};

const template = (slug: string, name: string, description: string) =>
  ({
    slug,
    name,
    description,
    who_reviews: null,
    asks_fallback: false,
    installs: {
      process: name,
      object: name,
      forms: [],
      policies: [],
      roles: [],
      document_types: [],
    },
    enabled_process_id: null,
    requirement_sentences: [],
    fallback_requirements: [],
  }) as never;

/**
 * Start from (admin walkthrough 5.2): the templates, each with what it is for, then Blank, which
 * is the default; the template chosen is made with the project in one act.
 */
let enabled: Record<string, unknown> | undefined;
export const StartFrom: Story = {
  beforeEach: () =>
    mockApi([
      [
        /GET \/api\/v1\/templates/,
        () =>
          json(200, {
            items: [
              {
                ...(template(
                  "purchase-request",
                  "Purchase request",
                  "Sentinel buy what you need.",
                ) as object),
                who_reviews: "Sentinel finance reviews.",
                asks_fallback: true,
                installs: {
                  process: "Purchase request",
                  object: "Purchase",
                  forms: [],
                  policies: [],
                  roles: ["Approver", "Finance"],
                  document_types: [],
                },
              },
            ],
          }),
      ],
      creating(() =>
        json(
          201,
          project("0190a000-0000-7000-8000-00000000a399", "Housing grants", "housing-grants"),
        ),
      ),
      [
        /POST \/api\/v1\/projects\/[^/]+\/enable-template$/,
        (_request, body) => {
          enabled = body as Record<string, unknown>;
          return new Promise<Response>(() => {});
        },
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    enabled = undefined;
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    const form = within(await screen.findByRole("form", { name: "New project" }));
    await userEvent.type(form.getByRole("textbox", { name: "Name" }), "Housing grants");
    const start = within(await form.findByRole("group", { name: "Start from" }));
    await expect(start.getByRole("radio", { name: /^Blank/ })).toBeChecked();
    await userEvent.click(start.getByRole("radio", { name: /^Purchase request/ }));
    // What enabling asks, asked here too (review S4).
    await expect(form.getByText("Sentinel finance reviews.")).toBeVisible();
    await userEvent.selectOptions(
      form.getByRole("combobox", { name: "If no one else may decide" }),
      "Approver",
    );
    await userEvent.click(form.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(sent).toEqual({ name: "Housing grants", slug: "housing-grants" }));
    // The template is installed the one way one is, with its fallback.
    await waitFor(() =>
      expect(enabled).toEqual({
        template: "purchase-request",
        fallback_role: "Approver",
      }),
    );
  },
};

let creates = 0;
let enables = 0;
/**
 * A template the server refuses to install: the dialog stays open on its reason, saying the
 * project is made, and its act then installs only, so no second project is made (review R2-S1).
 */
export const EnableRefused: Story = {
  beforeEach: () => {
    creates = 0;
    enables = 0;
    mockApi([
      [
        /GET \/api\/v1\/templates/,
        () =>
          json(200, {
            items: [
              template("purchase-request", "Purchase request", "Sentinel buy what you need."),
            ],
          }),
      ],
      [
        /POST \/api\/v1\/projects$/,
        () => {
          creates++;
          return json(
            201,
            project("0190a000-0000-7000-8000-00000000a399", "Housing grants", "housing-grants"),
          );
        },
      ],
      [
        /POST \/api\/v1\/projects\/[^/]+\/enable-template$/,
        () => {
          enables++;
          return json(422, failure("refused", "Sentinel that template cannot be installed."));
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    const form = within(await screen.findByRole("form", { name: "New project" }));
    await userEvent.type(form.getByRole("textbox", { name: "Name" }), "Housing grants");
    await userEvent.click(await form.findByRole("radio", { name: /^Purchase request/ }));
    await userEvent.click(form.getByRole("button", { name: "Create project" }));
    await expect(
      await form.findByText("Sentinel that template cannot be installed."),
    ).toBeVisible();
    await expect(
      form.getByText("Housing grants is made. Its template is not enabled yet."),
    ).toBeVisible();
    await userEvent.click(form.getByRole("button", { name: "Enable template" }));
    await waitFor(() => expect(enables).toBe(2));
    await expect(creates).toBe(1);
  },
};

/** Offline, the page says why Create project is disabled, and the button names it. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas, userEvent }) => {
    const why = "You are offline. Changes need a connection.";
    await expect(canvas.getAllByText(why)).toHaveLength(1);
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    const create = within(await screen.findByRole("form", { name: "New project" })).getByRole(
      "button",
      { name: "Create project" },
    );
    await expect(create).toHaveAttribute("aria-disabled", "true");
    await expect(create).toHaveAccessibleDescription(why);
  },
};

/**
 * At 390 px the dialog is a sheet at the foot of the screen, its controls at touch size, the rows
 * behind it 44 px, and nothing scrolls sideways.
 */
export const Phone: Story = {
  tags: ["touch"],
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const sheet = await openSheet(
      canvas.getByRole("button", { name: "New project" }),
      "dialog",
      "New project",
    );
    const form = within(sheet);
    for (const control of [
      form.getByRole("textbox", { name: "Name" }),
      form.getByRole("button", { name: "Address" }),
      form.getByRole("button", { name: "Create project" }),
      within(canvas.getByRole("list", { name: "Projects", hidden: true })).getAllByRole("link", {
        hidden: true,
      })[0],
    ]) {
      // Measured once the dialog has finished opening, at its full size.
      await waitFor(() => expect(control?.getBoundingClientRect().height).toBe(44));
    }
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rowStandardStories("Projects");
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;
