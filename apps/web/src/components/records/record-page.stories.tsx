import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import {
  attributeList,
  commentList,
  projectList,
  recordCases,
  recordHistory,
  recordOptions,
} from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  attributeRow,
  CASE_ID,
  caseQueries,
  caseRow,
  choicesQuery,
  commenter,
  mockApi,
  never,
  OBJECT_ID,
  objectRow,
  PROJECT_ID,
  purchasing,
  recordAttributes,
  recordId,
  recordRow,
  session,
  valueRow,
  withShell,
} from "@/testing/stories";
import { RecordPage } from "./record-page";

const id = recordId(1);
const AS_OF = "2026-09-01T09:00:00.000Z";
const history = (asOf?: string) => [
  recordHistory.infiniteListOptions({ record_id: id, ...(asOf ? { as_of: asOf } : {}), limit: 50 })
    .queryKey,
  {
    pages: [
      {
        items: [
          valueRow(1, { active_until: "2026-09-02T09:00:00.000Z" }),
          valueRow(2),
          valueRow(3, {
            attribute: "amount",
            attribute_name: "Sentinel amount",
            text: "Sentinel case-held amount",
            case_id: CASE_ID,
            case_number: 4,
            project_id: PROJECT_ID,
            channel: "email",
          }),
        ],
        next_cursor: null,
      },
    ],
    pageParams: [undefined],
  },
];
const queries = (reader = commenter(), record = recordRow(1), attributes = recordAttributes) => [
  ...caseQueries(),
  [keys.session(), reader],
  [projectList.queryKey, { items: [purchasing()], next_cursor: null }],
  [recordOptions(id).queryKey, { items: [record] }],
  [recordOptions(id, AS_OF).queryKey, { items: [recordRow(1, { title: "Sentinel then" })] }],
  [attributeList({ object_id: OBJECT_ID }).queryKey, { items: attributes, next_cursor: null }],
  history(),
  history(AS_OF),
  [
    recordCases.infiniteListOptions({ record_id: id, limit: 50 }).queryKey,
    {
      pages: [
        {
          items: [caseRow(4)],
          next_cursor: null,
          total: 1,
          projects: [{ id: PROJECT_ID, name: "Purchasing", slug: "purchasing", total: 1 }],
        },
      ],
      pageParams: [undefined],
    },
  ],
  ...[undefined, AS_OF].map((asOf) => [
    commentList({ record_id: id }, asOf).queryKey,
    { items: [], next_cursor: null, read_through: null },
  ]),
];

const meta = {
  title: "Records/Record page",
  component: RecordPage,
  args: { project: purchasing(), object: objectRow(), recordId: id, asOf: undefined },
  parameters: { layout: "fullscreen", queries: queries() },
  decorators: [withShell],
} satisfies Meta<typeof RecordPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The record: its title, its details as the server reads each value, an attribute with none "Not
 * set", its history with a value a case held linking to that case, how it arrived when not through
 * the web, and beside them its cases and its comments.
 */
