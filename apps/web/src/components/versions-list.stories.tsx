import type { Meta, StoryObj } from "@storybook/react-vite";
import { Link } from "@tanstack/react-router";
import { expect } from "storybook/test";
import { VersionsList } from "./versions-list";

const versions = [
  { id: "v2", version_number: 2 },
  { id: "v1", version_number: 1 },
];

const meta = {
  title: "Versions list",
  component: VersionsList<(typeof versions)[number]>,
  args: {
    versions,
    currentId: "v2",
    link: (v, p) => <Link to="." hash={`version-${v.version_number}`} {...p} />,
    facts: (v) => [["Saved", `Sentinel day ${v.version_number}`]],
  },
} satisfies Meta<typeof VersionsList<(typeof versions)[number]>>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The current version is marked and is not a link; an earlier one links to its page. */
export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Current")).toBeVisible();
    await expect(canvas.queryByRole("link", { name: "Version 2" })).toBeNull();
    await expect(canvas.getByRole("link", { name: "Version 1" })).toBeVisible();
  },
};

/** On a phone a version's link is itself a 44 px target, so a tap beside its text reaches it. */
export const Phone: Story = {
  tags: ["touch"],
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const link = canvas.getByRole("link", { name: "Version 1" });
    const box = link.getBoundingClientRect();
    await expect(box.height).toBeGreaterThanOrEqual(44);
    await expect(document.elementFromPoint(box.left + 2, box.top + 2)?.closest("a")).toBe(link);
  },
};
