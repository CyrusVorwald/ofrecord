import { Button } from "@ofrecord/ui/components/button";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { emptyTitle, viewFrom } from "@/lib/case-list";
import { EnableTemplateLink, NotHere } from "./empty-states";

const meta = { title: "Empty states" } satisfies Meta;
export default meta;

/** The page's heading, with why and whom to ask, and nothing to press. */
export const WithDescription: StoryObj = {
  name: "With a description",
  render: () => (
    <NotHere
      title="You are not in a project yet"
      description="An administrator of Example can add you to one."
    />
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { level: 1, name: "You are not in a project yet" }),
    ).toBeVisible();
    await expect(canvas.getByText("An administrator of Example can add you to one.")).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

/** The way on, for a reader who may take it. */
export const WithAction: StoryObj = {
  name: "With a way on",
  render: () => (
    <NotHere
      title="Cases cannot be started here yet"
      action={<EnableTemplateLink projectSlug="purchasing" />}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Enable a template" })).toHaveAttribute(
      "href",
      "/settings/projects/purchasing",
    );
  },
};

const clearSearch = fn();
const searchTitle = emptyTitle({ q: "laptop" }, viewFrom({}, []), "Purchasing").title;
/** Under a page that has its heading: a second-level one, and its action pressed. */
export const UnderAHeading: StoryObj = {
  name: "Under the page's heading",
  render: () => (
    <NotHere
      title={searchTitle}
      level={2}
      action={
        <Button variant="outline" onClick={clearSearch} touch>
          Clear search
        </Button>
      }
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("heading", { level: 2, name: searchTitle })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear search" }));
    await expect(clearSearch).toHaveBeenCalled();
  },
};
