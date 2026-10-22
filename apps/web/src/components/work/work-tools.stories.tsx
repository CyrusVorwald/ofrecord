import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import { organizationProcessList } from "@/lib/tables";
import type { WorkPatch, WorkSearch } from "@/lib/work";
import {
  GRANT_ID,
  grants,
  PROJECT_ID,
  page,
  processListItem,
  projectsQuery,
} from "@/testing/stories";
import { WorkTools } from "./work-tools";

/** The requirement names the server says the other filters keep, as the first page answers them. */
const requirements = ["Sentinel approval", "Sentinel budget review"];
const projects = [{ ...grants, id: PROJECT_ID, name: "Purchasing", slug: "purchasing" }, grants];

/** The tools over a search held in the story, shown beside them as the address would hold it. */
function Tools({ start = {} }: { start?: WorkSearch }) {
  const [search, setSearch] = useState<WorkSearch>(start);
  const go = (patch: WorkPatch) =>
    setSearch((prev) =>
      Object.fromEntries(
        Object.entries({ ...prev, ...patch }).filter(([, value]) => value !== undefined),
      ),
    );
  return (
    <header className="flex h-12 items-center justify-end gap-2 border-b px-3">
      <output aria-label="Search" className="mr-auto text-xs text-muted-foreground">
        {JSON.stringify(search)}
      </output>
      <WorkTools requirements={requirements} projects={projects} search={search} go={go} />
    </header>
  );
}

const meta = {
  title: "My work/Tools",
  component: Tools,
  parameters: {
    layout: "fullscreen",
    queries: [
      projectsQuery(grants),
      [
        organizationProcessList.queryKey,
        page([
          processListItem({ name: "Sentinel purchase" }),
          processListItem({ id: GRANT_ID, project_id: grants.id, name: "Sentinel grant" }),
        ]),
      ],
    ],
  },
  globals: { viewport: { value: "wide" } },
} satisfies Meta<typeof Tools>;
export default meta;
type Story = StoryObj<typeof meta>;

const search = (canvas: ReturnType<typeof within>) =>
  canvas.getByRole("status", { name: "Search" });

/** At rest: two round icon controls, Filter and Display, and no chip. */
export const AtRest: Story = {
  name: "At rest",
  play: async ({ canvas }) => {
    const buttons = canvas.getAllByRole("button");
    await expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Filter",
      "Display options, ordered by deadline",
    ]);
    await expect(search(canvas)).toHaveTextContent("{}");
  },
};

/**
 * Filter offers the deadline groups, whose (mine or shared), the requirements the server names, the
 * Projects, and the processes of every Project; a choice sets it and shows a chip that clears it.
 */
export const FilterAndChip: Story = {
  name: "Filter and chip",
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Filter" }));
    const menu = within(await screen.findByRole("menu"));
    // The menu's labels are hidden while it opens.
    for (const name of ["Deadline", "Whose", "Requirement", "Project", "Process"])
      await waitFor(() => expect(menu.getByText(name)).toBeVisible());
    await expect(menu.getByRole("menuitemradio", { name: "Shared" })).toBeVisible();
    await userEvent.click(menu.getByRole("menuitemradio", { name: "Overdue" }));
    await waitFor(() => expect(search(canvas)).toHaveTextContent('{"due":"overdue"}'));
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByText("Overdue")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Filter, filters set" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear deadline" }));
    await expect(search(canvas)).toHaveTextContent("{}");
  },
};

/**
 * The process filter sets the process by id, and its chip names it; a requirement chosen that the
 * server no longer names keeps its chip.
 */
export const ProcessAndKeptRequirement: Story = {
  name: "Process and a kept requirement",
  args: { start: { ask: "Sentinel retired review" } },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Sentinel retired review")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Filter, filters set" }));
    const menu = within(await screen.findByRole("menu"));
    await waitFor(() => expect(menu.getByText("Process")).toBeVisible());
    await userEvent.click(menu.getByRole("menuitemradio", { name: "Sentinel grant" }));
    await waitFor(() =>
      expect(search(canvas)).toHaveTextContent(
        `{"ask":"Sentinel retired review","process":"${GRANT_ID}"}`,
      ),
    );
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByText("Sentinel grant")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear process" }));
    await expect(search(canvas)).toHaveTextContent('{"ask":"Sentinel retired review"}');
  },
};

/** Display orders by deadline, longest waiting, or newest; the deadline order is the default and unset. */
export const DisplayOrdering: Story = {
  name: "Display ordering",
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Display options/ }));
    const menu = within(await screen.findByRole("menu"));
    await userEvent.click(menu.getByRole("menuitemradio", { name: "Newest" }));
    await waitFor(() => expect(search(canvas)).toHaveTextContent('{"order":"newest"}'));
    await userEvent.click(menu.getByRole("menuitemradio", { name: "Deadline" }));
    await waitFor(() => expect(search(canvas)).toHaveTextContent("{}"));
  },
};

/** Whose: Shared keeps the rows waiting on a role's pool no one took (IW-4), and its chip clears it. */
export const WhoseShared: Story = {
  name: "Whose: shared",
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Filter" }));
    const menu = within(await screen.findByRole("menu"));
    await waitFor(() => expect(menu.getByText("Whose")).toBeVisible());
    await userEvent.click(menu.getByRole("menuitemradio", { name: "Shared" }));
    await waitFor(() => expect(search(canvas)).toHaveTextContent('{"whose":"shared"}'));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(canvas.getByRole("button", { name: "Clear whose" }));
    await expect(search(canvas)).toHaveTextContent("{}");
  },
};
