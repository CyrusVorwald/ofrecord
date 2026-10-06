import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Link } from "@tanstack/react-router";
import { expect, fn } from "storybook/test";
import { NewCaseLink } from "./cases/new-case-link";
import {
  EnableTemplateLink,
  MayNotStartCases,
  NoCases,
  NoProcessToStart,
  NoProjects,
  NotHere,
} from "./empty-states";

const meta = { title: "Empty states" } satisfies Meta;
export default meta;

export const NoProjectsYet: StoryObj = {
  render: () => <NoProjects organization="Example" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/An administrator of Example can add you/)).toBeVisible();
  },
};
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
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/Ask an administrator of Purchasing/)).toBeVisible();
  },
};
export const NoProcessToEnable: StoryObj = {
  name: "No process, for a reader who may enable a template",
  render: () => (
    <NoProcessToStart
      project="Purchasing"
      setUp={<EnableTemplateLink projectSlug="purchasing" />}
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
  render: () => (
    <NotHere
      title="Settings are for administrators"
      back={<Button variant="outline">Back to my work</Button>}
    />
  ),
};
export const MayNotStart: StoryObj = {
  name: "New case, for a reader who may not start one",
  render: () => (
    <MayNotStartCases
      project="Purchasing"
      back={<Button variant="outline">Back to cases</Button>}
    />
  ),
};

/** An archived project starts no case, whoever reads it: no form, a way back. */
export const MayNotStartArchived: StoryObj = {
  name: "New case, in an archived project",
  render: () => (
    <MayNotStartCases
      project="Closed"
      archived
      back={<Button variant="outline">Back to cases</Button>}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Closed is archived, so no case starts in it.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Back to cases" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Start case" })).toBeNull();
  },
};

/** A built-in View with nothing in it says what is so, with nothing to clear. */
export const EmptyView: StoryObj = {
  name: "An empty view",
  render: () => <NotHere title="Nothing in Purchasing is waiting on you" />,
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

const clearSearch = fn();
/** A search that finds nothing offers to clear it. */
export const NoSearchMatches: StoryObj = {
  name: "A search with no matches",
  render: () => (
    <NotHere
      title="No cases match this search"
      back={
        <Button variant="outline" onClick={clearSearch} touch>
          Clear search
        </Button>
      }
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Clear search" }));
    await expect(clearSearch).toHaveBeenCalled();
  },
};
