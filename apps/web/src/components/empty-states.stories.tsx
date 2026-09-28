import type { Meta, StoryObj } from "@storybook/react-vite";
import { NoCases, NoProjects } from "./empty-states";

const meta = { title: "Empty states" } satisfies Meta;
export default meta;

export const NoProjectsYet: StoryObj = { render: () => <NoProjects organization="Example" /> };
export const NoCasesYet: StoryObj = { render: () => <NoCases /> };
