import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Project } from "@/lib/tables";
import { session } from "@/testing/stories";
import { NoCases } from "../empty-states";
import { AppShell } from "./app-shell";
import { PageHeader } from "./page-header";

const project = (name: string, slug: string, n: number): Project => ({
  id: `0190a000-0000-7000-8000-00000000010${n}`,
  name,
  slug,
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
});
const purchasing = project("Purchasing", "purchasing", 1);

const meta = {
  title: "Shell",
  component: AppShell,
  parameters: { layout: "fullscreen" },
  args: {
    session: session(),
    projects: [purchasing],
    project: purchasing,
    connection: "live",
    children: (
      <>
        <PageHeader crumbs={[{ label: "Purchasing" }, { label: "Cases" }]} />
        <div className="flex flex-1 p-6">
          <NoCases />
        </div>
      </>
    ),
  },
} satisfies Meta<typeof AppShell>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OneProject: Story = {
  name: "One project",
  play: async ({ canvas }) => {
    const nav = within(await canvas.findByRole("navigation", { name: "Main" }));
    await expect(nav.getByRole("link", { name: "Cases" })).toHaveAttribute(
      "href",
      "/projects/purchasing/cases",
    );
    await expect(canvas.getByRole("status")).toBeEmptyDOMElement();
  },
};

export const SeveralProjects: Story = {
  name: "Several projects",
  args: {
    projects: [
      purchasing,
      project("Grants", "grants", 2),
      project("Subcontracts", "subcontracts", 3),
    ],
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Purchasing" }));
    await waitFor(() => expect(document.querySelectorAll("[role=menuitemradio]")).toHaveLength(3));
  },
};

export const Offline: Story = {
  args: { connection: "offline" },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "You are offline. What you see is what was loaded.",
    );
  },
};

export const Reconnecting: Story = { args: { connection: "reconnecting" } };

/** A read found the session over: said quietly, with a sign-in that keeps this tab as it is. */
export const SessionEnded: Story = {
  name: "Session ended",
  args: { connection: "signed-out" },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "Your session ended. Sign in again.",
    );
    await expect(canvas.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "target",
      "_blank",
    );
  },
};

/** At 390 px the sidebar is a sheet the header opens and its own control closes. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("navigation", { name: "Main" })).toBeNull();
    await userEvent.click(await canvas.findByRole("button", { name: "Toggle sidebar" }));
    const sheet = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-mobile=true]");
      if (!found) throw new Error("The sheet is not open.");
      return found;
    });
    await userEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.querySelector("[data-mobile=true]")).toBeNull());
  },
};
