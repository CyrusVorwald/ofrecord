import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { recordViews } from "@/components/objects/object-route";
import { AppToaster } from "@/components/toaster";
import { keys } from "@/lib/keys";
import { recordListKey } from "@/lib/record-display";
import { attributeList, records } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import { expectRows } from "@/testing/rows";
import {
  caseQueries,
  commenter,
  held,
  mockApi,
  OBJECT_ID,
  objectRow,
  PROJECT_ID,
  phone,
  purchasing,
  recordAttributes,
  recordRow,
  release,
  setDefaultRefused,
  settled,
  VIEW_CHANGED,
  viewRow,
  wide,
  withShell,
} from "@/testing/stories";
import { RecordList } from "./record-list";

const listed = (items: ReturnType<typeof recordRow>[]) => [
  records.infiniteListOptions({
    object_id: OBJECT_ID,
    limit: 50,
    sort: "updated",
    direction: "desc",
  }).queryKey,
  { pages: [{ items, next_cursor: null, total: items.length }], pageParams: [undefined] },
];
const queries = (items = [recordRow(1), recordRow(2)]) => [
  ...caseQueries(),
  [keys.session(), commenter()],
  [keys.viewPreferences(PROJECT_ID), { items: [] }],
  [
    attributeList({ object_id: OBJECT_ID }).queryKey,
    { items: recordAttributes, next_cursor: null },
  ],
  listed(items),
];

const meta = {
  title: "Records/Record list",
  component: RecordList,
  args: {
    project: purchasing(),
    object: objectRow(),
    mayCreate: false,
    frame: { crumbs: [{ label: "Purchasing" }, { label: "Purchase requests" }] },
  },
  parameters: { queries: queries() },
  decorators: [
    (Story) => (
      <div className="flex h-[600px] flex-col">
        <Story />
      </div>
    ),
    withShell,
  ],
} satisfies Meta<typeof RecordList>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * From 768 px a table, as Attio's: a header with each column's name, the naming attribute as the
 * Name column, a column per other attribute, the record's name its link and one stop of a roving
 * focus, and the count at the foot.
 */
export const Table: Story = {
  globals: wide,
  play: async ({ canvas }) => {
    const table = within(canvas.getByRole("table", { name: "Purchase requests" }));
    const headers = table.getAllByRole("columnheader").map((h) => h.textContent);
    await expect(headers).toEqual(["Sentinel vendor", "Sentinel amount", "Sentinel category"]);
    const first = table.getByRole("link", { name: "Sentinel vendor 1" });
    await expect(first).toHaveAttribute(
      "href",
      `/projects/purchasing/objects/purchase-request/records/${recordRow(1).id}`,
    );
    await expect(table.getAllByText("Sentinel 1,250.00 USD")).toHaveLength(2);
    await expect(first).toHaveAttribute("tabindex", "0");
    await expect(table.getByRole("link", { name: "Sentinel vendor 2" })).toHaveAttribute(
      "tabindex",
      "-1",
    );
    await expect(table.getByText("2 purchase requests")).toBeVisible();
    await expect(canvas.getByRole("searchbox", { name: "Search purchase requests" })).toBeVisible();
  },
};

/** A column's menu orders by it or hides it, as the reader's own display, never the View's. */
export const ColumnMenu: Story = {
  name: "Column menu",
  globals: wide,
  beforeEach: () =>
    mockApi([
      [
        /PATCH .*\/view-preferences$/,
        (_request, body) => {
          sent.push(body);
          return json(200, {
            view_key: body.view_key,
            display: body.display,
            filter: null,
            insight: null,
            updated_at: "2026-09-01T09:00:00.000Z",
          });
        },
      ],
      [
        /GET .*\/records\?/,
        () => json(200, { items: [recordRow(2), recordRow(1)], next_cursor: null, total: 2 }),
      ],
    ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    sent.length = 0;
    await userEvent.click(canvas.getByRole("button", { name: "Sentinel amount" }));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("menuitem", { name: "Sort descending" }));
    await waitFor(() =>
      expect(sent.at(-1)).toMatchObject({
        view_key: `records:${OBJECT_ID}`,
        // Descending is the list's own way (last changed first), so only the order is the reader's.
        display: { sort: "attribute", sort_attribute: `attribute:${recordAttributes[1]?.id}` },
      }),
    );
    // The column's own control, by its whole name: the Display control says the order too, as
    // "Display · Sentinel amount descending", once the reader's display is saved.
    await expect(
      await canvas.findByRole("button", { name: "Sentinel amount descending" }),
    ).toBeVisible();
    await expect(
      await canvas.findByRole("button", { name: /^Display · Sentinel amount descending/ }),
    ).toBeVisible();
  },
};

