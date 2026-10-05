import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { commentList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import { CASE_ID, caseQueries, commenter, mockApi, storyCase } from "@/testing/stories";
import { CommentComposer } from "./comment-composer";

const listKey = commentList(CASE_ID).queryKey;

/** Pastes plain text into the field, as a person pastes markdown copied from elsewhere. */
async function paste(field: HTMLElement, text: string) {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  field.focus();
  field.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
  );
}

const field = async (canvasElement: HTMLElement, name = "Comment") =>
  within(canvasElement).findByRole("textbox", { name });

const meta = {
  title: "Case/Comment composer",
  component: CommentComposer,
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), commenter()],
      [listKey, { items: [], next_cursor: null }],
    ],
  },
  args: { detail: storyCase() },
  decorators: [
    (Story) => (
      <div className="max-w-3xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CommentComposer>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Empty: the field, the send that waits for words, and how to format. */
export const Empty: Story = {
  play: async ({ canvas, canvasElement }) => {
    const textbox = await field(canvasElement);
    await expect(textbox).toHaveAttribute("aria-multiline", "true");
    await expect(textbox).toHaveAccessibleDescription("Markdown for formatting");
    await expect(canvas.getByRole("button", { name: "Comment" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

/**
 * Markdown's shortcuts as typed form bold, a list, and a code block; Escape leaves for the send.
 * On a case of its own, since a draft is kept per case.
 */
export const Typed: Story = {
  args: {
    detail: {
      ...storyCase(),
      case: { ...storyCase().case, id: "0190a000-0000-7000-8000-0000000000d1" },
    },
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "**bold** {Enter}- item{Enter}{Enter}``` x");
    await waitFor(() => expect(textbox.querySelector("strong")).toHaveTextContent("bold"));
    await expect(textbox.querySelector("li")).toHaveTextContent("item");
    await expect(textbox.querySelector("pre")).toHaveTextContent("x");
    const send = canvas.getByRole("button", { name: "Comment" });
    await expect(send).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await expect(send).toHaveFocus();
    await expect(textbox).toHaveTextContent("bold itemx");
  },
};

/** Markdown pasted is read as markdown: bold, a list, a code block, a quote, and a link. */
export const PastedMarkdown: Story = {
  name: "Pasted markdown",
  play: async ({ canvas, canvasElement }) => {
    const textbox = await field(canvasElement);
    await paste(
      textbox,
      "**Please** attach the quote.\n\n- signed\n- dated\n\n```\nPO-1234\n```\n\n> From the vendor\n\nSee [the policy](https://example.com/policy).",
    );
    await waitFor(() => expect(textbox.querySelector("strong")).toHaveTextContent("Please"));
    await expect(textbox.querySelectorAll("li")).toHaveLength(2);
    await expect(textbox.querySelector("pre")).toHaveTextContent("PO-1234");
    await expect(textbox.querySelector("blockquote")).toHaveTextContent("From the vendor");
    await expect(textbox.querySelector("a")).toHaveAttribute("href", "https://example.com/policy");
    await expect(canvas.getByRole("button", { name: "Comment" })).toBeEnabled();
  },
};

/** A problem with the body shows at the field, which is marked. */
export const ProblemAtBody: Story = {
  name: "Problem at body",
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/comments$/,
        () =>
          json(
            400,
            failure("invalid", "Sentinel the body is too long.", {
              issues: [
                { path: ["body"], message: "Sentinel the body is too long.", code: "custom" },
              ],
            }),
          ),
      ],
      [/GET .*\/comments\?/, () => json(200, { items: [], next_cursor: null })],
    ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "Far too long");
    await userEvent.keyboard(
      /Mac/.test(navigator.platform) ? "{Meta>}{Enter}{/Meta}" : "{Control>}{Enter}{/Control}",
    );
    await waitFor(() => expect(textbox).toHaveAttribute("aria-invalid", "true"));
    await expect(textbox).toHaveAccessibleDescription(
      "Markdown for formatting Sentinel the body is too long.",
    );
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** A reply opened from a comment: Reply and Cancel, and Escape closes it while empty. */
export const Reply: Story = {
  args: { parentId: "0190a000-0000-7000-8000-0000000c0001", onClose: fn() },
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement, "Reply");
    await waitFor(() => expect(textbox).toHaveFocus());
    await expect(canvas.getByRole("button", { name: "Reply" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.keyboard("{Escape}");
    await expect(args.onClose).toHaveBeenCalled();
  },
};

/** A thread's standing field is one line, its send hidden until it has focus. */
export const StandingReply: Story = {
  name: "Standing reply",
  args: { parentId: "0190a000-0000-7000-8000-0000000c0001", standing: true },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement, "Reply");
    await expect(canvas.queryByRole("button", { name: "Reply" })).toBeNull();
    await userEvent.click(textbox);
    await expect(await canvas.findByRole("button", { name: "Reply" })).toBeVisible();
  },
};
