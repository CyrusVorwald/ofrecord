import { requirementStatuses } from "@ofrecord/schemas/evaluation";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { requirementStatusLabels } from "@/lib/format";
import { caseQueries, requirement, storyCase } from "@/testing/stories";
import { RequirementList } from "./requirement-list";

const detail = storyCase();
const { evaluation } = detail;

const meta = {
  title: "Case/Requirements",
  component: RequirementList,
  parameters: { queries: caseQueries() },
  args: {
    detail: {
      ...detail,
      evaluation: {
        ...evaluation,
        requirements: requirementStatuses.map((status) =>
          requirement({ id: status, name: `Requirement ${status}`, status }),
        ),
        waitingOnYou: [],
      },
    },
  },
} satisfies Meta<typeof RequirementList>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A row in every status the engine gives, each with its label and the engine's sentence. */
export const EveryStatus: Story = {
  name: "Every status",
  play: async ({ canvas }) => {
    const rows = canvas.getAllByRole("link");
    await expect(rows).toHaveLength(requirementStatuses.length);
    for (const [index, status] of requirementStatuses.entries()) {
      const row = within(rows[index] as HTMLElement);
      await expect(row.getByText(requirementStatusLabels[status], { exact: true })).toBeVisible();
      await expect(row.getByText(`Sentinel Requirement ${status} explanation.`)).toBeVisible();
    }
  },
};

/** What waits on the reader carries the one accent; an overdue row says so. */
export const WaitingOnYouAndOverdue: Story = {
  name: "Waiting on you, overdue",
  args: { detail },
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link", { name: /^Budget review/ });
    await expect(row).toHaveTextContent("Waiting on you");
    await expect(row).toHaveTextContent("Overdue");
    // Waiting on you says the row is open; no status badge beside it.
    await expect(row).not.toHaveTextContent("Open");
    await expect(canvas.getAllByText("Waiting on you")).toHaveLength(1);
  },
};

/** The open row is marked; the list is one tab stop that arrow keys move through. */
export const Selected: Story = {
  parameters: { url: "/?requirement=open" },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("link", { current: "page" })).toHaveTextContent(
      "Requirement open",
    );
    const rows = canvas.getAllByRole("link");
    await expect(rows.filter((row) => row.tabIndex === 0)).toHaveLength(1);
    (rows[0] as HTMLElement).focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(rows[1]).toHaveFocus();
  },
};

/** From the page, before any row has focus, j and k move through the requirements; / is left to the page. */
export const KeyboardFromThePage: Story = {
  play: async ({ canvas, userEvent }) => {
    const rows = canvas.getAllByRole("link");
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("j");
    await expect(rows[0]).toHaveFocus();
    await expect(rows[0]).toHaveAttribute("data-active");
    await userEvent.keyboard("j");
    await expect(rows[1]).toHaveFocus();
    await expect(rows[0]).not.toHaveAttribute("data-active");
    await expect(rows[1]).toHaveAttribute("data-active");
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("/");
    await expect(document.body).toHaveFocus();
    await userEvent.keyboard("k");
    await expect(rows[0]).toHaveFocus();
  },
};

/**
 * A requirement's menu, by Shift with F10 on the current row: open it, decide on it, which opens it
 * with focus on the decision, and copy its link.
 */
export const ContextMenuOnARow: Story = {
  name: "Context menu on a row",
  args: { detail },
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("jj");
    await expect(canvas.getByRole("link", { name: /^Budget review/ })).toHaveFocus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    const menu = within(await screen.findByRole("menu"));
    await waitFor(() =>
      expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
        "Open",
        "Decide on Budget review",
        "Copy link",
      ]),
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  },
};
