import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { CASE_ID, caseQueries, PROJECT_ID } from "@/testing/stories";
import { QuoteDialog } from "./reference-picker";

const POLICY = "0190a000-0000-7000-8000-00000000f001";
const target = {
  target_kind: "policy_version" as const,
  target_id: POLICY,
  target_version: 3,
  target_block_id: null,
  label: "Procurement policy, version 3",
  detail: null,
  quotable: true,
  href: null,
};

const meta = {
  title: "Pages/Quote",
  component: QuoteDialog,
  args: {
    at: { project_id: PROJECT_ID, case_id: CASE_ID },
    target,
    onCite: () => {},
    onClose: () => {},
  },
  parameters: {
    queries: [
      ...caseQueries(),
      [
        keys.referenceTargets(CASE_ID, { kind: "policy_version", id: POLICY }),
        { ...target, text: "Sentinel two written quotes are required above 10000." },
      ],
    ],
  },
} satisfies Meta<typeof QuoteDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The source's text to select a passage from; nothing selected, so only the whole may be cited. */
export const Choosing: Story = {
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body);
    await expect(
      await dialog.findByRole("textbox", { name: "Text of Procurement policy, version 3" }),
    ).toHaveValue("Sentinel two written quotes are required above 10000.");
    await expect(dialog.getByRole("button", { name: "Quote passage" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(dialog.getByRole("button", { name: "Cite whole" })).toBeEnabled();
  },
};

/** A passage selected: how much is quoted, and Quote passage offered. */
export const Selected: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const dialog = within(canvasElement.ownerDocument.body);
    const field = await dialog.findByRole("textbox", {
      name: "Text of Procurement policy, version 3",
    });
    await expect(field).toHaveValue("Sentinel two written quotes are required above 10000.");
    field.focus();
    (field as HTMLTextAreaElement).setSelectionRange(0, 8);
    await userEvent.keyboard("{Shift}");
    await waitFor(() => expect(dialog.getByText("Quoting 8 characters.")).toBeVisible());
    await expect(dialog.getByRole("button", { name: "Quote passage" })).toBeEnabled();
  },
};
