import type { Meta, StoryObj } from "@storybook/react-vite";
import { NewCaseLink } from "./cases/new-case-link";
import { NoCases, NoProcessToStart, NoProjects } from "./empty-states";

const meta = { title: "Empty states" } satisfies Meta;
export default meta;

export const NoProjectsYet: StoryObj = { render: () => <NoProjects organization="Example" /> };
export const NoCasesYet: StoryObj = { render: () => <NoCases /> };
export const NoCasesWithStart: StoryObj = {
  name: "No cases, for a reader who may start one",
  render: () => <NoCases start={<NewCaseLink projectSlug="purchasing" />} />,
};
export const NoProcess: StoryObj = {
  name: "No process to start a case under",
  render: () => <NoProcessToStart project="Purchasing" />,
};
