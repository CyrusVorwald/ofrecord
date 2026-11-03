import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { expect, waitFor, within } from "storybook/test";
import { AppToaster } from "@/components/toaster";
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
          rechecks: { any: openCases > 0, count: openCases },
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
    const open = within(canvas.getByRole("region", { name: /^Cases/ }));
    await expect(open.getByRole("link", { name: /^Case 4/ })).toBeVisible();
    await expect(await canvas.findByRole("textbox", { name: "Comment" })).toBeVisible();
  },
};

const vendorValue = /^Sentinel vendor: Sentinel vendor 1\. Edit$/;
const amountValue = /^Sentinel amount: /;

/** Types into the vendor's field, then presses the page's heading, leaving the field. */
async function typeAndLeave(
  canvas: ReturnType<typeof within>,
  userEvent: {
    click: (e: Element) => Promise<void>;
    type: (e: Element, t: string) => Promise<void>;
  },
) {
  await typeIntoVendor(canvas, userEvent, " Ltd");
  await userEvent.click(canvas.getByRole("heading", { name: "Sentinel vendor 1", level: 1 }));
}

/** Opens the vendor's field in place and types `text` into it. */
async function typeIntoVendor(
  canvas: ReturnType<typeof within>,
  userEvent: {
    click: (e: Element) => Promise<void>;
    type: (e: Element, t: string) => Promise<void>;
  },
  text: string,
) {
  await userEvent.click(canvas.getByRole("button", { name: vendorValue }));
  await userEvent.type(canvas.getByRole("textbox", { name: /Sentinel vendor/ }), text);
}

/** The toasts, which a story shows beside the page. */
const withToaster = [
  (Story: () => ReactNode) => (
    <>
      <Story />
      <AppToaster />
    </>
  ),
];

/**
 * With an open case using the record, a value is edited where it stands and the change waits:
 * Enter saves it, in one write, focus returns to the value, and a toast says what changed, with
 * Undo, which sets back the value it replaced, sending what it set as expected.
 */
export const EditInPlace: Story = {
  name: "Edit in place",
  decorators: withToaster,
  beforeEach: () => saving(),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: vendorValue }));
    const vendor = canvas.getByRole("textbox", { name: /Sentinel vendor/ });
    await expect(vendor).toHaveFocus();
    await expect(vendor).toHaveValue("Vendor 1");
    await expect(
      canvas.getByText("Saving re-checks the 1 open case that uses this record."),
    ).toBeVisible();
    await userEvent.clear(vendor);
    await userEvent.type(vendor, "Acme{Enter}");
    await waitFor(() =>
      expect(sent).toEqual([{ values: { vendor: "Acme" }, expected: { vendor: "Vendor 1" } }]),
    );
    await waitFor(() => expect(canvas.getByRole("button", { name: vendorValue })).toHaveFocus());
    const body = within(canvasElement.ownerDocument.body);
    await expect(
      await body.findByText("Changed Sentinel vendor of Sentinel vendor 1"),
    ).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(sent.at(-1)).toEqual({
        values: { vendor: "Vendor 1" },
        expected: { vendor: "Vendor 1" },
      }),
    );
  },
};

/**
 * Two values changed while an open case uses the record are one change: "Save 2 changes" sends
 * them in one write, so the case is re-checked once against the whole new record.
 */
export const SeveralChangesTogether: Story = {
  name: "Several changes together",
  beforeEach: () => saving(),
  play: async ({ canvas, userEvent }) => {
    await typeIntoVendor(canvas, userEvent, " Ltd");
    await userEvent.click(canvas.getByRole("button", { name: amountValue }));
    const amount = canvas.getByRole("textbox", { name: /Sentinel amount/ });
    await userEvent.clear(amount);
    await userEvent.type(amount, "900");
    await expect(sent).toEqual([]);
    await userEvent.click(canvas.getByRole("button", { name: "Save 2 changes" }));
    await waitFor(() =>
      expect(sent).toEqual([
        {
          values: {
            vendor: "Vendor 1 Ltd",
            amount: expect.objectContaining({ amount: "900" }),
          },
          // What each field opened with, so a change made since is not replaced unseen.
          expected: { vendor: "Vendor 1", amount: expect.anything() },
        },
      ]),
    );
  },
};

