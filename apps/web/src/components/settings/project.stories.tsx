import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import {
  formList,
  grantList,
  memberList,
  objectList,
  policyList,
  processList,
  projectList,
  roleList,
  templateList,
} from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  administrator,
  definitionManager,
  GRANT_ID,
  mockApi,
  never,
  OBJECT_ID,
  objectRow,
  offline,
  PROCESS_ID,
  PROJECT_ID,
  page,
  partyObject,
  processListItem,
  projectAdministrator,
  purchasing,
  type Route,
  template,
  withShell,
  withToaster,
} from "@/testing/stories";
import { ProjectPage } from "./project";
import { SettingsLoading } from "./settings-layout";

const at = "2026-09-20T09:00:00.000Z";
const grant = template({
  slug: "grant",
  name: "Grant application",
  description: "Sentinel a grant reviewed by the board.",
  who_reviews: "Sentinel name a second reviewer before the first case.",
  enabled_process_id: PROCESS_ID,
});
const processes = page([
  processListItem({
    name: "Sentinel travel request",
    id: GRANT_ID,
    current_version_id: null,
    current_version_number: null,
  }),
  processListItem({ open_cases: 1 }),
]);
const objects = page([objectRow(), partyObject]);
const definition = (n: number, name: string, project_id: string | null) => ({
  id: `0190a000-0000-7000-8000-0000000003${n}0`,
  project_id,
  name,
  slug: name.toLowerCase().replaceAll(" ", "-"),
  current_version_id: null,
  archived_at: null,
  created_at: at,
  updated_at: at,
});
const queries = (
  options: {
    archived?: boolean;
    reader?: ReturnType<typeof administrator>;
    asksFallback?: boolean;
  } = {},
) => [
  [projectList.queryKey, page([purchasing(options.archived)])],
  [keys.session(), options.reader ?? administrator()],
  [
    templateList(PROJECT_ID).queryKey,
    { items: [grant, template(options.asksFallback ? { asks_fallback: true } : {})] },
  ],
  [processList(PROJECT_ID).queryKey, processes],
  [objectList(PROJECT_ID).queryKey, objects],
  [formList(PROJECT_ID).queryKey, page([definition(1, "Sentinel purchase form", PROJECT_ID)])],
  [
    policyList(PROJECT_ID).queryKey,
    page([
      { ...definition(2, "Sentinel procurement policy", null), citation: null },
      // The project's own, under the organization's slug, which it hides in the project.
      {
        ...definition(3, "Sentinel own policy", PROJECT_ID),
        slug: "sentinel-procurement-policy",
        citation: null,
      },
    ]),
  ],
];

/** What `enable-template` answers, the saved version carrying `findings`. */
const enabled = (findings: { code: string; level: string; message: string }[]) => ({
  template: "purchase-request",
  object_id: "0190a000-0000-7000-8000-0000000000d1",
  process: {
    id: PROCESS_ID,
    project_id: PROJECT_ID,
    object_id: "0190a000-0000-7000-8000-0000000000d1",
    name: "Purchase request",
    slug: "purchase-request",
    current_version_id: "0190a000-0000-7000-8000-0000000000cc",
    archived_at: null,
    archived_by_actor_id: null,
    created_at: at,
    updated_at: at,
  },
  process_version: {
    id: "0190a000-0000-7000-8000-0000000000cc",
    process_id: PROCESS_ID,
    version_number: 1,
    definition: {
      schemaVersion: 2,
      name: "Purchase request",
      intake: "purchase-request",
      requirements: [],
      milestones: [],
    },
    definition_schema_version: 2,
    verification_report: { findings, blocking: false },
    sentences: { requirements: {}, stages: {}, milestones: {} },
    changes: [],
    source: { kind: "template", name: "purchase-request" },
    restored_from_version_id: null,
    saved_by_actor_id: "0190a000-0000-7000-8000-0000000000ee",
    created_at: at,
  },
  form_id: "0190a000-0000-7000-8000-0000000000f1",
});
const findings = ["Sentinel first finding.", "Sentinel second finding.", "Sentinel third."].map(
  (message, n) => ({ code: `finding-${n}`, level: "ok", message }),
);

