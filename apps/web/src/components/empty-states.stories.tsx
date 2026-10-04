import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Link } from "@tanstack/react-router";
import { expect } from "storybook/test";
import { NewCaseLink } from "./cases/new-case-link";
import { NoCases, NoProcessToStart, NoProjects, NotAnAdministrator } from "./empty-states";

const meta = { title: "Empty states" } satisfies Meta;
export default meta;

export const NoProjectsYet: StoryObj = { render: () => <NoProjects organization="Example" /> };
export const NoCasesYet: StoryObj = { render: () => <NoCases /> };
export const NoCasesWithStart: StoryObj = {
  name: "No cases, for a reader who may start one",
  render: () => <NoCases start={<NewCaseLink projectSlug="purchasing" />} />,
};
export const NoProjectsToCreate: StoryObj = {
  name: "No open projects, for a reader who may create one",
  render: () => (
    <NoProjects
      organization="Example"
      create={
        <Link to="/settings/projects" className={buttonVariants()}>
          New project
        </Link>
      }
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No open projects")).toBeVisible();
    await expect(canvas.queryByText(/An administrator of/)).toBeNull();
    await expect(canvas.getByRole("link", { name: "New project" })).toHaveAttribute(
      "href",
      "/settings/projects",
    );
  },
};
export const NoProcess: StoryObj = {
  name: "No process to start a case under",
  render: () => <NoProcessToStart project="Purchasing" />,
};
export const NoProcessToEnable: StoryObj = {
  name: "No process, for a reader who may enable a template",
  render: () => (
    <NoProcessToStart
      project="Purchasing"
      setUp={
        <Link
          to="/settings/projects/$slug"
          params={{ slug: "purchasing" }}
          className={buttonVariants()}
        >
          Enable a template
        </Link>
      }
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Enable a template" })).toHaveAttribute(
      "href",
      "/settings/projects/purchasing",
    );
    await expect(canvas.queryByText(/Ask an administrator/)).toBeNull();
  },
};
export const ForAdministrators: StoryObj = {
  name: "Settings, for a reader who administers nothing",
  render: () => <NotAnAdministrator back={<Button variant="outline">Back to my work</Button>} />,
};
