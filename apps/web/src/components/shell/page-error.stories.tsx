import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ApiError } from "@/lib/api";
import { inPalette } from "@/testing/stories";
import { ShellNotFound } from "./app-layout";
import { PageError } from "./page-error";

const failed = new ApiError(503, {
  error: { code: "internal", message: "Sentinel the server is busy.", request_id: "req-5" },
});

const meta = {
  title: "Shell/Page error",
  component: PageError,
  parameters: { layout: "fullscreen" },
  args: { error: failed },
} satisfies Meta<typeof PageError>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Inside the signed-in shell's palette and sidebar, as a page is. */
const inShell = [
  (Story: () => React.JSX.Element) => (
    <SidebarProvider>
      <Story />
    </SidebarProvider>
  ),
  inPalette,
];

/**
 * A page whose read failed, where its route names no error page: the page header, titled Error,
 * so the sidebar and the palette stay in reach, over the failure with Try again.
 */
export const InTheShell: Story = {
  name: "In the shell",
  decorators: inShell,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("navigation", { name: "breadcrumb" })).toHaveTextContent("Error");
    await expect(document.title).toBe("Error");
    await expect(
      canvas.getByRole("heading", { level: 1, name: "This page could not be loaded" }),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Try again" })).toBeVisible();
  },
};

/** Outside the shell, the failure alone. */
export const OutsideTheShell: Story = {
  name: "Outside the shell",
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Sentinel the server is busy.");
    await expect(canvas.queryByRole("navigation", { name: "breadcrumb" })).toBeNull();
  },
};

/** Not found within the shell: its header and the way back to the Inbox, titled Not found. */
export const NotFound: StoryObj<typeof ShellNotFound> = {
  name: "Not found",
  decorators: inShell,
  render: () => <ShellNotFound />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "Not found" })).toBeVisible();
    await expect(document.title).toBe("Not found");
    await expect(canvas.getByRole("link", { name: "Back to inbox" })).toHaveAttribute(
      "href",
      "/inbox",
    );
  },
};