/** The reads the page makes again after a write, answered as the story says, behind its writes. */
const api =
  (
    writes: Route[] = [],
    after: { archived?: boolean; templateEnabled?: boolean; asksFallback?: boolean } = {},
  ) =>
  () =>
    mockApi([
      ...writes,
      [/GET \/api\/v1\/projects\/[^/]+\/processes/, () => json(200, processes)],
      [/GET \/api\/v1\/projects/, () => json(200, page([purchasing(after.archived)]))],
      [
        /GET \/api\/v1\/templates/,
        () =>
          json(200, {
            items: [
              grant,
              template({
                ...(after.templateEnabled ? { enabled_process_id: PROCESS_ID } : {}),
                ...(after.asksFallback ? { asks_fallback: true } : {}),
              }),
            ],
          }),
      ],
      [/GET \/api\/v1\/whoami/, () => json(200, administrator())],
    ]);
const enabling: Route[0] = new RegExp(`POST /api/v1/projects/${PROJECT_ID}/enable-template$`);
const archiving: Route[0] = new RegExp(`POST /api/v1/projects/${PROJECT_ID}/archive$`);
const restoring: Route[0] = new RegExp(`POST /api/v1/projects/${PROJECT_ID}/restore$`);
const creating: Route[0] = new RegExp(`POST /api/v1/projects/${PROJECT_ID}/processes$`);
const creatingObject: Route[0] = /POST \/api\/v1\/objects$/;
/** What the last New policy sent. */
let created: Record<string, unknown> | undefined;
let renamed: unknown;

const meta = {
  title: "Settings/Project",
  component: ProjectPage,
  args: { slug: "purchasing" },
  parameters: { layout: "fullscreen", queries: queries() },
  beforeEach: api(),
  decorators: [withShell],
} satisfies Meta<typeof ProjectPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const row = (canvas: HTMLElement, name: string) =>
  within(within(canvas).getByRole("heading", { name, level: 3 }).closest("li") as HTMLElement);

/**
 * An administrator's project: its name, and its Name field under it, its templates, one enabled with the way to
 * its cases and one with Enable described by what it installs, and Archive at the end.
 */
export const Open: Story = {
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole("heading", { name: "Purchasing", level: 1 })).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "Name" })).toHaveValue("Purchasing");
    await expect(canvas.getByRole("heading", { name: "Templates", level: 2 })).toBeVisible();
    const enabledRow = row(canvasElement, "Grant application");
    await expect(enabledRow.getByText("Enabled")).toBeVisible();
    await expect(enabledRow.getByRole("link", { name: "See cases" })).toHaveAttribute(
      "href",
      `/projects/purchasing/cases?process_id=${PROCESS_ID}`,
    );
    await expect(enabledRow.queryByRole("button", { name: "Enable" })).toBeNull();
    // A template whose reviews keep out the person who starts a case asks who reviews, first.
    await expect(enabledRow.getByText("Who reviews?")).toBeVisible();
    await expect(
      enabledRow.getByText("Sentinel name a second reviewer before the first case."),
    ).toBeVisible();
    const purchase = row(canvasElement, "Purchase request");
    await expect(
      purchase.getByText("Sentinel a purchase reviewed by finance and legal, then approved."),
    ).toBeVisible();
    await expect(purchase.getByRole("button", { name: "Enable" })).toHaveAccessibleDescription(
      "Install the Purchase request template: its process, forms, policies, roles, and document types.",
    );
    await expect(canvas.getByRole("button", { name: "Archive project" })).toBeVisible();
  },
};

/**
 * The name is a field always shown, as Linear's workspace name is: typing changes nothing until
 * Enter or leaving it, and Escape puts the name back, sending nothing.
 */
