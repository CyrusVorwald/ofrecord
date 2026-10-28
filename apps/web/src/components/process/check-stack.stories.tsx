import type { ProcessDefinition } from "@ofrecord/schemas";
import type { StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { json } from "@/testing/fixtures";
import {
  editorApi as api,
  editorMeta,
  opened,
  openIntake,
  purchaseDefinition,
  sentinelOutcomes,
  sentinelSentences,
  vendorNamed,
} from "@/testing/stories";

const meta = { title: "Process/Check stack", ...editorMeta() };
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * With no check, a place's stack is Add check alone, which adds an empty check that advises and
 * opens it with focus on its name; the documents the requirements ask for each have a stack.
 */
export const EmptyWithAddCheck: Story = {
  play: async ({ canvas }) => {
    await openIntake(canvas);
    const intake = within(await canvas.findByRole("group", { name: "Checks on the intake form" }));
    await expect(intake.queryByRole("button", { name: /Advise$/ })).toBeNull();
    const documents = within(canvas.getByRole("region", { name: "Documents" }));
    await expect(documents.getByRole("group", { name: "Sentinel quote" })).toBeVisible();
    await expect(documents.getByRole("group", { name: "justification" })).toBeVisible();
    await userEvent.click(intake.getByRole("button", { name: "Add check" }));
    const added = opened(canvas, "Unnamed check");
    await waitFor(() => expect(added.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await expect(added.getByRole("combobox", { name: "Setting" })).toHaveValue("advise");
    await expect(added.getByRole("combobox", { name: "Answer type" })).toHaveValue("yes_no");
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(intake.getByRole("button", { name: "Add check" })).toHaveFocus());
  },
};

const withCheck: ProcessDefinition = {
  ...purchaseDefinition,
  forms: [{ form: "purchase-request", checks: [vendorNamed] }],
};
const unavailable = "Sentinel checks are unavailable in this deployment.";

/**
 * Where the check says no check runs, its line stands once, at the editor's head, and Add check
 * stays, since a definition with checks still saves.
 */
export const Unavailable: Story = {
  beforeEach: api(
    [
      [
        /POST .*\/process-check$/,
        () =>
          json(200, {
            findings: [],
            blocking: false,
            sentences: sentinelSentences(withCheck),
            outcomes: sentinelOutcomes(withCheck),
            changes: [],
            change_parts: [],
            checks_unavailable: unavailable,
            starts_with: null,
            role_holders: {},
          }),
      ],
    ],
    { draft: withCheck },
  ),
  play: async ({ canvas }) => {
    await openIntake(canvas);
    await expect(await canvas.findByText(unavailable)).toBeVisible();
    await expect(canvas.getAllByText(unavailable)).toHaveLength(1);
    const intake = within(canvas.getByRole("group", { name: "Checks on the intake form" }));
    await expect(intake.getByRole("button", { name: "Add check" })).toBeEnabled();
  },
};
