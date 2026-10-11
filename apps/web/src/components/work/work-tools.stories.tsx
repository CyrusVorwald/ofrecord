import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import type { WorkPatch, WorkSearch } from "@/lib/work";
import { assignmentRow, grants, projectsQuery } from "@/testing/stories";
import { WorkTools } from "./work-tools";

const rows = [
  assignmentRow(32),
  assignmentRow(33, { requirement_name: "Sentinel budget review" }),
  assignmentRow(34, { project_id: grants.id }),
];
const projects = [
  { ...grants, id: rows[0]?.project_id as string, name: "Purchasing", slug: "purchasing" },
  grants,
];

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
      <WorkTools rows={rows} projects={projects} search={search} go={go} />
    </header>
  );
}

const meta = {
  title: "My work/Tools",
  component: Tools,
  parameters: { layout: "fullscreen", queries: [projectsQuery(grants)] },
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
 * Filter offers the deadline groups, the requirements the rows carry, and the Projects; a choice
 * sets it and shows a chip that clears it.
 */
export const FilterAndChip: Story = {
  name: "Filter and chip",
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Filter" }));
    const menu = within(await screen.findByRole("menu"));
    // The menu's labels are hidden while it opens.
    for (const name of ["Deadline", "Requirement", "Project"])
      await waitFor(() => expect(menu.getByText(name)).toBeVisible());
    await userEvent.click(menu.getByRole("menuitemradio", { name: "Overdue" }));
    await waitFor(() => expect(search(canvas)).toHaveTextContent('{"due":"overdue"}'));
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByText("Overdue")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Filter, filters set" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear deadline" }));
    await expect(search(canvas)).toHaveTextContent("{}");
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
