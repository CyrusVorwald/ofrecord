import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { processList, versionList } from "@/lib/tables";
import {
  caseQueries,
  PROCESS_ID,
  PROJECT_ID,
  processListItem,
  processVersion,
  purchaseDefinition,
  purchaseSentences,
  purchasing,
} from "@/testing/stories";
import { ProcessPlaceholder, VersionPage } from "./process-page";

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
  render: () => <ProcessPlaceholder project={purchasing()} missing="This version does not exist" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText("This version does not exist")).toBeVisible();
    await expect(canvas.getByRole("navigation", { name: "breadcrumb" })).toHaveTextContent(
      "Purchasing",
    );
  },
};
