import { uploadTranscript } from "@ofrecord/schemas/contracts/meetings";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { json } from "@/testing/fixtures";
import { mockApi, recordId, settled } from "@/testing/stories";
import { UploadTranscript } from "./upload-transcript";

const at = { project_id: recordId(1), meeting_id: recordId(2) };

const meta = {
  title: "Meetings/Upload transcript",
  component: UploadTranscript,
  args: { at },
} satisfies Meta<typeof UploadTranscript>;
export default meta;
type Story = StoryObj<typeof meta>;

const sent: string[] = [];

/**
 * A file over the contract's size is refused in the browser before it is sent, its sentence the
 * contract's own, at the file, and announced as an alert.
 */
export const TooLarge: Story = {
  beforeEach: () => {
    sent.length = 0;
    mockApi([
      [
        /POST .*\/transcript$/,
        () => {
          sent.push("transcript");
          return json(200, {});
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const body = "x".repeat(3 * 1024 * 1024 + 1);
    const refused = uploadTranscript.input.safeParse({ ...at, format: "webvtt", body });
    const sentence = refused.error?.issues.find((i) => i.path.join(".") === "body")?.message;
    if (!sentence) throw new Error("The contract takes this file.");
    const file = new File([body], "long.vtt", { type: "text/vtt" });
    await userEvent.upload(canvas.getByLabelText("Transcript file"), file);
    await waitFor(() => expect(canvas.getByRole("alert")).toHaveTextContent(sentence));
    await settled();
    await expect(sent).toEqual([]);
  },
};

/** The button says what it takes, the file's kind and its size, before anything is chosen. */
export const SaysItsLimit: Story = {
  name: "Says its limit",
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Upload transcript" }),
    ).toHaveAccessibleDescription(
      "A WebVTT file (.vtt) from Teams, Zoom, Meet, or another tool, up to 3 MB.",
    );
  },
};
