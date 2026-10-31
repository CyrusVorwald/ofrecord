import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { rowStandardStories } from "@/testing/rows";
import { ProcessCatalog, ProcessChoice } from "./process-choice";

const meta = {
  title: "Process choice",
  component: ProcessChoice,
  args: {
    projectSlug: "subrecipients",
    processes: [
      { id: "p1", name: "Subaward monitoring", slug: "subaward-monitoring" },
      { id: "p2", name: "Single audit follow-up", slug: "single-audit-follow-up" },
    ],
  },
} satisfies Meta<typeof ProcessChoice>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each process by name, a link to the new case page under it; j moves to the next from the page. */
export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "New case" })).toBeVisible();
    const year = canvas.getByRole("link", { name: "Single audit follow-up" });
    await expect(year).toHaveAttribute(
      "href",
      "/projects/subrecipients/cases/new?process=single-audit-follow-up",
    );
    await userEvent.keyboard("j");
    await userEvent.keyboard("j");
    await expect(year).toHaveFocus();
  },
};

/**
 * For a reader who may start cases in another Project too, as when New case off a Project's page
 * opened this one, the last shown (SC-4): Another project lists every Project's processes.
 */
export const AnotherProject: Story = {
  name: "Another project",
  args: { elsewhere: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Another project" })).toHaveAttribute(
      "href",
      "/new",
    );
  },
};

/** On a phone each choice is a 44 px target. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const link = canvas.getByRole("link", { name: "Subaward monitoring" });
    await expect(link.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  },
};

const groups = [
  {
    project: { id: "p1", name: "Purchasing", slug: "purchasing" },
    processes: [
      {
        id: "a",
        name: "Purchase request",
        slug: "purchase-request",
        description: "A purchase with its quote, reviewed by Finance and Legal, then approved.",
      },
    ],
  },
  {
    project: { id: "p2", name: "Subrecipients", slug: "subrecipients" },
    processes: [
      { id: "b", name: "Single audit follow-up", slug: "single-audit-follow-up" },
      { id: "c", name: "Subaward monitoring", slug: "subaward-monitoring" },
    ],
  },
];

/**
 * New case across the Projects (CMP-8): each process under its Project's name, a link to the
 * Project's form that remembers it came from here; j moves through every Project's in turn.
 */
export const AcrossProjects: StoryObj<typeof ProcessCatalog> = {
  render: () => <ProcessCatalog groups={groups} q={undefined} onSearch={() => {}} mayStart />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "New case" })).toBeVisible();
    await expect(canvas.getByRole("heading", { level: 2, name: "Purchasing" })).toBeVisible();
    await expect(canvas.getByRole("heading", { level: 2, name: "Subrecipients" })).toBeVisible();
    const monitoring = canvas.getByRole("link", { name: "Subaward monitoring" });
    await expect(monitoring).toHaveAttribute(
      "href",
      "/projects/subrecipients/cases/new?process=subaward-monitoring&from=new",
    );
    for (const _ of [1, 2, 3]) await userEvent.keyboard("j");
    await expect(monitoring).toHaveFocus();
    await expect(canvas.getByRole("searchbox", { name: "Search processes" })).toBeInTheDocument();
    // Each process says what it is for in one line under its name, its description.
    await expect(canvas.getByText(/^A purchase with its quote/)).toBeVisible();
  },
};

/** A search keeps what holds it: a Project's name keeps all its processes, a line its process. */
export const Searched: StoryObj<typeof ProcessCatalog> = {
  render: () => <ProcessCatalog groups={groups} q="subrecip" onSearch={() => {}} mayStart />,
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("heading", { name: "Purchasing" })).toBeNull();
    await expect(canvas.getAllByRole("link")).toHaveLength(2);
  },
};

/** A search that keeps nothing says so, with the way to clear it. */
export const NothingMatches: StoryObj<typeof ProcessCatalog> = {
  render: () => <ProcessCatalog groups={groups} q="payroll" onSearch={() => {}} mayStart />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No process matches.", { exact: false })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Clear search" })).toBeVisible();
  },
};

/** Nothing the reader may start: who to ask, and no search. */
export const NothingToStart: StoryObj<typeof ProcessCatalog> = {
  render: () => <ProcessCatalog groups={[]} q={undefined} onSearch={() => {}} mayStart={false} />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { level: 1, name: "You cannot start cases yet" }),
    ).toBeVisible();
    await expect(canvas.queryByRole("searchbox")).toBeNull();
  },
};

/** A role to start cases, and nothing published yet: says so, not that the role is missing. */
export const NothingPublished: StoryObj<typeof ProcessCatalog> = {
  render: () => <ProcessCatalog groups={[]} q={undefined} onSearch={() => {}} mayStart />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { level: 1, name: "No process is published yet" }),
    ).toBeVisible();
  },
};

/** On a phone each choice is a 44 px target, and the search is open, the page's first control. */
export const AcrossProjectsPhone: StoryObj<typeof ProcessCatalog> = {
  globals: { viewport: { value: "phone" } },
  render: () => <ProcessCatalog groups={groups} q={undefined} onSearch={() => {}} mayStart />,
  play: async ({ canvas }) => {
    const link = canvas.getByRole("link", { name: /^Purchase request/ });
    await expect(link.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    await expect(canvas.getByRole("searchbox", { name: "Search processes" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Search" })).toBeNull();
  },
};

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rowStandardStories("Processes");
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;
