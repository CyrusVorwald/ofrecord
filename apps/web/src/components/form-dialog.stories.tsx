import { Button } from "@ofrecord/ui/components/button";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";
import { TextField } from "@/components/fields";
import { ApiError } from "@/lib/api";
import { KEY_MS, OPENED_BY_RELEASE_MS } from "@/lib/stray-press";
import {
  expectCoarse,
  expectStill,
  expectTitleClearOf,
  expectTouchClose,
  openSheet,
  settled,
} from "@/testing/stability";
import { offline } from "@/testing/stories";
import { DialogForm, FormDialog, headerActionPlace } from "./form-dialog";

/** A list with its page action above it, as a settings section has: the action opens the dialog. */
function Section({
  onSend,
  refusal,
  long = false,
}: {
  onSend: (value: { name: string; slug: string }) => unknown;
  refusal?: ApiError | undefined;
  /** A form taller than the dialog, which scrolls, refused when sent with what no field shows. */
  long?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // What the form is about, as a case is to a dialog kept on its page while j moves to the next.
  const [subject, setSubject] = useState("case-1");
  return (
    <div className="flex flex-col gap-4 p-4">
      <Button variant="ghost" className="self-start" onClick={() => setSubject("case-2")}>
        Next case
      </Button>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        subject={subject}
        title="New project"
        size="sm"
        trigger={
          <Button variant="outline" className="self-start">
            New project
          </Button>
        }
      >
        <ProjectForm onSend={onSend} refusal={refusal} long={long} />
      </FormDialog>
      <ul aria-label="Projects" className="flex flex-col">
        <li>Purchasing</li>
        <li>Grants</li>
      </ul>
    </div>
  );
}

/** The notes a long form asks for besides its name and slug, so it is taller than the dialog. */
const NOTES = Array.from({ length: 12 }, (_, i) => `Note ${i + 1}`);

function ProjectForm({
  onSend,
  refusal,
  long,
}: {
  onSend: (value: { name: string; slug: string }) => unknown;
  refusal?: ApiError | undefined;
  long: boolean;
}) {
  // Pending while the send is out, as a write's `isPending` is.
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState<ApiError | undefined>();
  const form = useForm({
    defaultValues: { name: "", slug: "" },
    onSubmit: async ({ value }) => {
      setPending(true);
      try {
        await onSend(value);
        if (long)
          setRefused(
            new ApiError(403, {
              error: {
                code: "not_permitted",
                message: "You may not create a project here.",
                request_id: null,
              },
            }),
          );
      } finally {
        setPending(false);
      }
    },
  });
  return (
    <DialogForm
      form={form}
      label="New project"
      act="Create project"
      pending={pending}
      error={refusal ?? refused}
    >
      <form.Field name="name">
        {(field) => (
          <TextField
            id="project-name"
            label="Name"
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
          />
        )}
      </form.Field>
      <form.Field name="slug">
        {(field) => (
          <TextField
            id="project-slug"
            label="Slug"
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
          />
        )}
      </form.Field>
      {long && NOTES.map((note) => <TextField key={note} id={note} label={note} />)}
    </DialogForm>
  );
}

const meta = {
  // Also run at full motion, the layers' enter and exit with it (vitest.config.ts, "motion stories").
  tags: ["motion"],
  title: "Layers/Form dialog",
  component: Section,
  args: { onSend: fn() },
} satisfies Meta<typeof Section>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The page action opens the dialog over the list, nothing on the page moving; focus is in the first
 * field; Cmd or Ctrl with Enter sends what was typed; Escape closes it and focus is back on the
 * action.
 */
export const Opens: Story = {
  play: async ({ canvas, args }) => {
    const action = canvas.getByRole("button", { name: "New project" });
    await expectStill(action, "press");
    await screen.findByRole("dialog", { name: "New project" });
    await expect(action).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveFocus());
    await userEvent.type(screen.getByLabelText("Name"), "Fleet");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(args.onSend).toHaveBeenCalledWith({ name: "Fleet", slug: "" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(action).toHaveFocus());
  },
};

/**
 * Escape, or a press outside, closes it and keeps what was typed for the next open; Cancel
 * discards it. Each returns focus to the action.
 */
export const Cancel: Story = {
  play: async ({ canvas, args }) => {
    const action = canvas.getByRole("button", { name: "New project" });
    await userEvent.click(action);
    await userEvent.type(await screen.findByLabelText("Name"), "Fleet");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(action).toHaveFocus());
    await userEvent.click(action);
    await expect(await screen.findByLabelText("Name")).toHaveValue("Fleet");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(action).toHaveFocus());
    await expect(args.onSend).not.toHaveBeenCalled();
    await userEvent.click(action);
    await expect(await screen.findByLabelText("Name")).toHaveValue("");
  },
};

