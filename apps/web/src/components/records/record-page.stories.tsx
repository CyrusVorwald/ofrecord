import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { Toaster } from "@/components/toaster";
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
  CASE_ID,
  caseQueries,
  caseRow,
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
        // Newest first, as the server answers.
        items: [
          valueRow(3, {
            attribute: "amount",
            attribute_name: "Sentinel amount",
            text: "Sentinel case-held amount",
            case_id: CASE_ID,
            case_number: 4,
            project_id: PROJECT_ID,
            channel: "email",
          }),
          valueRow(2),
          valueRow(1, { active_until: "2026-09-02T09:00:00.000Z" }),
        ],
        next_cursor: null,
      },
    ],
    pageParams: [undefined],
  },
];
const queries = (
  reader = commenter(),
  record = recordRow(1),
  attributes = recordAttributes,
  openCases = 1,
) => [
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
          open_total: openCases,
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
 * set", its history as acts, one held in a case linking to it and saying how it arrived, and beside
 * them its cases and its comments.
 */
export const Details: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByRole("heading", { name: "Sentinel vendor 1", level: 1 }),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel 1,250.00 USD")).toBeVisible();
    await expect(canvas.getByText("Not set")).toBeVisible();
    const history = within(canvas.getByRole("list", { name: "History" }));
    const act = history.getByRole("button", { name: /changed Sentinel amount by email/ });
    await expect(history.getByRole("link", { name: "in Case 4" })).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${CASE_ID}`,
    );
    await userEvent.click(act);
    await expect(history.getByText("Sentinel case-held amount")).toBeVisible();
    const open = within(canvas.getByRole("region", { name: "Cases" }));
    await expect(open.getByRole("link", { name: /^Case 4/ })).toBeVisible();
    await expect(await canvas.findByRole("textbox", { name: "Comment" })).toBeVisible();
  },
};

const vendorValue = /^Sentinel vendor: Sentinel vendor 1\. Edit$/;

/**
 * A value is edited where it stands: a press opens its field with its value; Enter sends that
 * value alone, focus returns to it, and a toast says what changed, with Undo, which sets it back.
 */
export const EditInPlace: Story = {
  name: "Edit in place",
  decorators: [
    (Story) => (
      <>
        <Story />
        <Toaster />
      </>
    ),
  ],
  beforeEach: () => saving(),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: vendorValue }));
    const vendor = canvas.getByRole("textbox", { name: /Sentinel vendor/ });
    await expect(vendor).toHaveFocus();
    await expect(vendor).toHaveValue("Vendor 1");
    await expect(canvas.getByText(/Saving re-evaluates 1 open case\./)).toBeVisible();
    await userEvent.clear(vendor);
    await userEvent.type(vendor, "Acme{Enter}");
    await waitFor(() => expect(sent).toEqual([{ values: { vendor: "Acme" } }]));
    await waitFor(() => expect(canvas.getByRole("button", { name: vendorValue })).toHaveFocus());
    const body = within(canvasElement.ownerDocument.body);
    await expect(
      await body.findByText("Changed Sentinel vendor of Sentinel vendor 1"),
    ).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ values: { vendor: "Vendor 1" } }));
  },
};

/** Escape leaves the value as it was and sends nothing. */
export const EscapeCancels: Story = {
  name: "Escape cancels",
  beforeEach: () => saving(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: vendorValue }));
    await userEvent.type(canvas.getByRole("textbox", { name: /Sentinel vendor/ }), " Ltd{Escape}");
    await waitFor(() => expect(canvas.getByRole("button", { name: vendorValue })).toHaveFocus());
    await expect(sent).toEqual([]);
  },
};

/**
 * Leaving a changed field sends nothing while an open case is about the record, since a change
 * re-evaluates it (product principle 8): the field stays open until Enter or Escape.
 */
export const LeavingWithOpenCases: Story = {
  name: "Leaving with open cases",
  beforeEach: () => saving(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: vendorValue }));
    await userEvent.type(canvas.getByRole("textbox", { name: /Sentinel vendor/ }), " Ltd");
    await userEvent.click(canvas.getByRole("heading", { name: "Sentinel vendor 1", level: 1 }));
    await expect(canvas.getByRole("textbox", { name: /Sentinel vendor/ })).toHaveValue(
      "Vendor 1 Ltd",
    );
    await expect(sent).toEqual([]);
  },
};

/** With no open case about the record, leaving a changed field sends it, as Linear's fields do. */
export const LeavingWithNoOpenCase: Story = {
  name: "Leaving with no open case",
  parameters: { queries: queries(commenter(), recordRow(1), recordAttributes, 0) },
  beforeEach: () => saving(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: vendorValue }));
    await userEvent.type(canvas.getByRole("textbox", { name: /Sentinel vendor/ }), " Ltd");
    await userEvent.click(canvas.getByRole("heading", { name: "Sentinel vendor 1", level: 1 }));
    await waitFor(() => expect(sent).toEqual([{ values: { vendor: "Vendor 1 Ltd" } }]));
  },
};
const sent: Record<string, unknown>[] = [];
function saving() {
  sent.length = 0;
  return mockApi([
    [
      /PATCH .*\/records\/[^/]+$/,
      (_request, body) => {
        sent.push({ values: body.values });
        return json(200, recordRow(1));
      },
    ],
  ]);
}

/** A problem the server names shows at the value's field, which keeps focus and what was typed. */
export const ProblemAtAField: Story = {
  name: "A problem at a field",
  beforeEach: () =>
    mockApi([
      [
        /PATCH .*\/records\/[^/]+$/,
        () =>
          json(
            409,
            failure("conflict", "Another record has this Sentinel amount.", {
              issues: [
                { path: ["values", "amount"], message: "Another record has this Sentinel amount." },
              ],
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Sentinel amount: / }));
    const amount = canvas.getByRole("textbox", { name: /Sentinel amount/ });
    await userEvent.clear(amount);
    await userEvent.type(amount, "99{Enter}");
    await waitFor(() => expect(amount).toHaveAttribute("aria-invalid", "true"));
    await expect(amount).toHaveFocus();
    await expect(amount).toHaveValue("99");
    await expect(canvas.getByText("Another record has this Sentinel amount.")).toBeVisible();
  },
};

/** While the change is sent, the field says Saving, never the value before the server answers. */
export const Pending: Story = {
  beforeEach: () => mockApi([[/PATCH /, never]]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: vendorValue }));
    await userEvent.type(canvas.getByRole("textbox", { name: /Sentinel vendor/ }), " Ltd{Enter}");
    await waitFor(() =>
      expect(canvas.getByRole("form", { name: "Edit Sentinel vendor" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    await expect(canvas.getByText("Saving")).toBeVisible();
  },
};

/** As of an instant: what it held then under a banner back to now, nothing to edit, no new comment. */
export const AsOf: Story = {
  name: "As of an instant",
  args: { asOf: AS_OF },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Sentinel then", level: 1 })).toBeVisible();
    await expect(canvas.getByText("As of 1 September 2026, 09:00:00 UTC")).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Back to now" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /\. Edit$/ })).toBeNull();
    await waitFor(() => expect(canvas.queryByRole("textbox", { name: "Comment" })).toBeNull());
  },
};

/** One who reads the project alone sees the record with nothing to edit and no field for a comment. */
export const Reader: Story = {
  parameters: { queries: queries(session()) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel 1,250.00 USD")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /\. Edit$/ })).toBeNull();
    await expect(canvas.queryByRole("textbox", { name: "Comment" })).toBeNull();
  },
};