const sent: Record<string, unknown>[] = [];

/** Below 768 px each record is two lines: its name, then its first values. */
export const Rows: Story = {
  globals: phone,
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Purchase requests" }));
    const first = list.getByRole("link", { name: /^Sentinel vendor 1/ });
    await expect(within(first).getByText("Sentinel 1,250.00 USD")).toBeVisible();
    await expect(canvas.getByText("2 purchase requests")).toBeVisible();
  },
};

/**
 * A search that finds nothing says so in the app's one empty state, with Clear filters, which goes
 * back to the list as saved (final review I14).
 */
export const NoneMatch: Story = {
  parameters: { queries: queries([]), url: "/?q=zzz" },
  beforeEach: () =>
    mockApi([[/GET .*\/records\?/, () => json(200, { items: [], next_cursor: null, total: 0 })]]),
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByRole("heading", { level: 2, name: "No purchase requests match" }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear filters" }));
    await expect(await canvas.findByText("No purchase requests yet")).toBeVisible();
  },
};

/**
 * An object with no records says so, and offers New record and Import to whoever may make one,
 * since a registry is imported, not typed (OR-7); Import sits beside New in the bar too.
 */
export const Empty: Story = {
  args: { mayCreate: true },
  parameters: { queries: queries([]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No purchase requests yet")).toBeVisible();
    await expect(canvas.getAllByRole("button", { name: "New purchase request" })).toHaveLength(2);
    const importing = "/projects/purchasing/objects/purchase-request/import";
    await expect(canvas.getByRole("link", { name: "Import from a spreadsheet" })).toHaveAttribute(
      "href",
      importing,
    );
    await expect(canvas.getByRole("link", { name: "Import purchase requests" })).toHaveAttribute(
      "href",
      importing,
    );
  },
};

/** A record with no text value is named by its object. */
export const Untitled: Story = {
  globals: phone,
  parameters: {
    queries: queries([
      recordRow(1, {
        title: null,
        title_slug: null,
        facts: [{ slug: "amount", label: "Sentinel amount", text: "Sentinel 9.00 USD" }],
      }),
    ]),
  },
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Purchase requests" }));
    const row = list.getByRole("link", { name: /^Purchase request/ });
    await expect(within(row).getByText("Sentinel 9.00 USD")).toBeVisible();
  },
};

/** Opens New record, the form held in the story's canvas. */
async function openNewRecord(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (element: Element) => Promise<void> },
) {
  await userEvent.click(canvas.getByRole("button", { name: "New purchase request" }));
  // A dialog, drawn over the page outside the story's own root, which puts focus in its first field
  // once it has opened.
  const form = within(await screen.findByRole("form", { name: "New purchase request" }));
  await waitFor(() => expect(form.getByRole("textbox", { name: "Sentinel vendor" })).toHaveFocus());
  return form;
}

/**
 * New record, for one who may add one (OR-9): the attribute a record must have, which names it,
 * first, the rest under More fields; each problem the server names shows at its field, focus on
 * the first, a folded field's opening its fold, and a field's problem goes once it changes.
 */