export const Renaming: Story = {
  play: async ({ canvas, userEvent }) => {
    const field = canvas.getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Buying");
    await expect(canvas.getByRole("heading", { name: "Purchasing", level: 1 })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(field).toHaveValue("Purchasing");
    await expect(field).toHaveFocus();
  },
};

/** Enter renames it, with no Save to press, and the toast says so with Undo. */
export const RenameSaved: Story = {
  decorators: [withToaster],
  beforeEach: api([
    [
      new RegExp(`PATCH /api/v1/projects/${PROJECT_ID}$`),
      (_request, body) => {
        renamed = body;
        return json(200, purchasing());
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const field = canvas.getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Buying{Enter}");
    await waitFor(() => expect(renamed).toEqual({ name: "Buying" }));
    await expect(await screen.findByText("Project renamed to Buying")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Save" })).toBeNull();
  },
};

/** A name the server refuses: its message at the field, which keeps focus, and no alert. */
export const RenameProblem: Story = {
  beforeEach: api([
    [
      new RegExp(`PATCH /api/v1/projects/${PROJECT_ID}$`),
      () =>
        json(
          400,
          failure("invalid", "1 field needs changes.", {
            issues: [{ path: ["name"], message: "Sentinel enter a name." }],
          }),
        ),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const field = canvas.getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(field).toHaveAccessibleDescription(expect.stringContaining("Sentinel enter a name.")),
    );
    await expect(field).toHaveFocus();
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/**
 * Archiving is reversible (Restore brings the project back), so it is done at once, with no
 * question, and its toast offers Undo (interaction standard FB-4).
 */
export const ArchiveAtOnce: Story = {
  decorators: [withToaster],
  beforeEach: api([[archiving, () => json(200, purchasing(true))]], { archived: true }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Archive project" }));
    await expect(screen.queryByRole("alertdialog")).toBeNull();
    await expect(await screen.findByText("Archived Purchasing")).toBeVisible();
    await expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  },
};

/**
 * Open cases refuse the archive: the server's message under Archive project, brought into view,
 * and the way to the project's active cases, at touch size on a phone.
 */
export const OpenCases: Story = {
  globals: { viewport: { value: "phone" } },
  beforeEach: api([
    [
      archiving,
      () =>
        json(
          422,
          failure("refused", "Sentinel Purchasing has 1 open case.", {
            refusal: { code: "project-has-open-cases", message: "Sentinel refusal." },
          }),
        ),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Archive project" }));
    const confirm = canvas;
    await expect(await confirm.findByRole("alert")).toHaveTextContent(
      "Sentinel Purchasing has 1 open case.",
    );
    const link = confirm.getByRole("link", { name: "Active cases" });
    await expect(link.getAttribute("href")).toContain("/projects/purchasing/cases");
    await expect(link.getAttribute("href")).toContain("final_state=active");
    await waitFor(() => expect(link.getBoundingClientRect().height).toBeGreaterThanOrEqual(44));
    const alert = confirm.getByRole("alert");
    await waitFor(() =>
      expect(alert.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight + 1),
    );
  },
};

/** Archived: the page says so and offers Restore alone, with focus on it once archived. */
export const Archived: Story = {
  beforeEach: api([[archiving, () => json(200, purchasing(true))]], { archived: true }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Archive project" }));
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Restore project" })).toHaveFocus(),
    );
    await expect(canvas.getByText("Archived")).toBeVisible();
    await expect(canvas.queryByRole("textbox", { name: "Name" })).toBeNull();
    for (const gone of ["Archive project", "Enable"]) {
      await expect(canvas.queryByRole("button", { name: gone })).toBeNull();
    }
    await expect(canvas.queryByRole("heading", { name: "Templates" })).toBeNull();
    await expect(canvas.queryByRole("heading", { name: "Processes" })).toBeNull();
  },
};

/** Restore is one press, and focus returns to Archive project. */
export const Restored: Story = {
  parameters: { queries: queries({ archived: true }) },
  beforeEach: api([[restoring, () => json(200, purchasing())]]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Restore project" }));
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Archive project" })).toHaveFocus(),
    );
  },
};

/** A refused restore: the server's message under Restore project. */
export const RestoreRefused: Story = {
  parameters: { queries: queries({ archived: true }) },
  beforeEach: api(
    [[restoring, () => json(403, failure("not_permitted", "Sentinel you may not restore it."))]],
    { archived: true },
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Restore project" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Sentinel you may not restore it.",
    );
  },
};

/** A project administrator renames and archives, and sees no templates, which only an Admin enables. */
export const ProjectAdministrator: Story = {
  parameters: { queries: queries({ reader: projectAdministrator() }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("textbox", { name: "Name" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Archive project" })).toBeVisible();
    await expect(canvas.queryByRole("heading", { name: "Templates" })).toBeNull();
    await expect(canvas.queryByRole("heading", { name: "Processes" })).toBeNull();
  },
};

/**
 * The processes by name, each a link to its page with its current version, or none yet, and its
 * open cases as a value; New process in the heading row.
 */
export const Processes: Story = {
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Processes" }));
    const [purchase, travel] = list.getAllByRole("link");
    await expect(purchase).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request",
    );
    await expect(purchase).toHaveTextContent("Purchase requestVersion 2Open cases 1");
    await expect(travel).toHaveTextContent("Sentinel travel requestNo version yetOpen cases 0");
    await expect(canvas.getByRole("button", { name: "New process" })).toBeVisible();
  },
};

/**
 * No process yet: the section says so, and New process stays; Templates come first, since enabling
 * one is then the next step (SA-10).
 */
export const NoProcesses: Story = {
  parameters: { queries: [...queries(), [processList(PROJECT_ID).queryKey, page([])]] },
  play: async ({ canvas }) => {
    const headings = canvas.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    await expect(headings.indexOf("Templates")).toBeLessThan(headings.indexOf("Processes"));
    await expect(canvas.getByText("No processes")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "New process" })).toBeVisible();
  },
};

/** No object a process can be about: New process waits for a template. */
export const NoObject: Story = {
  parameters: {
    queries: [
      ...queries(),
      [objectList(PROJECT_ID).queryKey, page([])],
      [processList(PROJECT_ID).queryKey, page([])],
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Enable a template first.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "New process" })).toBeNull();
  },
};

/** One who manages the project's definitions alone sees its processes and nothing else to change. */
export const DefinitionManager: Story = {
  parameters: { queries: queries({ reader: definitionManager() }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Processes" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "New process" })).toBeVisible();
    await expect(canvas.queryByRole("textbox", { name: "Name" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Archive project" })).toBeNull();
    await expect(canvas.queryByRole("heading", { name: "Templates" })).toBeNull();
  },
};

/** New process: the slug follows the name, the object is chosen, and Escape returns to the button. */
export const NewProcess: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New process" }));
    const form = within(within(document.body).getByRole("form", { name: "New process" }));
    await waitFor(() => expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await userEvent.keyboard("Travel request");
    await expect(form.getByRole("textbox", { name: "Slug" })).toHaveValue("travel-request");
    await expect(form.getByRole("combobox", { name: "Object" })).toHaveValue(OBJECT_ID);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.getByRole("button", { name: "New process" })).toHaveFocus());
  },
};

/** A taken slug: the server's sentence at Slug, which takes focus, and no alert. */
export const SlugTaken: Story = {
  beforeEach: api([
    [
      creating,
      () =>
        json(
          409,
          failure("conflict", "Sentinel slug taken.", {
            issues: [{ path: ["slug"], message: "Sentinel slug taken." }],
          }),
        ),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New process" }));
    await userEvent.keyboard("Purchase request");
    await userEvent.click(within(document.body).getByRole("button", { name: "Create process" }));
    const slug = within(document.body).getByRole("textbox", { name: "Slug" });
    await waitFor(() => expect(slug).toHaveAccessibleDescription("Sentinel slug taken."));
    await expect(slug).toHaveFocus();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** Creating on its way: the button says so and cannot be pressed again. */
export const CreatingProcess: Story = {
  beforeEach: api([[creating, never]]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New process" }));
    await userEvent.keyboard("Travel request");
    await userEvent.click(within(document.body).getByRole("button", { name: "Create process" }));
    await expect(within(document.body).getByRole("button", { name: "Sending" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
  },
};

/**
 * The objects, each a link to its attributes, the organization's folded under one line, then the forms and the
 * policies, each a link to its page, the project's policy hiding the organization's of its slug;
 * New object, New form, and New policy in their heading rows.
 */
export const Definitions: Story = {
  play: async ({ canvas, userEvent }) => {
    // The project's own first; the organization's fold under one line that opens them (SA-10).
    const objectRows = within(canvas.getByRole("list", { name: "Objects" }));
    const purchase = objectRows.getByRole("link");
    await expect(purchase).toHaveAttribute(
      "href",
      "/projects/purchasing/objects/purchase-request/attributes",
    );
    const more = canvas.getByRole("button", { name: "1 organization object applies here" });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(more);
    await expect(
      within(canvas.getByRole("list", { name: "Organization objects" })).getByRole("link"),
    ).toHaveTextContent("Partyparty");
    await expect(canvas.getByRole("button", { name: "New object" })).toBeVisible();
    const forms = within(canvas.getByRole("list", { name: "Forms" }));
    await expect(forms.getByRole("link", { name: /Sentinel purchase form/ })).toHaveAttribute(
      "href",
      "/projects/purchasing/forms/sentinel-purchase-form",
    );
    await expect(canvas.getByRole("button", { name: "New form" })).toBeVisible();
    const policies = within(canvas.getByRole("list", { name: "Policies" }));
    const policy = policies.getByRole("link");
    await expect(policy).toHaveTextContent(/^Sentinel own policysentinel-procurement-policy$/);
    await expect(policy).toHaveAttribute(
      "href",
      "/projects/purchasing/policies/sentinel-procurement-policy",
    );
    await expect(canvas.getByRole("button", { name: "New policy" })).toBeVisible();
  },
};

/** New policy: a name, the slug that follows it, and a citation, sent with the project. */
export const NewPolicy: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/policies$/,
      (_request, body) => {
        created = body;
        return never();
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New policy" }));
    const form = within(within(document.body).getByRole("form", { name: "New policy" }));
    await waitFor(() => expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await userEvent.keyboard("Travel policy");
    await expect(form.getByRole("textbox", { name: "Slug" })).toHaveValue("travel-policy");
    await userEvent.type(form.getByRole("textbox", { name: "Citation" }), "Policy 7");
    await userEvent.click(form.getByRole("button", { name: "Create policy" }));
    await waitFor(() =>
      expect(created).toEqual({
        project_id: PROJECT_ID,
        name: "Travel policy",
        slug: "travel-policy",
        citation: "Policy 7",
      }),
    );
  },
};

/** New object: a name, its plural, and the slug that follows the name; Escape returns to the button. */
export const NewObject: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New object" }));
    const form = within(within(document.body).getByRole("form", { name: "New object" }));
    await waitFor(() => expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await userEvent.keyboard("Vendor site");
    await expect(form.getByRole("textbox", { name: "Slug" })).toHaveValue("vendor-site");
    await userEvent.type(form.getByRole("textbox", { name: "Plural name" }), "Vendor sites");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.getByRole("button", { name: "New object" })).toHaveFocus());
  },
};

/** New form: a name and the slug that follows it; a taken slug's sentence at Slug, which takes focus. */
export const NewForm: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/forms$/,
      () =>
        json(
          409,
          failure("conflict", "Sentinel form slug taken.", {
            issues: [{ path: ["slug"], message: "Sentinel form slug taken." }],
          }),
        ),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New form" }));
    const form = within(within(document.body).getByRole("form", { name: "New form" }));
    await waitFor(() => expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await userEvent.keyboard("Travel request");
    const slug = form.getByRole("textbox", { name: "Slug" });
    await expect(slug).toHaveValue("travel-request");
    await userEvent.click(form.getByRole("button", { name: "Create form" }));
    await waitFor(() => expect(slug).toHaveAccessibleDescription("Sentinel form slug taken."));
    await expect(slug).toHaveFocus();
  },
};

/** A taken object slug: the server's sentence at Slug, which takes focus. */
export const ObjectSlugTaken: Story = {
  beforeEach: api([
    [
      creatingObject,
      () =>
        json(
          409,
          failure("conflict", "Sentinel object slug taken.", {
            issues: [{ path: ["slug"], message: "Sentinel object slug taken." }],
          }),
        ),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New object" }));
    const form = within(within(document.body).getByRole("form", { name: "New object" }));
    await userEvent.keyboard("Purchase request");
    await userEvent.type(form.getByRole("textbox", { name: "Plural name" }), "Purchase requests");
    await userEvent.click(form.getByRole("button", { name: "Create object" }));
    const slug = form.getByRole("textbox", { name: "Slug" });
    await waitFor(() => expect(slug).toHaveAccessibleDescription("Sentinel object slug taken."));
    await expect(slug).toHaveFocus();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** Enabling on its way: the button says so and cannot be pressed again. */
export const Enabling: Story = {
  beforeEach: api([[enabling, never]]),
  play: async ({ canvasElement, userEvent }) => {
    const purchase = row(canvasElement, "Purchase request");
    await userEvent.click(purchase.getByRole("button", { name: "Enable" }));
    const sending = purchase.getByRole("button", { name: "Sending" });
    await expect(sending).toHaveAttribute("aria-busy", "true");
  },
};

/** What the last Enable sent. */
let enabledWith: Record<string, unknown> | undefined;

/**
 * A template whose reviews are kept from their submitter asks, by name, whom to ask when that
 * leaves no one (wave 5); there is no silent default, so "Wait for someone" sends none.
 */
export const FallbackAsked: Story = {
  name: "Fallback, asked before enabling",
  parameters: { queries: queries({ asksFallback: true }) },
  beforeEach: api(
    [
      [
        enabling,
        (_request, body) => {
          enabledWith = body;
          return never();
        },
      ],
    ],
    { asksFallback: true },
  ),
  play: async ({ canvasElement, userEvent }) => {
    const purchase = row(canvasElement, "Purchase request");
    const fallback = purchase.getByLabelText("If no one else may decide");
    await expect(fallback).toHaveValue("");
    await userEvent.selectOptions(fallback, "Approver");
    await userEvent.click(purchase.getByRole("button", { name: "Enable" }));
    await waitFor(() => expect(enabledWith?.fallback_role).toBe("Approver"));
  },
};

/** Enabled: the row says so, and the report's findings follow in the server's order. */
export const Report: Story = {
  beforeEach: api([[enabling, () => json(201, enabled(findings))]], { templateEnabled: true }),
  play: async ({ canvasElement, userEvent }) => {
    const purchase = row(canvasElement, "Purchase request");
    await userEvent.click(purchase.getByRole("button", { name: "Enable" }));
    const heading = await purchase.findByRole("heading", { name: "Verification report" });
    await waitFor(() => expect(heading).toHaveFocus());
    await expect(purchase.getByText("Enabled")).toBeVisible();
    await expect(
      within(heading.parentElement as HTMLElement)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(findings.map((f) => f.message));
  },
};

/** A report with nothing in it says so. */
export const CleanReport: Story = {
  beforeEach: api([[enabling, () => json(201, enabled([]))]], { templateEnabled: true }),
  play: async ({ canvasElement, userEvent }) => {
    const purchase = row(canvasElement, "Purchase request");
    await userEvent.click(purchase.getByRole("button", { name: "Enable" }));
    await expect(await purchase.findByText("No findings.")).toBeVisible();
  },
};

/** Blocking findings refuse the template: the server's message, then its report; nothing installed. */
export const BlockingFindings: Story = {
  beforeEach: api([
    [
      enabling,
      () =>
        json(
          422,
          failure("refused", "Sentinel the process cannot be saved.", {
            refusal: { code: "blocking-findings", message: "Sentinel refusal." },
            report: {
              findings: [{ code: "x", level: "blocking", message: "Sentinel Approval is lost." }],
              blocking: true,
            },
          }),
        ),
    ],
  ]),
  play: async ({ canvasElement, userEvent }) => {
    const purchase = row(canvasElement, "Purchase request");
    await userEvent.click(purchase.getByRole("button", { name: "Enable" }));
    await expect(await purchase.findByRole("alert")).toHaveTextContent(
      "Sentinel the process cannot be saved.",
    );
    await expect(purchase.getByText("Sentinel Approval is lost.")).toBeVisible();
    await expect(purchase.getByRole("button", { name: "Enable" })).toBeVisible();
  },
};

/** Offline, the page says once why its writes are disabled, and each names it. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas, canvasElement }) => {
    const why = "You are offline. Changes need a connection.";
    await expect(canvas.getAllByText(why)).toHaveLength(1);
    const enable = row(canvasElement, "Purchase request").getByRole("button", { name: "Enable" });
    await expect(enable).toHaveAttribute("aria-disabled", "true");
    await expect(enable).toHaveAccessibleDescription(expect.stringContaining(why));
    const archive = canvas.getByRole("button", { name: "Archive project" });
    await expect(archive).toHaveAttribute("aria-disabled", "true");
    await expect(archive).toHaveAccessibleDescription(why);
  },
};

/** A slug the reader does not configure, or no project has: not found, in the settings. */
export const NotFound: Story = {
  args: { slug: "elsewhere" },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("This project does not exist, or you cannot configure it"),
    ).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Settings" })).toBeVisible();
  },
};

/** At 390 px Enable, Archive, Name, and New process are at touch size, and nothing scrolls sideways. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas, canvasElement }) => {
    const enable = row(canvasElement, "Purchase request").getByRole("button", { name: "Enable" });
    const archive = canvas.getByRole("button", { name: "Archive project" });
    const rename = canvas.getByRole("textbox", { name: "Name" });
    const newProcess = canvas.getByRole("button", { name: "New process" });
    for (const control of [enable, archive, rename, newProcess]) {
      await expect(control.getBoundingClientRect().height).toBe(44);
    }
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

export const Loading: StoryObj = { render: () => <SettingsLoading section="Projects" /> };

const ROLE = "0190a000-0000-7000-8000-00000000c001";
const ADMIN_ROLE = "0190a000-0000-7000-8000-00000000c002";
const member = (n: number, name: string) => ({
  id: `0190a000-0000-7000-8000-00000000e00${n}`,
  actor_id: `0190a000-0000-7000-8000-00000000e10${n}`,
  email: `${name.split(" ")[0]?.toLowerCase()}@example.com`,
  display_name: name,
  status: "active" as const,
  created_at: at,
  joined_at: at,
  last_seen_at: null,
  away_until: null,
  email_state: null,
});
const members = [member(1, "Ada Approver"), member(2, "Lee Park")];
const peopleQueries = [
  ...queries(),
  [memberList.queryKey, page(members)],
  [
    roleList.queryKey,
    page([
      {
        id: ROLE,
        name: "Approver",
        permissions: ["project.read", "project.assignments.complete"],
        is_builtin: true,
        created_at: at,
      },
      {
        id: ADMIN_ROLE,
        name: "Admin",
        permissions: ["org.manage"],
        is_builtin: true,
        created_at: at,
      },
    ]),
  ],
  [
    grantList.queryKey,
    page([
      {
        id: "0190a000-0000-7000-8000-00000000d001",
        member_id: members[0]?.id,
        role_id: ROLE,
        project_id: PROJECT_ID,
        created_at: at,
        revoked_at: null,
      },
    ]),
  ],
];
let granted: Record<string, unknown> | undefined;

/**
 * The project's people by role (SA-10), as Linear's team settings list members; Grant a role
 * chooses a member, then the grant form fixed to this project, offering no role that is granted
 * across the organization only.
 */
export const People: Story = {
  parameters: { queries: peopleQueries },
  beforeEach: api([
    [
      /POST \/api\/v1\/role-grants$/,
      (_request, body) => {
        granted = body;
        return json(201, {
          id: "0190a000-0000-7000-8000-00000000d002",
          ...body,
          created_at: at,
          revoked_at: null,
        });
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    granted = undefined;
    const people = within(canvas.getByRole("list", { name: "People in Purchasing" }));
    await expect(people.getByText("Approver")).toBeVisible();
    await expect(people.getByText("Ada Approver")).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "People (1)" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Grant a role" }));
    await userEvent.selectOptions(
      within(document.body).getByRole("combobox", { name: "Member" }),
      "Lee Park (lee@example.com)",
    );
    const form = within(
      within(document.body).getByRole("form", { name: "Grant a role to Lee Park" }),
    );
    const role = form.getByRole("combobox", { name: "Role" });
    await expect(within(role).queryByRole("option", { name: "Admin" })).toBeNull();
    await userEvent.selectOptions(role, "Approver");
    await expect(
      within(form.getByRole("combobox", { name: "Where" }))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Purchasing"]);
    await userEvent.click(form.getByRole("button", { name: "Grant" }));
    await waitFor(() =>
      expect(granted).toEqual({ member_id: members[1]?.id, role_id: ROLE, project_id: PROJECT_ID }),
    );
  },
};
