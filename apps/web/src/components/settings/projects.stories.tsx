import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { projectList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  administrator,
  mockApi,
  never,
  offline,
  PROJECT_ID,
  page,
  projectAdministrator,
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
const queries = (listed: typeof projects, reader = administrator()) => [
  [projectList.queryKey, page(listed)],
  [keys.session(), reader],
];

let sent: Record<string, unknown> | undefined;
type Handler = Parameters<typeof mockApi>[0][number];
const api =
  (writes: Handler[] = []) =>
  () =>
    mockApi(writes);
const creating = (answer: Handler[1]): Handler => [
  /POST \/api\/v1\/projects$/,
  (request, body) => {
    sent = body;
    return answer(request, body);
  },
];

const meta = {
  title: "Settings/Projects",
  component: ProjectsPage,
  parameters: { layout: "fullscreen", queries: queries(projects) },
  beforeEach: api(),
  decorators: [
    (Story) => (
      <SidebarProvider>
        <div className="flex w-full flex-col">
          <Story />
        </div>
      </SidebarProvider>
    ),
  ],
} satisfies Meta<typeof ProjectsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

type Context = Parameters<NonNullable<Story["play"]>>[0];
/** Names a project in the form, which fills its slug, and presses Create project. */
const create = async ({ canvas, userEvent }: Pick<Context, "canvas" | "userEvent">) => {
  await userEvent.click(canvas.getByRole("button", { name: "New project" }));
  const form = within(canvas.getByRole("form", { name: "New project" }));
  await userEvent.type(form.getByRole("textbox", { name: "Name" }), "Field Office 2");
  await expect(form.getByRole("textbox", { name: "Slug" })).toHaveValue("field-office-2");
  await userEvent.click(form.getByRole("button", { name: "Create project" }));
  return form;
};

/**
 * The open projects by name, each with its slug and a link to its page, then the archived under
 * their own heading; j moves from one list into the next. New project opens the form, focused on
 * Name, and Escape closes it, focus returning to New project.
 */
export const List: Story = {
  play: async ({ canvas, userEvent }) => {
    const open = within(canvas.getByRole("list", { name: "Projects" }));
    await expect(open.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Field officefield-office",
      "Purchasingpurchasing",
    ]);
    await expect(open.getByRole("link", { name: /Purchasing/ })).toHaveAttribute(
      "href",
      "/settings/projects/purchasing",
    );
    await expect(canvas.getByRole("heading", { name: "Archived", level: 2 })).toBeVisible();
    const archived = within(canvas.getByRole("list", { name: "Archived projects" }));
    await expect(archived.getByRole("link")).toHaveTextContent("Retiredretired");
    open.getByRole("link", { name: /Purchasing/ }).focus();
    await userEvent.keyboard("j");
    await expect(archived.getByRole("link")).toHaveFocus();
    await expect(canvas.queryByRole("form", { name: "New project" })).toBeNull();
    const button = canvas.getByRole("button", { name: "New project" });
    await userEvent.click(button);
    await expect(canvas.getByRole("textbox", { name: "Name" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(button).toHaveFocus();
  },
};

/** An organization with no project: the form open, its Name focused, for a first project. */
export const Empty: Story = {
  parameters: { queries: queries([]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("textbox", { name: "Name" })).toHaveFocus();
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

/** A creation on its way: the button says so and cannot be pressed again. */
export const Creating: Story = {
  beforeEach: api([creating(never)]),
  play: async ({ canvas, userEvent }) => {
    const form = await create({ canvas, userEvent });
    const sending = form.getByRole("button", { name: "Sending" });
    await expect(sending).toHaveAttribute("aria-busy", "true");
    await expect(sent).toEqual({ name: "Field Office 2", slug: "field-office-2" });
  },
};

/** A name the server refuses: its message at Name, which takes focus. */
export const NameProblem: Story = {
  beforeEach: api([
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
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/**
 * A taken slug: the server's message at Slug, which takes focus; a cleared slug follows the name
 * again, and a slug the reader typed is theirs, which a name typed after it leaves.
 */
export const SlugTaken: Story = {
  beforeEach: api([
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
    const slug = form.getByRole("textbox", { name: "Slug" });
    await waitFor(() =>
      expect(slug).toHaveAccessibleDescription(
        "Sentinel another project has the slug field-office-2.",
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

/** Offline, the page says why Create project is disabled, and the button names it. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas, userEvent }) => {
    const why = "You are offline. Changes need a connection.";
    await expect(canvas.getAllByText(why)).toHaveLength(1);
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    const create = within(canvas.getByRole("form", { name: "New project" })).getByRole("button", {
      name: "Create project",
    });
    await expect(create).toHaveAttribute("aria-disabled", "true");
    await expect(create).toHaveAccessibleDescription(why);
  },
};

/** At 390 px the form stacks at touch size, the rows are 44 px, and nothing scrolls sideways. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    const form = within(canvas.getByRole("form", { name: "New project" }));
    for (const control of [
      form.getByRole("textbox", { name: "Name" }),
      form.getByRole("textbox", { name: "Slug" }),
      form.getByRole("button", { name: "Create project" }),
      within(canvas.getByRole("list", { name: "Projects" })).getAllByRole("link")[0],
    ]) {
      await expect(control?.getBoundingClientRect().height).toBe(44);
    }
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};