/**
 * A click that is the stray of the press that opened the dialog (a phone's menu item acts as the
 * finger lifts, and the click lands on the sheet it opened) is dropped, on Cancel as on the act;
 * a key's activation in the same moment passes.
 */
export const StrayClick: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    const dialog = await screen.findByRole("dialog");
    within(dialog).getByRole("button", { name: "Cancel" }).click();
    await expect(screen.getByRole("dialog")).toBe(dialog);
    within(dialog).getByRole("button", { name: "Create project" }).focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(args.onSend).toHaveBeenCalledOnce());
  },
};

/**
 * One send at a time: Cmd or Ctrl with Enter pressed twice while the first send is out sends once,
 * and while it is out Escape and Cancel do not close the dialog, which says Sending.
 */
export const SendsOnce: Story = {
  args: { onSend: fn(() => new Promise(() => {})) },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    await userEvent.type(await screen.findByLabelText("Name"), "Fleet");
    await userEvent.keyboard("{Meta>}{Enter}{Enter}{/Meta}");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(args.onSend).toHaveBeenCalledOnce());
    const dialog = screen.getByRole("dialog");
    await expect(within(dialog).getByRole("button", { name: "Sending" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    await expect(screen.getByRole("dialog")).toBe(dialog);
    await expect(args.onSend).toHaveBeenCalledOnce();
  },
};

/**
 * Opened by a key, or by assistive technology, no pointer was lifted: a virtual click (no pointer,
 * no key) on the act at once is the person's and sends.
 */
export const VirtualClick: Story = {
  play: async ({ canvas, args }) => {
    // No pointer lifted lately, as for a person on a keyboard or a screen reader: the story's
    // own clicks before it fall outside the window in which a release opens a layer. Time is the
    // thing tested here, so these two waits stay waits, named for the windows they pass.
    await new Promise((done) => setTimeout(done, OPENED_BY_RELEASE_MS + 100));
    canvas.getByRole("button", { name: "New project" }).focus();
    await userEvent.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    // Past the moment in which a click is the Enter's own activation, and still inside the time a
    // layer opened by a release would ignore it: only a layer opened by no release takes it.
    await new Promise((done) => setTimeout(done, KEY_MS + 50));
    within(dialog).getByRole("button", { name: "Create project" }).click();
    await waitFor(() => expect(args.onSend).toHaveBeenCalledOnce());
  },
};

/** The server's refusal that no field shows is said inside the dialog. */
export const Refused: Story = {
  args: {
    refusal: new ApiError(409, {
      error: { code: "conflict", message: "A project with this slug exists.", request_id: null },
    }),
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    const dialog = await screen.findByRole("dialog");
    await expect(await screen.findByRole("alert")).toHaveTextContent(
      "A project with this slug exists.",
    );
    await expect(dialog).toContainElement(screen.getByRole("alert"));
  },
};

/** The refusal no field shows is drawn at the top of the form, before its first field (IN-5). */
export const FieldlessRefusalAtTheTop: Story = {
  args: { refusal: Refused.args?.refusal },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    const dialog = within(await screen.findByRole("dialog"));
    const alert = await dialog.findByRole("alert");
    const first = dialog.getByRole("textbox", { name: "Name" });
    await expect(
      alert.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  },
};

/**
 * In a dialog taller than the screen, sent from its foot, the refusal no field shows is drawn at
 * the top and scrolled into view above the sticky footer, focus left on the act so a retry is one
 * press.
 */
export const AFieldlessRefusalInALongDialogIsInView: Story = {
  args: { long: true },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    const popup = await screen.findByRole("dialog");
    await waitFor(() => expect(popup.scrollHeight).toBeGreaterThan(popup.clientHeight));
    popup.scrollTop = popup.scrollHeight;
    const act = within(popup).getByRole("button", { name: "Create project" });
    await userEvent.click(act);
    const alert = await within(popup).findByRole("alert");
    await expect(alert).toHaveTextContent("You may not create a project here.");
    // In view: inside the dialog's box and above its sticky footer, which would cover it.
    const footer = act.closest("[data-slot=dialog-footer]") as HTMLElement;
    await waitFor(() => {
      const shown = popup.getBoundingClientRect();
      const at = alert.getBoundingClientRect();
      expect(at.top).toBeGreaterThanOrEqual(shown.top);
      expect(at.bottom).toBeLessThanOrEqual(footer.getBoundingClientRect().top);
    });
    await expect(act).toHaveFocus();
  },
};

