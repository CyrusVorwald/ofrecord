import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import { caseQueries, mockApi, storyCase } from "@/testing/stories";
import { AccessCodes } from "./access-codes";

const DANA = "0190a000-0000-7000-8000-0000000000d1";
const code = (state: "unset" | "set" | "locked", maySet = true, waiting = false) => ({
  actor_id: DANA,
  name: "Dana Reyes",
  state,
  set_by_name: state === "unset" ? null : "Avery Admin",
  set_at: state === "unset" ? null : "2026-10-21T14:05:00.000Z",
  waiting,
  may_set: maySet,
});
const detailWith = (c: ReturnType<typeof code>) => storyCase({ access_codes: [c] });

const meta = {
  title: "Case/Access codes",
  component: AccessCodes,
  parameters: { queries: caseQueries() },
  args: { detail: detailWith(code("unset")), actorIds: [DANA] },
  decorators: [
    (Story) => (
      <div className="max-w-md p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AccessCodes>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Presses Set code: its popover and the code's field. */
async function openSetCode(
  canvas: ReturnType<typeof within>,
  userEvent: Parameters<NonNullable<Story["play"]>>[0]["userEvent"],
) {
  await userEvent.click(canvas.getByRole("button", { name: "Set code" }));
  const open = await layer();
  return { open, field: open.getByRole("textbox", { name: "Access code" }) };
}

/** Set code's popover, once it has opened beside its button. */
const layer = async () => {
  const found = await screen.findByRole("dialog", { name: "Access code for Dana Reyes" });
  await waitFor(() => expect(found).toBeVisible());
  return within(found);
};

/** None set: who needs one, and Set code for whoever may set it. */
export const NotSet: Story = {
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Dana Reyes needs an access code before they can open this."),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Set code" })).toBeEnabled();
  },
};

/** An ask of theirs is open and its email waits for the code. */
export const EmailWaits: Story = {
  args: { detail: detailWith(code("unset", true, true)) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Dana Reyes needs an access code. Their email waits for it."),
    ).toBeVisible();
  },
};

/** Set code fills in a generated code of clear characters, and Generate makes another. */
export const Generated: Story = {
  play: async ({ canvas, userEvent }) => {
    const { open, field } = await openSetCode(canvas, userEvent);
    const first = (field as HTMLInputElement).value;
    await expect(first).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
    await userEvent.click(open.getByRole("button", { name: "Generate" }));
    await expect((field as HTMLInputElement).value).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
  },
};

/**
 * The task to set the code, or a case just started, opens the field with a code filled in and
 * focused, so Set code is the one press (wave 7).
 */
export const OpenOnArrival: Story = {
  args: { detail: detailWith(code("unset", true, true)), openFirst: true },
  play: async () => {
    const open = await layer();
    const field = open.getByRole("textbox", { name: "Access code" });
    await waitFor(() => expect(field).toHaveFocus());
    await expect((field as HTMLInputElement).value).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
    await expect(open.getByRole("button", { name: "Set code" })).toBeEnabled();
  },
};

/** Opening on arrival leaves a code already set closed. */
export const OpenOnArrivalSet: Story = {
  args: { detail: detailWith(code("set")), openFirst: true },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("textbox")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Set a new code" })).toBeVisible();
  },
};

/** Opening on arrival opens nothing for a reader who may not set the code, and offers no Set code. */
export const OpenOnArrivalMayNotSet: Story = {
  args: { detail: detailWith(code("unset", false, true)), openFirst: true },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("textbox")).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Set code" })).toBeNull();
    await expect(
      canvas.getByText("Dana Reyes needs an access code. Their email waits for it."),
    ).toBeVisible();
  },
};

/** Set: by whom and when, and a new one may be set. */
export const AlreadySet: Story = {
  args: { detail: detailWith(code("set")) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(/^Dana Reyes's access code was set by Avery Admin on 21 October 2026\.$/),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Set a new code" })).toBeVisible();
  },
};

/** Locked after five wrong codes, for a reader who may not set one: the line alone. */
export const LockedReadOnly: Story = {
  args: { detail: detailWith(code("locked", false)) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(/so it is locked\. Set a new one to let them in\.$/),
    ).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

/** A code the server refuses: the problem at the field, which says how to give it. */
export const Refused: Story = {
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/access-codes\//,
        () =>
          json(
            400,
            failure("invalid", "The request is not valid.", {
              issues: [
                {
                  path: ["code"],
                  message: "Use 6 to 32 letters and digits. Spaces and dashes are left out.",
                },
              ],
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const { open, field } = await openSetCode(canvas, userEvent);
    await expect(field).toHaveAccessibleDescription(
      "A new one is filled in; change it if you like, 6 to 32 letters and digits. Give it to Dana Reyes by phone or in person. OfRecord never emails it.",
    );
    await userEvent.clear(field);
    await userEvent.type(field, "12");
    await userEvent.click(open.getByRole("button", { name: "Set code" }));
    await expect(
      await open.findByText("Use 6 to 32 letters and digits. Spaces and dashes are left out."),
    ).toBeVisible();
    await expect(field).toHaveAttribute("aria-invalid", "true");
  },
};

/** A refused code's problem clears as the code is typed again (IN-5). */
export const RefusedCodeClearsAsTyped: Story = {
  ...Refused,
  play: async (context) => {
    await Refused.play?.(context);
    const field = (await layer()).getByRole("textbox", { name: "Access code" });
    await context.userEvent.type(field, "3456");
    await waitFor(() => expect(field).not.toHaveAttribute("aria-invalid"));
    await expect(screen.queryByText("The request is not valid.")).toBeNull();
  },
};

/** Set: the popover closes, the code is gone from the page, and the line says how to give it. */
export const Saved: Story = {
  beforeEach: () => mockApi([[/POST .*\/access-codes\//, () => json(200, code("set"))]]),
  args: { detail: detailWith(code("unset")) },
  play: async ({ canvas, userEvent }) => {
    const { open, field } = await openSetCode(canvas, userEvent);
    await userEvent.clear(field);
    await userEvent.type(field, "RIVER42");
    await userEvent.click(open.getByRole("button", { name: "Set code" }));
    await expect(
      await canvas.findByText(
        "Access code set. Give it to Dana Reyes by phone or in person. OfRecord never emails it.",
      ),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    await expect(screen.queryByDisplayValue("RIVER42")).toBeNull();
  },
};