export const NewRecordWithProblems: Story = {
  name: "New record with problems",
  args: { mayCreate: true },
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/records$/,
        () =>
          json(
            400,
            failure("invalid", "2 fields need changes.", {
              issues: [
                { path: ["values", "vendor"], message: "Sentinel vendor is required." },
                { path: ["values", "amount"], message: "Sentinel amount must be a number." },
              ],
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const form = await openNewRecord(canvas, userEvent);
    const vendor = form.getByRole("textbox", { name: "Sentinel vendor" });
    // The dialog gives its first field focus a frame after it shows.
    await waitFor(() => expect(vendor).toHaveFocus());
    await expect(form.queryByRole("textbox", { name: /Sentinel amount/ })).toBeNull();
    await userEvent.click(form.getByRole("button", { name: "More fields (2)" }));
    const amount = form.getByRole("textbox", { name: /Sentinel amount/ });
    await userEvent.type(amount, "lots");
    await userEvent.click(form.getByRole("button", { name: "Create record" }));
    await waitFor(() => expect(vendor).toHaveAccessibleDescription("Sentinel vendor is required."));
    await expect(vendor).toHaveFocus();
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await expect(form.getByRole("combobox", { name: /Sentinel category/ })).toBeVisible();
    // Changed, a field's problem goes; the others stand until the next answer.
    await userEvent.type(vendor, "Northwind");
    await waitFor(() => expect(vendor).not.toHaveAttribute("aria-invalid"));
    await expect(amount).toHaveAttribute("aria-invalid", "true");
  },
};

/**
 * Escape closes New record and keeps what was typed for the next one, as Linear's draft; Discard
 * empties it, asked first.
 */
export const NewRecordDraft: Story = {
  name: "New record draft",
  args: { mayCreate: true },
  beforeEach: () => mockApi([]),
  play: async ({ canvas, userEvent }) => {
    const opened = () => openNewRecord(canvas, userEvent);
    let form = await opened();
    await expect(form.queryByRole("button", { name: "Discard" })).toBeNull();
    await userEvent.keyboard("Sentinel draft");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("form", { name: "New purchase request" })).toBeNull(),
    );
    // Focus goes back to New, which opened it.
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "New purchase request" })).toHaveFocus(),
    );
    form = await opened();
    await expect(form.getByRole("textbox", { name: "Sentinel vendor" })).toHaveValue(
      "Sentinel draft",
    );
    await userEvent.click(form.getByRole("button", { name: "Discard" }));
    // Asked in a dialog over New record's.
    const asked = within(
      await within(document.body).findByRole("alertdialog", {
        name: "Discard this purchase request?",
      }),
    );
    await userEvent.click(asked.getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(form.getByRole("textbox", { name: "Sentinel vendor" })).toHaveValue(""),
    );
  },
};

let posts = 0;
/** Each create answered as made, counted in `posts`. */
const countingCreates = () => {
  posts = 0;
  return creating(() => {
    posts += 1;
    return json(201, recordRow(7));
  });
};

/** The API a story that creates records answers: each create by `answer`, the list read again. */
const creating = (answer: () => Response | Promise<Response>) =>
  mockApi([
    [/POST .*\/records$/, answer],
    [/GET .*\/records/, () => json(200, { items: [recordRow(1)], next_cursor: null, total: 1 })],
  ]);

/** Create more keeps the form open and empty for the next record, and says which one was made. */
export const NewRecordCreateMore: Story = {
  name: "New record, create more",
  args: { mayCreate: true },
  beforeEach: countingCreates,
  play: async ({ canvas, userEvent }) => {
    const form = await openNewRecord(canvas, userEvent);
    await userEvent.click(form.getByRole("checkbox", { name: "Create more" }));
    const vendor = form.getByRole("textbox", { name: "Sentinel vendor" });
    await userEvent.type(vendor, "Sentinel made");
    await userEvent.click(form.getByRole("button", { name: "Create record" }));
    await waitFor(() => expect(form.getByRole("status")).toHaveTextContent(/^Created /));
    const fresh = form.getByRole("textbox", { name: "Sentinel vendor" });
    await expect(fresh).toHaveValue("");
    await waitFor(() => expect(fresh).toHaveFocus());
    // And the next one is a write of its own.
    await userEvent.type(fresh, "Sentinel second");
    await userEvent.click(form.getByRole("button", { name: "Create record" }));
    await waitFor(() => expect(posts).toBe(2));
    // Create more stays on: the form is still open for a third.
    await waitFor(() =>
      expect(form.getByRole("textbox", { name: "Sentinel vendor" })).toHaveValue(""),
    );
    await expect(form.getByRole("checkbox", { name: "Create more" })).toBeChecked();
  },
};

