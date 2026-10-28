import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { json } from "@/testing/fixtures";
import { mockApi, nonExporter, session, withToaster } from "@/testing/stories";
import { RecordListMenu } from "./record-list-menu";

const body = within(document.body);
const OBJECT_ID = "0190a000-0000-7000-8000-0000000000c1";
const COLUMN = "attribute:0190a000-0000-7000-8000-0000000000c2";
let sent: Record<string, unknown> | undefined;

const meta = {
  title: "Records/List menu",
  component: RecordListMenu,
  args: {
    names: { one: "Party", many: "Parties" },
    input: {
      object_id: OBJECT_ID,
      limit: 50,
      q: "brindle",
      sort: "created",
      direction: "desc",
      cases: true,
    },
    columns: [COLUMN],
    listName: "Parties",
  },
  parameters: { queries: [[keys.session(), session()]] },
  decorators: [
    (Story) => (
      <div className="flex justify-end p-4">
        <Story />
      </div>
    ),
    withToaster,
  ],
} satisfies Meta<typeof RecordListMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Export CSV sends the list's read, less its paging and its cases, with the columns shown, then
 * saves the file and says how many it held, in the object's own words.
 */
export const Export: Story = {
  beforeEach: () => {
    sent = undefined;
    return mockApi([
      [
        /POST .*\/record-export$/,
        (_, given) => {
          sent = given as Record<string, unknown>;
          return json(200, {
            delivery: "file",
            filename: "parties-2026-10-27.csv",
            csv: "Name\r\n",
            count: 6,
            left_out: [
              {
                what: "The parties of Grants",
                why: "Your role does not let you export from this project.",
              },
            ],
          });
        },
      ],
    ]);
  },
  play: async ({ userEvent }) => {
    await userEvent.click(body.getByRole("button", { name: "Parties list actions" }));
    const menu = within(await body.findByRole("menu"));
    await userEvent.click(menu.getByRole("menuitem", { name: "Export CSV" }));
    await expect(
      await body.findByText("Exported 6 parties. Left out: The parties of Grants."),
    ).toBeVisible();
    await expect(sent).toEqual({
      object_id: OBJECT_ID,
      q: "brindle",
      sort: "created",
      direction: "desc",
      columns: [COLUMN],
      list_name: "Parties",
    });
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
  },
};

/** A reader whose every role an administrator kept from exporting is offered no menu (owner, 27 October). */
export const NoExport: Story = {
  name: "No export for a role without it",
  parameters: { queries: [[keys.session(), nonExporter()]] },
  play: async () => {
    await expect(body.queryByRole("button", { name: "Parties list actions" })).toBeNull();
  },
};
