import { Button } from "@ofrecord/ui/components/button";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";
import { ApiError } from "@/lib/api";
import { expectStill, openSheet } from "@/testing/stability";
import { ConfirmDialog } from "./confirm-dialog";

/** A page's act that asks first: its button stays where it is while the question is over the page. */
function Asks({
  onConfirm,
  reason,
  refusal,
  pending = false,
}: {
  onConfirm: (reason: string) => void;
  reason?: string;
  refusal?: ApiError | undefined;
  pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-4 p-4">
      <p>Purchasing</p>
      <ConfirmDialog
        open={open}
        onOpen={() => setOpen(true)}
        onCancel={() => setOpen(false)}
        trigger={
          <Button variant="outline" className="self-start">
            Archive project
          </Button>
        }
        text="Archiving closes the project to new cases. Its record stays."
        action="Archive project"
        reason={reason}
        error={refusal}
        pending={pending}
        onConfirm={onConfirm}
      />
      <p>Below the act</p>
    </div>
  );
}

const meta = {
  // Also run at full motion, the layers' enter and exit with it (vitest.config.ts, "motion stories").
  tags: ["motion"],
  title: "Layers/Confirm dialog",
  component: Asks,
  args: { onConfirm: fn() },
} satisfies Meta<typeof Asks>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The act opens the question over the page, nothing moving; it states the consequence; Cancel has
 * focus, so Enter on it never sends; Escape closes it and focus is back on the act.
 */
export const Asked: Story = {
  play: async ({ canvas, args }) => {
    const act = canvas.getByRole("button", { name: "Archive project" });
    await expectStill(act, "press");
    const dialog = await screen.findByRole("alertdialog", { name: "Archive project?" });
    await expect(dialog).toHaveAccessibleDescription(/closes the project to new cases/);
    await expect(act).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(act).toHaveFocus());
    await expect(args.onConfirm).not.toHaveBeenCalled();
  },
};

/** The act, red, sends; with a Reason field, what was typed goes with it. */
export const WithReason: Story = {
  args: { reason: "Reason (optional)" },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Archive project" }));
    await userEvent.type(await screen.findByLabelText("Reason (optional)"), "Merged into Grants");
    const send = within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Archive project",
    });
    await expect(send).toHaveAttribute("data-variant", "destructive");
    await userEvent.click(send);
    await expect(args.onConfirm).toHaveBeenCalledWith("Merged into Grants");
  },
};

/** A refused reason's problem shows at the Reason field and clears as it is typed in (IN-5). */
export const ReasonProblemClearsAsTyped: Story = {
  args: {
    reason: "Reason (optional)",
    refusal: new ApiError(400, {
      error: { code: "invalid", message: "The request is not valid.", request_id: null },
      issues: [{ path: ["reason"], message: "Sentinel use 500 characters or fewer." }],
    }),
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Archive project" }));
    const reason = await screen.findByLabelText("Reason (optional)");
    await expect(reason).toHaveAccessibleDescription("Sentinel use 500 characters or fewer.");
    await expect(screen.queryByText("The request is not valid.")).toBeNull();
    await userEvent.type(reason, "Merged");
    await waitFor(() => expect(reason).not.toHaveAttribute("aria-invalid"));
    await expect(screen.queryByText("The request is not valid.")).toBeNull();
  },
};

/** The server's refusal of the archive, which no field shows. */
const refusedArchive = new ApiError(409, {
  error: {
    code: "refused",
    message: "Purchasing has open cases. Close them first.",
    request_id: null,
  },
});

/**
 * A refusal no field shows is drawn above the Reason field, at the top of what is asked, as a
 * layer's form draws it (IN-5).
 */
export const RefusalAboveTheReason: Story = {
  args: { refusal: refusedArchive, reason: "Reason" },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Archive project" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    const alert = await dialog.findByRole("alert");
    const field = dialog.getByRole("textbox", { name: "Reason" });
    await expect(
      alert.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  },
};

/** The server's refusal shows inside the question, which stays open. */
export const Refused: Story = {
  args: { refusal: refusedArchive },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Archive project" }));
    const dialog = await screen.findByRole("alertdialog");
    await expect(await screen.findByRole("alert")).toHaveTextContent("has open cases");
    await expect(dialog).toContainElement(screen.getByRole("alert"));
  },
};

/** On a phone it is a sheet at the foot of the screen. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const sheet = await openSheet(
      canvas.getByRole("button", { name: "Archive project" }),
      "alertdialog",
    );
    await expect(within(sheet).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    await expect(Math.round(sheet.getBoundingClientRect().width)).toBe(window.innerWidth);
  },
};

/**
 * The stray click of the press that opened it (a phone's menu item acts as the finger lifts) is
 * dropped on the act and on Cancel alike; a press that begins in the dialog counts.
 */
export const TapThrough: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Archive project" }));
    const dialog = await screen.findByRole("alertdialog");
    const send = within(dialog).getByRole("button", { name: "Archive project" });
    send.click();
    within(dialog).getByRole("button", { name: "Cancel" }).click();
    await expect(args.onConfirm).not.toHaveBeenCalled();
    await expect(screen.getByRole("alertdialog")).toBe(dialog);
    await userEvent.click(send);
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
};

/**
 * Activation by a key passes at once, as a person on a keyboard presses Tab then Enter. The keys
 * wait for Cancel's focus, which the dialog gives a frame after it opens: under load a story that
 * pressed Tab before that frame tabbed from the page's act, and Enter sent nothing.
 */
export const KeyboardClick: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Archive project" }));
    await screen.findByRole("alertdialog");
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await userEvent.keyboard("{Tab}{Enter}");
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
};

/** While the act is out, Escape and Cancel wait for its answer: what was asked for is being done. */
export const WhileSending: Story = {
  args: { pending: true },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Archive project" }));
    const dialog = await screen.findByRole("alertdialog");
    await expect(within(dialog).getByRole("button", { name: "Sending" })).toBeInTheDocument();
    await expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect(screen.getByRole("alertdialog")).toBe(dialog);
    await expect(args.onConfirm).not.toHaveBeenCalled();
  },
};
