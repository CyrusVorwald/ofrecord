import { createImport } from "@ofrecord/schemas/contracts/imports";
import { IMPORT_BYTES_MAX } from "@ofrecord/schemas/limits";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import { mockApi, objectRow, purchasing, recordId, settled } from "@/testing/stories";
import { ImportUpload } from "./import-upload";

const meta = {
  title: "Records/Import upload",
  component: ImportUpload,
  args: {
    project: purchasing(),
    object: objectRow({ name: "Vendor", plural_name: "Vendors", slug: "vendor" }),
  },
} satisfies Meta<typeof ImportUpload>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The drop area and Choose a CSV file, focused, with what a file may hold. */
export const Ready: Story = {
  play: async ({ canvas }) => {
    const choose = canvas.getByRole("button", { name: "Choose a CSV file" });
    await expect(choose).toHaveFocus();
    await expect(choose).toHaveAccessibleDescription(
      "The first row names the columns. Up to 5,000 rows and 2 MB. Save a spreadsheet as CSV to import it.",
    );
  },
};

/** A file the server cannot read says why, in the server's own sentence. */
export const Unreadable: Story = {
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/imports$/,
        () =>
          json(
            400,
            failure("invalid", "The file has a header row and no rows under it.", {
              issues: [
                { path: ["text"], message: "The file has a header row and no rows under it." },
              ],
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const file = new File(["Name\n"], "empty.csv", { type: "text/csv" });
    await userEvent.upload(canvas.getByLabelText("CSV file"), file);
    await waitFor(() =>
      expect(canvas.getByRole("alert")).toHaveTextContent(
        "The file has a header row and no rows under it.",
      ),
    );
  },
};

const sent: string[] = [];

/**
 * A file over the import's size is refused in the browser before it is sent, its sentence the
 * contract's own, at the file, and announced as an alert.
 */
export const TooLarge: Story = {
  name: "Too large",
  beforeEach: () => {
    sent.length = 0;
    mockApi([
      [
        /POST .*\/imports$/,
        () => {
          sent.push("import");
          return json(201, {});
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const text = "x".repeat(IMPORT_BYTES_MAX + 1);
    const refused = createImport.input.safeParse({
      object_id: recordId(1),
      file_name: "long.csv",
      text,
    });
    const sentence = refused.error?.issues.find((i) => i.path.join(".") === "text")?.message;
    if (!sentence) throw new Error("The contract takes this file.");
    const file = new File([text], "long.csv", { type: "text/csv" });
    await userEvent.upload(canvas.getByLabelText("CSV file"), file);
    await waitFor(() => expect(canvas.getByRole("alert")).toHaveTextContent(sentence));
    await settled();
    await expect(sent).toEqual([]);
  },
};