/** An Undo of a value someone changed since is refused in the server's sentence, in its toast. */
export const UndoRefused: Story = {
  name: "Undo refused",
  decorators: withToaster,
  beforeEach: () =>
    saving((body) =>
      // The Undo, which sets Vendor back.
      (body.values as { vendor?: string }).vendor === "Vendor 1"
        ? json(
            409,
            failure(
              "conflict",
              "Sam Lee changed Sentinel vendor since. This would replace their change.",
            ),
          )
        : undefined,
    ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await typeIntoVendor(canvas, userEvent, " Ltd{Enter}");
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("button", { name: "Undo" }));
    await expect(
      await body.findByText(
        "Sam Lee changed Sentinel vendor since. This would replace their change.",
      ),
    ).toBeVisible();
  },
};

/** Escape leaves the value as it was and sends nothing. */
export const EscapeCancels: Story = {
  name: "Escape cancels",
  beforeEach: () => saving(),
  play: async ({ canvas, userEvent }) => {
    await typeIntoVendor(canvas, userEvent, " Ltd{Escape}");
    await waitFor(() => expect(canvas.getByRole("button", { name: vendorValue })).toHaveFocus());
    await expect(sent).toEqual([]);
  },
};

/**
 * Leaving a changed field sends nothing while an open case uses the record, since a change
 * re-checks it (product principle 8): the field stays open until Enter, Save, or Escape.
 */
export const LeavingWithOpenCases: Story = {
  name: "Leaving with open cases",
  beforeEach: () => saving(),
  play: async ({ canvas, userEvent }) => {
    await typeAndLeave(canvas, userEvent);
    await expect(canvas.getByRole("textbox", { name: /Sentinel vendor/ })).toHaveValue(
      "Vendor 1 Ltd",
    );
    await expect(canvas.getByRole("button", { name: "Save 1 change" })).toBeVisible();
    await expect(sent).toEqual([]);
  },
};

/** With no open case using the record, leaving a changed field saves it, as Attio's fields do. */
export const LeavingWithNoOpenCase: Story = {
  name: "Leaving with no open case",
  parameters: { queries: queries(commenter(), recordRow(1), recordAttributes, 0) },
  beforeEach: () => saving(),
  play: async ({ canvas, userEvent }) => {
    await typeAndLeave(canvas, userEvent);
    await waitFor(() =>
      expect(sent).toEqual([
        { values: { vendor: "Vendor 1 Ltd" }, expected: { vendor: "Vendor 1" } },
      ]),
    );
  },
};
const sent: Record<string, unknown>[] = [];
function saving(answer?: (body: Record<string, unknown>) => Response | undefined) {
  sent.length = 0;
  return mockApi([
    [
      /PATCH .*\/records\/[^/]+$/,
      (_request, body) => {
        sent.push({ values: body.values, ...(body.expected ? { expected: body.expected } : {}) });
        return answer?.(body) ?? json(200, recordRow(1));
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
    await userEvent.click(canvas.getByRole("button", { name: amountValue }));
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
    await typeIntoVendor(canvas, userEvent, " Ltd{Enter}");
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

/**
 * A one-line value opens in its own cell at its own height: nothing below it moves, at 1440 and
 * at 390 (records-lists RL-16, review S8).
 */
export const EditInPlaceHoldsTheGrid: Story = {
  name: "Edit in place holds the grid",
  beforeEach: () => saving(),
  play: async ({ canvas }) => {
    // The next row's value, below the one opened at either width.
    const below = () =>
      canvas.getByRole("button", { name: /^Sentinel category: / }).getBoundingClientRect();
    const before = below();
    canvas.getByRole("button", { name: vendorValue }).click();
    await waitFor(() =>
      expect(canvas.getByRole("textbox", { name: /Sentinel vendor/ })).toHaveFocus(),
    );
    const after = below();
    await expect([after.top, after.left]).toEqual([before.top, before.left]);
  },
};

export const EditInPlaceHoldsTheGridOnAPhone: Story = {
  ...EditInPlaceHoldsTheGrid,
  name: "Edit in place holds the grid, phone",
  globals: { viewport: { value: "phone" } },
};