/** Display open: Ordering and the columns as toggles, each the reader's own (axe on the panel). */
export const DisplayOpen: Story = {
  name: "Display open",
  globals: wide,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Display · Last changed first/ }));
    const panel = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "Display" }),
    );
    await expect(panel.getByRole("combobox", { name: "Ordering" })).toHaveValue("updated|desc");
    await expect(panel.getByRole("button", { name: "Sentinel amount" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  },
};

const SAVED_VIEW = "0190a000-0000-7000-8000-0000000000e1";

/**
 * On a shared View the reader may change, with their own order over it, Set default for everyone
 * waits for the server: "Sending" in its question, then a refusal inside it, which stays open
 * (quality web-9b, C).
 */
export const SetDefaultRefused: Story = {
  name: "Set default refused",
  globals: wide,
  parameters: {
    url: `/?view=${SAVED_VIEW}`,
    queries: [
      ...queries().filter(
        ([key]) => JSON.stringify(key) !== JSON.stringify(keys.viewPreferences(PROJECT_ID)),
      ),
      [
        keys.viewPreferences(PROJECT_ID),
        {
          items: [
            {
              view_key: recordListKey(OBJECT_ID, SAVED_VIEW),
              display: { sort: "created", direction: "asc" },
              filter: null,
              insight: null,
              updated_at: "2026-09-01T09:00:00.000Z",
            },
          ],
        },
      ],
      [
        recordViews(PROJECT_ID, OBJECT_ID).queryKey,
        {
          items: [
            viewRow({
              id: SAVED_VIEW,
              name: "Sentinel shared records",
              target: "records",
              object_id: OBJECT_ID,
              is_shared: true,
              definition: { sort: "updated", direction: "desc", group: "none", columns: [] },
            }),
          ],
          next_cursor: null,
        },
      ],
    ],
  },
  beforeEach: () =>
    mockApi([
      [/^PATCH .*\/views\/[^/?]+$/, held(() => json(409, failure("conflict", VIEW_CHANGED)))],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^Display · / }));
    const panel = within(await screen.findByRole("dialog", { name: "Display" }));
    await userEvent.click(panel.getByRole("button", { name: "Set default for everyone" }));
    await setDefaultRefused("display", userEvent, release);
  },
};

/**
 * A refused create, Discard, then two creates with Create more: each round is a write of its own.
 * The required vendor left empty is refused in the browser, nothing sent (owner, 24 October).
 */
export const NewRecordAfterARefusal: Story = {
  name: "New record after a refusal",
  args: { mayCreate: true },
  beforeEach: countingCreates,
  play: async ({ canvas, userEvent }) => {
    const form = await openNewRecord(canvas, userEvent);
    await userEvent.click(form.getByRole("button", { name: "Create record" }));
    const vendor = form.getByRole("textbox", { name: "Sentinel vendor" });
    await waitFor(() => expect(vendor).toHaveAccessibleDescription("Sentinel vendor is required."));
    await expect(posts).toBe(0);
    await userEvent.type(vendor, "Sentinel thrown");
    await userEvent.click(form.getByRole("button", { name: "Discard" }));
    await userEvent.click(
      within(await within(document.body).findByRole("alertdialog")).getByRole("button", {
        name: "Discard",
      }),
    );
    await waitFor(() => expect(within(document.body).queryByRole("alertdialog")).toBeNull());
    await waitFor(() =>
      expect(document.querySelector('[data-slot="alert-dialog-content"]')).toBeNull(),
    );
    await userEvent.click(form.getByRole("checkbox", { name: "Create more" }));
    await userEvent.type(form.getByRole("textbox", { name: "Sentinel vendor" }), "Sentinel one");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(posts).toBe(1));
    await waitFor(() =>
      expect(form.getByRole("textbox", { name: "Sentinel vendor" })).toHaveValue(""),
    );
    await userEvent.type(form.getByRole("textbox", { name: "Sentinel vendor" }), "Sentinel two");
    await userEvent.click(form.getByRole("button", { name: "Create record" }));
    await waitFor(() => expect(posts).toBe(2));
  },
};

/** What a bulk edit sent: its dry runs, then its change and its Undo. */
const bulk: { dry: unknown[]; sent: unknown[] } = { dry: [], sent: [] };
const changedRow = (n: number) => ({
  ...recordRow(n, {
    values: { ...recordRow(n).values, category: { option_id: "services" } },
  }),
  // What it held before, as the server read it, which the Undo sends back (review S3).
  previous: { category: null },
  changed: ["category"],
});

/**
 * Records are selected as cases are (RL-7): a row's checkbox, then Shift with a press for a run;
 * the bar's Edit opens above it, the attribute then its value, and says what the change re-checks
 * before it is sent, from its dry run; Change sends it, the toast says it with Undo, which sends
 * each record's earlier value with what the change set as expected.
 */
