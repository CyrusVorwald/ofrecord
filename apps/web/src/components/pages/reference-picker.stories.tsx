import { Button } from "@ofrecord/ui/components/button";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { CASE_ID, caseQueries, mockApi, never, PROJECT_ID } from "@/testing/stories";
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

type Page = ReturnType<typeof within>;

/** The source's text field, holding `value`, with its first `length` characters selected. */
async function selectIn(
  page: Page,
  userEvent: { keyboard: (keys: string) => Promise<void> },
  value: string,
  length: number,
) {
  const field = await page.findByRole("textbox", { name: "Text of Procurement policy, version 3" });
  await expect(field).toHaveValue(value);
  field.focus();
  (field as HTMLTextAreaElement).setSelectionRange(0, length);
  await userEvent.keyboard("{Shift}");
}

const SOURCE = "Sentinel two written quotes are required above 10000.";

/** Quote passage, which a story expects disabled. */
const expectNoQuote = (page: Page) =>
  expect(page.getByRole("button", { name: "Quote passage" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );

/** A passage selected: how much is quoted, and Quote passage offered. */
export const Selected: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const dialog = within(canvasElement.ownerDocument.body);
    await selectIn(dialog, userEvent, SOURCE, 8);
    await waitFor(() => expect(dialog.getByText("Quoting 8 characters.")).toBeVisible());
    await expect(dialog.getByRole("button", { name: "Quote passage" })).toBeEnabled();
  },
};

const at = { project_id: PROJECT_ID, case_id: CASE_ID };

/** The dialog opened from a button, as the editor opens it, and closed by a quote. */
function Reopening() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Cite the policy</Button>
      <QuoteDialog
        at={at}
        target={open ? target : null}
        onCite={() => setOpen(false)}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

/** A passage quoted, then the same source cited again: it opens with nothing selected. */
export const QuoteSameSourceTwice: Story = {
  render: () => <Reopening />,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole("button", { name: "Cite the policy" }));
    await selectIn(page, userEvent, SOURCE, 8);
    await waitFor(() => expect(page.getByText("Quoting 8 characters.")).toBeVisible());
    await userEvent.click(page.getByRole("button", { name: "Quote passage" }));
    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
    await userEvent.click(page.getByRole("button", { name: "Cite the policy" }));
    await waitFor(() => expect(page.getByText("Nothing selected.")).toBeVisible());
    await expectNoQuote(page);
  },
};

/** While the source is read, "Reading…" cannot be quoted. */
export const QuoteWhileReading: Story = {
  parameters: { queries: caseQueries() },
  beforeEach: () => mockApi([[/GET .*\/reference-targets\//, never]]),
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    await selectIn(page, userEvent, "Reading…", 4);
    await waitFor(() => expect(page.getByText("Nothing selected.")).toBeVisible());
    await expectNoQuote(page);
  },
};