/** Offline, the act is disabled and says why. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New project" }));
    const act = await screen.findByRole("button", { name: "Create project" });
    await expect(act).toHaveAttribute("aria-disabled", "true");
    await expect(act).toHaveAccessibleDescription(/offline/);
  },
};

/** On a phone it is a sheet at the foot of the screen, full width, its act in view. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const sheet = await openSheet(canvas.getByRole("button", { name: "New project" }), "dialog");
    await expect(sheet.getBoundingClientRect().width).toBe(window.innerWidth);
    const act = within(sheet).getByRole("button", { name: "Create project" });
    await expect(act.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
  },
};

/** Opens the dialog and sends "Fleet": the dialog, once it says Sending. */
async function sendingFleet(canvas: ReturnType<typeof within>) {
  await userEvent.click(canvas.getByRole("button", { name: "New project" }));
  const dialog = await screen.findByRole("dialog", { name: "New project" });
  await userEvent.type(screen.getByLabelText("Name"), "Fleet");
  await userEvent.click(within(dialog).getByRole("button", { name: "Create project" }));
  await within(dialog).findByRole("button", { name: "Sending" });
  return dialog;
}

/**
 * Back while the act is out leaves the dialog open, and its history entry back in place, so the
 * next Back still finds it rather than leaving the page (review M4).
 */
export const BackWhileSending: Story = {
  name: "Back while sending",
  args: { onSend: fn(() => new Promise(() => {})) },
  play: async ({ canvas }) => {
    const dialog = await sendingFleet(canvas);
    const mark = window.history.state?.ofrecordLayer;
    await expect(mark).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(window.history.state?.ofrecordLayer).toBe(mark));
    await expect(dialog).toBeVisible();
  },
};

/** Lets the send `answerLater` holds answer, refused. */
let refuse = () => {};
/** A send held until `refuse`, then refused, as the server refusing it. */
const answerLater = () =>
  new Promise<void>((_, reject) => {
    refuse = () => reject(new Error("Refused."));
  });

/**
 * Sends, does `whileSending` while the send is out, then lets the send be refused: the dialog stays
 * open on its form, and Escape pressed at once, as the form is drawn again, closes it.
 */