export const BulkEdit: Story = {
  name: "Bulk edit",
  globals: wide,
  args: { mayEdit: true },
  decorators: [
    (Story) => (
      <>
        <Story />
        <AppToaster />
      </>
    ),
  ],
  beforeEach: () => {
    bulk.dry.length = 0;
    bulk.sent.length = 0;
    // The dry run and the change answer alike; each is kept to say what was sent.
    const answered = (into: unknown[]) => (_request: Request, body: unknown) => {
      into.push(body);
      return json(200, {
        items: [changedRow(1), changedRow(2)],
        refused: [],
        rechecks: { any: true, count: 2 },
      });
    };
    return mockApi([
      [/^POST .*\/records\/updates\?dry_run=true$/, answered(bulk.dry)],
      [/^POST .*\/records\/updates$/, answered(bulk.sent)],
    ]);
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("checkbox", { name: "Select Sentinel vendor 1" }));
    await userEvent.click(canvas.getByRole("checkbox", { name: "Select Sentinel vendor 2" }));
    const bar = within(canvas.getByRole("region", { name: "Selected rows" }));
    await expect(bar.getByText("2 selected")).toBeVisible();
    await userEvent.click(bar.getByRole("button", { name: "Edit…" }));
    const body = within(canvasElement.ownerDocument.body);
    const layer = within(await body.findByRole("form", { name: "Edit 2 purchase requests" }));
    await userEvent.selectOptions(
      layer.getByRole("combobox", { name: "Attribute" }),
      "Sentinel category",
    );
    await userEvent.selectOptions(
      await layer.findByRole("combobox", { name: /Sentinel category/ }),
      "Sentinel services",
    );
    await expect(
      await layer.findByText("Changing 2 purchase requests. It re-checks 2 open cases."),
    ).toBeVisible();
    await expect(bulk.sent).toEqual([]);
    await userEvent.click(layer.getByRole("button", { name: "Change 2 purchase requests" }));
    await waitFor(() =>
      expect(bulk.sent).toEqual([
        {
          records: [1, 2].map((n) => ({
            record_id: recordRow(n).id,
            values: { category: { option_id: "services" } },
          })),
        },
      ]),
    );
    await expect(
      await body.findByText("Changed Sentinel category of 2 purchase requests"),
    ).toBeVisible();
    // The selection stays, as Linear keeps it after a bulk act.
    await expect(bar.getByText("2 selected")).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(bulk.sent.at(-1)).toEqual({
        records: [1, 2].map((n) => ({
          record_id: recordRow(n).id,
          values: { category: null },
          expected: { category: { option_id: "services" } },
        })),
      }),
    );
  },
};

/** The bulk edit's mocks: its dry runs and changes kept, the Undo's answer as `undone` gives it. */
const bulkApi = (
  undone?: (body: { records: { record_id: string }[] }) => unknown,
  undoneStatus = 200,
) => {
  bulk.dry.length = 0;
  bulk.sent.length = 0;
  const changed = {
    items: [changedRow(1), changedRow(2)],
    refused: [],
    rechecks: { any: false, count: 0 },
  };
  return mockApi([
    [
      /^POST .*\/records\/updates\?dry_run=true$/,
      (_request, body) => {
        bulk.dry.push(body);
        return json(200, changed);
      },
    ],
    [
      /^POST .*\/records\/updates$/,
      (_request, body) => {
        bulk.sent.push(body);
        const undo = bulk.sent.length > 1 && undone;
        return undo ? json(undoneStatus, undone(body as never)) : json(200, changed);
      },
    ],
  ]);
};

/** Opens the bulk edit on the first two rows, on the attribute named. */
async function editTwo(
  canvas: ReturnType<typeof within>,
  userEvent: {
    click: (e: Element) => Promise<void>;
    selectOptions: (e: Element, v: string) => Promise<void>;
  },
  attribute: string,
) {
  await userEvent.click(canvas.getByRole("checkbox", { name: "Select Sentinel vendor 1" }));
  await userEvent.click(canvas.getByRole("checkbox", { name: "Select Sentinel vendor 2" }));
  await userEvent.click(
    within(canvas.getByRole("region", { name: "Selected rows" })).getByRole("button", {
      name: "Edit…",
    }),
  );
  const layer = within(await screen.findByRole("form", { name: "Edit 2 purchase requests" }));
  await userEvent.selectOptions(layer.getByRole("combobox", { name: "Attribute" }), attribute);
  return layer;
}

