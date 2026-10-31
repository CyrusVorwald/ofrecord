import { Button } from "@ofrecord/ui/components/button";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import { TextField } from "@/components/fields";
import { expectStill, openSheet } from "@/testing/stability";
import { AnchoredForm } from "./anchored-form";

/** A row's act of one field, Set code, opened beside its button with the rows around it still. */
function Row({ onSend }: { onSend: (code: string) => void }) {
  const [open, setOpen] = useState(false);
  const form = useForm({
    defaultValues: { code: "" },
    onSubmit: ({ value }) => {
      onSend(value.code);
      setOpen(false);
    },
  });
  return (
    <ul className="flex flex-col gap-2 p-4">
      <li>Riley Requester</li>
      <li className="flex items-center gap-2">
        Pat Vendor
        <AnchoredForm
          open={open}
          onOpenChange={setOpen}
          trigger={<Button variant="outline">Set code</Button>}
          title="Set an access code"
          description="Pat types it to open the emailed page."
          form={form}
          act="Set code"
          pending={false}
        >
          <form.Field name="code">
            {(field) => (
              <TextField
                id="access-code"
                label="Code"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                problem={undefined}
              />
            )}
          </form.Field>
        </AnchoredForm>
      </li>
      <li>Sam Lee</li>
    </ul>
  );
}

const meta = {
  // Also run at full motion, the layers' enter and exit with it (vitest.config.ts, "motion stories").
  tags: ["motion"],
  title: "Layers/Anchored form",
  component: Row,
  args: { onSend: fn() },
} satisfies Meta<typeof Row>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The popover opens beside its control, which stays where it is and says it is open; focus is in
 * its field; Cmd or Ctrl with Enter sends; Escape closes it and focus is back on the control.
 */
export const Opens: Story = {
  play: async ({ canvas, args }) => {
    const control = canvas.getByRole("button", { name: "Set code" });
    await expectStill(control, "press");
    await expect(control).toHaveAttribute("aria-expanded", "true");
    const code = await screen.findByLabelText("Code");
    await waitFor(() => expect(code).toHaveFocus());
    await userEvent.type(code, "4417");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await expect(args.onSend).toHaveBeenCalledWith("4417");
    await waitFor(() => expect(control).toHaveFocus());
    await userEvent.click(control);
    await screen.findByLabelText("Code");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByLabelText("Code")).not.toBeInTheDocument());
    await waitFor(() => expect(control).toHaveFocus());
  },
};

/** On a phone the same form is a sheet at the foot of the screen. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const sheet = await openSheet(
      canvas.getByRole("button", { name: "Set code" }),
      "dialog",
      "Set an access code",
    );
    await expect(sheet).toContainElement(screen.getByLabelText("Code"));
  },
};