async function escapeOnceAnswered(
  canvas: ReturnType<typeof within>,
  whileSending: () => Promise<void> = async () => {},
) {
  const dialog = await sendingFleet(canvas);
  await whileSending();
  await expect(screen.getByRole("dialog", { name: "New project" })).toBe(dialog);
  refuse();
  await within(dialog).findByRole("button", { name: "Create project" });
  await expect(dialog).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

/**
 * The dialog refuses to close only while its form is sending, as the form draws it: Escape pressed
 * the moment the answer is drawn closes it, not a render later.
 */
export const EscapeAsTheAnswerIsDrawn: Story = {
  args: { onSend: fn(answerLater) },
  play: async ({ canvas }) => {
    await escapeOnceAnswered(canvas);
  },
};

/**
 * Escape and a press outside are refused while the form is sending, and Escape closes the dialog
 * as soon as the answer is drawn (bulk-decide.stories.tsx, Escape while sending).
 */
export const EscapeWhileSendingThenOnceAnswered: Story = {
  args: { onSend: fn(answerLater) },
  play: async ({ canvas }) => {
    await escapeOnceAnswered(canvas, async () => {
      await userEvent.keyboard("{Escape}");
      // A press outside the dialog, on the page under it.
      await userEvent.setup({ pointerEventsCheck: 0 }).click(document.body);
    });
  },
};

/**
 * What was typed is kept through Escape for its own subject only: a dialog kept on the page while
 * the subject changes (j to the next case) opens empty for the next (review M1).
 */
export const NextSubject: Story = {
  name: "A new subject starts empty",
  play: async ({ canvas }) => {
    const action = canvas.getByRole("button", { name: "New project" });
    await userEvent.click(action);
    const name = await screen.findByLabelText("Name");
    await userEvent.type(name, "Case one's words");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(action);
    await expect(await screen.findByLabelText("Name")).toHaveValue("Case one's words");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Next case" }));
    await userEvent.click(action);
    await expect(await screen.findByLabelText("Name")).toHaveValue("");
  },
};

const LONG_TITLE = "Purchase request for the regional office's replacement network equipment";

function LongTitle({ action }: { action?: boolean }) {
  return (
    <FormDialog
      open
      onOpenChange={() => {}}
      title={LONG_TITLE}
      headerAction={
        action && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Expand"
            className={headerActionPlace}
          />
        )
      }
    >
      <p>Body</p>
    </FormDialog>
  );
}

const titleClearsClose = async () => {
  const dialog = await screen.findByRole("dialog");
  await expectTitleClearOf(
    within(dialog).getByRole("heading"),
    within(dialog).getByRole("button", { name: "Close" }),
  );
};

/** A title long enough to reach Close stops short of it, on a phone (PH-3) and from 768 px. */
export const LongTitleClearsClose: StoryObj = {
  tags: ["touch", "touch-motion"],
  globals: { viewport: { value: "phone" } },
  render: () => <LongTitle />,
  play: titleClearsClose,
};

export const LongTitleClearsCloseFromATablet: StoryObj = {
  globals: { viewport: { value: "wide" } },
  render: () => <LongTitle />,
  play: titleClearsClose,
};

const actionClearsClose = async () => {
  const dialog = await screen.findByRole("dialog");
  const heading = within(dialog).getByRole("heading");
  const close = within(dialog).getByRole("button", { name: "Close" });
  const action = within(dialog).getByRole("button", { name: "Expand" });
  await expectTitleClearOf(heading, close);
  await expectTitleClearOf(heading, action);
  // A button beside Close, neither on the other: Expand's own check of Close's box.
  await expectTitleClearOf(action, close);
};

/** A header's action stands beside Close, and the title stops short of both, at either width. */
export const HeaderActionClearsCloseOnAPhone: StoryObj = {
  tags: ["touch", "touch-motion"],
  globals: { viewport: { value: "phone" } },
  render: () => <LongTitle action />,
  play: actionClearsClose,
};

export const HeaderActionClearsCloseFromATablet: StoryObj = {
  globals: { viewport: { value: "wide" } },
  render: () => <LongTitle action />,
  play: actionClearsClose,
};

/** Under a coarse pointer a tablet's Close is the touch size, and the title and the action clear it. */
const underTouch = (clears: () => Promise<void>) => async () => {
  await expectCoarse(1024);
  const dialog = await screen.findByRole("dialog");
  await settled(dialog);
  await expectTouchClose(within(dialog).getByRole("button", { name: "Close" }));
  await clears();
};

export const LongTitleClearsCloseOnATouchTablet: StoryObj = {
  tags: ["touch", "touch-motion"],
  globals: { viewport: { value: "tablet" } },
  render: () => <LongTitle />,
  play: underTouch(titleClearsClose),
};

export const HeaderActionClearsCloseOnATouchTablet: StoryObj = {
  tags: ["touch", "touch-motion"],
  globals: { viewport: { value: "tablet" } },
  render: () => <LongTitle action />,
  play: underTouch(actionClearsClose),
};