/**
 * A word typed into a text value sends one dry run once typing rests, never one a key, and the
 * line says it is checking meanwhile (review S2).
 */
export const BulkEditTyping: Story = {
  name: "Bulk edit, typing",
  globals: wide,
  args: { mayEdit: true },
  beforeEach: () => bulkApi(),
  play: async ({ canvas, userEvent }) => {
    const layer = await editTwo(canvas, userEvent, "Sentinel vendor");
    await userEvent.type(
      await layer.findByRole("textbox", { name: /Sentinel vendor/ }),
      "Northwind",
    );
    await expect(layer.getByText("Checking what this changes")).toBeVisible();
    await waitFor(() => expect(bulk.dry).toHaveLength(1));
    await settled();
    await expect(bulk.dry).toHaveLength(1);
  },
};

/** A bulk edit's Undo story: the toasts beside the list, its mocks, and what its toast says. */
const undoStory = (name: string, mocks: () => unknown, says: string): Story => ({
  name,
  globals: wide,
  args: { mayEdit: true },
  decorators: [
    (Story) => (
      <>
        <Story />
        <AppToaster />
      </>
    ),
  ],
  beforeEach: () => {
    mocks();
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const layer = await editTwo(canvas, userEvent, "Sentinel category");
    await userEvent.selectOptions(
      await layer.findByRole("combobox", { name: /Sentinel category/ }),
      "Sentinel services",
    );
    await userEvent.click(await layer.findByRole("button", { name: "Change 2 purchase requests" }));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("button", { name: "Undo" }));
    await expect(await body.findByText(says)).toBeVisible();
    // Never an "Undone:" over it, which would claim every record went back.
    await expect(body.queryByText(/^Undone:/)).toBeNull();
  },
});

/** A colleague's change on a record since, which an Undo leaves, in the server's sentence. */
const since = (who: string) =>
  `${who} changed Sentinel category since. This would replace their change.`;

/**
 * An Undo that cannot put every record back says which it left and why, by the record's name,
 * and sends each record's earlier value as the server answered it (review S3).
 */
export const BulkEditUndoLeft = undoStory(
  "Bulk edit, Undo leaves one",
  () =>
    bulkApi(() => ({
      items: [{ ...recordRow(1), previous: {}, changed: ["category"] }],
      refused: [{ record_id: recordRow(2).id, message: since("Sam Lee"), issues: [] }],
      rechecks: { any: false, count: 0 },
    })),
  `1 of 2 put back. Sentinel vendor 2: ${since("Sam Lee")}`,
);

/**
 * An Undo none of whose records can go back says so, and names each with why, not one sentence
 * for all (re-check R2-S2).
 */
export const BulkEditUndoLeavesAll = undoStory(
  "Bulk edit, Undo leaves all",
  () =>
    bulkApi(
      () =>
        failure("conflict", since("Sam Lee"), {
          refused_records: [1, 2].map((n) => ({
            record_id: recordRow(n).id,
            message: since(n === 1 ? "Sam Lee" : "Ada Approver"),
            issues: [],
          })),
        }),
      409,
    ),
  `None of 2 put back. Sentinel vendor 1: ${since("Sam Lee")} Sentinel vendor 2: ${since("Ada Approver")}`,
);

/** Each table row keeps the row standard (VS-1, VS-2): 44 px, its name 13 px at 500. */
export const RowStandardWide: Story = {
  name: "Row standard, wide",
  globals: wide,
  play: async ({ canvas }) => {
    const table = canvas.getByRole("table", { name: "Purchase requests" });
    await expectRows([...table.querySelectorAll<HTMLElement>("tbody tr")]);
  },
};

/** On a phone each record is at least 44 px, its name 16 px (VS-2). */
export const RowStandardPhone: Story = {
  name: "Row standard, phone",
  globals: phone,
  play: async ({ canvas }) => {
    const list = canvas.getByRole("list", { name: "Purchase requests" });
    await expectRows([...list.querySelectorAll<HTMLElement>(":scope > li")]);
  },
};