export const Details: Story = {
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { name: "Sentinel vendor 1", level: 1 }),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel 1,250.00 USD")).toBeVisible();
    await expect(canvas.getByText("Not set")).toBeVisible();
    const history = within(canvas.getByRole("list", { name: "Value history" }));
    await expect(history.getByText("Sentinel vendor value 1")).toBeVisible();
    await expect(history.getByRole("link", { name: "Case 4" })).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${CASE_ID}`,
    );
    await expect(history.getByText("By email")).toBeVisible();
    await expect(history.getAllByText("Current")).toHaveLength(2);
    const open = within(canvas.getByRole("region", { name: "Cases" }));
    await expect(open.getByRole("link", { name: /^Case 4/ })).toBeVisible();
    await expect(await canvas.findByRole("textbox", { name: "Comment" })).toBeVisible();
  },
};

/**
 * Edit turns the details into the form, each field holding its value; Save sends the changed
 * value alone, with the registry's confirmation under it, and returns focus to Edit.
 */
export const Editing: Story = {
  beforeEach: () => saving(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    const form = within(canvas.getByRole("form", { name: "Edit record" }));
    const vendor = form.getByRole("textbox", { name: "Sentinel vendor" });
    await expect(vendor).toHaveFocus();
    await expect(vendor).toHaveValue("Vendor 1");
    await expect(form.getByRole("textbox", { name: /Sentinel amount/ })).toHaveValue("1250");
    const save = form.getByRole("button", { name: "Save" });
    await expect(save).toHaveAccessibleDescription(
      "Change the record's values. Earlier values are kept.",
    );
    await userEvent.clear(vendor);
    await userEvent.type(vendor, "Acme");
    await userEvent.click(save);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Edit" })).toHaveFocus());
    await expect(sent).toEqual({ values: { vendor: "Acme" } });
  },
};
let sent: Record<string, unknown> | undefined;
function saving() {
  sent = undefined;
  return mockApi([
    [
      /PATCH .*\/records\/[^/]+$/,
      (_request, body) => {
        sent = body;
        return json(200, recordRow(1));
      },
    ],
  ]);
}

const kept = recordRow(1, {
  values: {
    ...recordRow(1).values,
    parent: { record_id: "0190a000-0000-7000-8000-00000000hide" },
    opened: "2026-09-01T09:00:07.123Z",
    urgent: false,
  },
});

/**
 * Save sends only the fields the reader changed: a reference to a record the choice cannot show
 * and a time held to the millisecond stay as they are, and the record itself is no choice.
 */
export const SendsWhatChanged: Story = {
  name: "Sends only what changed",
  parameters: {
    queries: [
      ...queries(commenter(), kept, [
        ...recordAttributes,
        attributeRow(4, "parent", "record_reference", { object_id: OBJECT_ID }),
        attributeRow(5, "opened", "timestamp"),
        attributeRow(6, "urgent", "checkbox"),
      ]),
      choicesQuery(OBJECT_ID, [recordRow(1), recordRow(2)]),
    ],
  },
  beforeEach: () => saving(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    const parent = canvas.getByRole("combobox", { name: /Sentinel parent/ });
    await waitFor(() => expect(parent).toHaveValue("Another record"));
    await userEvent.click(parent);
    const list = within(document.body);
    const option = await list.findByRole("option", { name: "Sentinel vendor 2" });
    // The popup fades in, so the option is visible once its animation ends.
    await waitFor(() => expect(option).toBeVisible());
    await expect(list.queryByRole("option", { name: "Sentinel vendor 1" })).toBeNull();
    // Escape closes the list, and the form stays open.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(list.queryByRole("listbox")).toBeNull());
    await userEvent.type(canvas.getByRole("textbox", { name: "Sentinel vendor" }), " Ltd");
    await userEvent.click(canvas.getByRole("checkbox", { name: "Sentinel urgent" }));
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(sent).toEqual({ values: { vendor: "Vendor 1 Ltd", urgent: true } }));
  },
};

/** A problem the server names shows at its field, which takes focus, with what was typed kept. */
export const ProblemAtAField: Story = {
  name: "A problem at a field",
  beforeEach: () =>
    mockApi([
      [
        /PATCH .*\/records\/[^/]+$/,
        () =>
          json(
            400,
            failure("invalid", "Sentinel amount must be a number.", {
              issues: [
                { path: ["values", "amount"], message: "Sentinel amount must be a number." },
              ],
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    const amount = canvas.getByRole("textbox", { name: /Sentinel amount/ });
    await userEvent.clear(amount);
    await userEvent.type(amount, "lots");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(amount).toHaveFocus());
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await expect(amount).toHaveValue("lots");
    await expect(canvas.getByText("Sentinel amount must be a number.")).toBeVisible();
  },
};

/** While the change is sent, Save says so and cannot be pressed again. */
export const Pending: Story = {
  beforeEach: () => mockApi([[/PATCH /, never]]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    await userEvent.type(canvas.getByRole("textbox", { name: "Sentinel vendor" }), " Ltd");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: /Sending/ })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
  },
};

/** As of an instant: what it held then under a banner back to now, with no Edit and no new comment. */
export const AsOf: Story = {
  name: "As of an instant",
  args: { asOf: AS_OF },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Sentinel then", level: 1 })).toBeVisible();
    await expect(canvas.getByText("As of 1 September 2026, 09:00:00 UTC")).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Back to now" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Edit" })).toBeNull();
    await waitFor(() => expect(canvas.queryByRole("textbox", { name: "Comment" })).toBeNull());
  },
};

/** One who reads the project alone sees the record with no Edit and no field for a comment. */
export const Reader: Story = {
  parameters: { queries: queries(session()) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel 1,250.00 USD")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Edit" })).toBeNull();
    await expect(canvas.queryByRole("textbox", { name: "Comment" })).toBeNull();
  },
};
