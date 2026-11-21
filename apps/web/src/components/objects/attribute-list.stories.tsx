import type { AttributeTypeName } from "@ofrecord/schemas/lists";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { attributeTypeLabels } from "@/lib/format";
import { keys } from "@/lib/keys";
import { type Attribute, attributeList, objectList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import { expectStill, layerShown, openSheet } from "@/testing/stability";
import {
  attributeRow,
  definitionManager,
  mockApi,
  OBJECT_ID,
  objectRow,
  PROJECT_ID,
  partyObject,
  type Route,
  session,
  withToaster,
} from "@/testing/stories";
import { AttributeList } from "./attribute-list";

const rows = [
  attributeRow(1, "amount", "currency", { currency: "USD" }, { is_required: true }),
  attributeRow(2, "vendor", "text", {}, { is_unique: true }),
  attributeRow(3, "category", "select", {
    options: [
      { id: "equipment", label: "Sentinel equipment" },
      { id: "services", label: "Sentinel services" },
    ],
  }),
  attributeRow(4, "name", "text", {}, { is_builtin: true, is_required: true }),
  attributeRow(5, "fax", "phone", {}, { archived_at: "2026-09-10T09:00:00.000Z" }),
  attributeRow(6, "score", "rating", { max: 5 }),
  attributeRow(7, "weight", "number", { decimal_places: 0 }),
];
const page = { items: rows, next_cursor: null };
const queries = (reader = definitionManager(), listed = page) => [
  [keys.session(), reader],
  [attributeList({ object_id: OBJECT_ID }).queryKey, listed],
  [objectList(PROJECT_ID).queryKey, { items: [objectRow(), partyObject], next_cursor: null }],
];

/** The list read again after a write, behind the story's own answers. */
const api =
  (writes: Route[] = []) =>
  () =>
    mockApi([...writes, [/GET \/api\/v1\/attributes/, () => json(200, page)]]);

const meta = {
  title: "Objects/Attribute list",
  component: AttributeList,
  args: { owner: { object_id: OBJECT_ID }, projectId: PROJECT_ID, editable: true },
  parameters: { queries: queries() },
  beforeEach: api(),
} satisfies Meta<typeof AttributeList>;
export default meta;
type Story = StoryObj<typeof meta>;

const sent: Record<string, unknown>[] = [];

/** The page and the dialog portalled over it, which every play reads through. */
const canvas = screen;

/** Chooses a new attribute's type from the type picker's list, by the type's key. */
async function chooseType(
  userEvent: { click: (element: Element) => Promise<void> },
  form: ReturnType<typeof within>,
  type: AttributeTypeName,
) {
  await userEvent.click(form.getByRole("combobox", { name: "Type" }));
  const list = within(await screen.findByRole("listbox", { name: "Types" }));
  await userEvent.click(
    list.getByRole("option", { name: new RegExp(`^${attributeTypeLabels[type]} `) }),
  );
}
const card = (canvas: ReturnType<typeof within>, name: string) =>
  canvas.getByRole("button", { name: new RegExp(`^Sentinel ${name}`) });

/**
 * The attributes in the order they were made, each its name, its type, its settings, its flags,
 * and its options; a built-in one a static row; Add attribute after them, and the archived behind
 * their disclosure, closed.
 */
export const List: Story = {
  play: async () => {
    const list = within(canvas.getByRole("list", { name: "Attributes" }));
    await expect(list.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Sentinel amountCurrencyUSDRequired",
      "Sentinel vendorNames each recordTextUnique",
      "Sentinel categoryChoiceSentinel equipment, Sentinel services",
      "Sentinel scoreRatingMaximum 5",
      "Sentinel weightNumberNo decimal places",
    ]);
    await expect(list.getByText("Sentinel name")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Add attribute" })).toBeVisible();
    await expect(canvas.getByText("Archived (1)")).toBeVisible();
    await expect(canvas.queryByText("Sentinel fax")).toBeNull();
  },
};

/**
 * A row opens a dialog over the list, which never moves (CT-3), focus on its name, the key the API uses under
 * More; the arrows move between rows; Escape closes it with focus back on the row.
 */
export const OpenRow: Story = {
  play: async ({ userEvent }) => {
    card(canvas, "amount").focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(card(canvas, "vendor")).toHaveFocus();
    await expectStill(card(canvas, "vendor"), "press");
    const row = await layerShown("dialog", "Edit Sentinel vendor");
    await waitFor(() => expect(row.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await expect(row.queryByText(/^Key used by the API/)).toBeNull();
    await userEvent.click(row.getByRole("button", { name: "More" }));
    await expect(row.getByText(/^Key used by the API/)).toHaveTextContent(
      "Key used by the API: vendor",
    );
    await expect(row.getByRole("checkbox", { name: "Unique" })).toBeChecked();
    await expect(row.queryByRole("checkbox", { name: "Multiple values" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(card(canvas, "vendor")).toHaveFocus());
  },
};

/** A choice's saved options are renamed, never removed; one added can be, focus going to the one before. */
export const SelectWithOptions: Story = {
  play: async ({ userEvent }) => {
    await userEvent.click(card(canvas, "category"));
    const options = within(canvas.getByRole("group", { name: "Options" }));
    await expect(options.getByRole("textbox", { name: "Option 1" })).toHaveValue(
      "Sentinel equipment",
    );
    await expect(options.queryByRole("button", { name: /^Remove/ })).toBeNull();
    await userEvent.click(options.getByRole("button", { name: "Add option" }));
    const added = options.getByRole("textbox", { name: "Option 3" });
    await waitFor(() => expect(added).toHaveFocus());
    await userEvent.click(options.getByRole("button", { name: "Remove option 3" }));
    await waitFor(() => expect(options.getByRole("textbox", { name: "Option 2" })).toHaveFocus());
  },
};

/** Enter in an option's label adds the next option and sends nothing. */
export const EnterAddsOption: Story = {
  beforeEach: api([[/POST \/api\/v1\/attributes$/, () => json(500, {})]]),
  play: async ({ userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add attribute" }));
    const form = within(canvas.getByRole("form", { name: "New attribute" }));
    await waitFor(() => expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await userEvent.keyboard("Priority");
    await chooseType(userEvent, form, "select");
    await userEvent.click(form.getByRole("button", { name: "Add option" }));
    await userEvent.keyboard("Low{Enter}");
    await waitFor(() => expect(form.getByRole("textbox", { name: "Option 2" })).toHaveFocus());
    await expect(form.getByRole("textbox", { name: "Option 1" })).toHaveValue("Low");
    await expect(canvas.getByRole("form", { name: "New attribute" })).toBeVisible();
  },
};

/**
 * An option left blank: the browser refuses it by the contract (schemas D-2) and the server's dry
 * run agrees, so the contract's sentence shows under that option, with focus in its label.
 */
export const BlankOption: Story = {
  beforeEach: api([
    [
      /PATCH \/api\/v1\/attributes\//,
      () =>
        json(
          400,
          failure("invalid", "Each option needs a label.", {
            issues: [
              {
                path: ["config", "options", 2, "label"],
                message: "Each option needs a label.",
              },
            ],
          }),
        ),
    ],
  ]),
  play: async ({ userEvent }) => {
    await userEvent.click(card(canvas, "category"));
    await userEvent.click(canvas.getByRole("button", { name: "Add option" }));
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    const blank = canvas.getByRole("textbox", { name: "Option 3" });
    await waitFor(() => expect(blank).toHaveFocus());
    await expect(blank).toHaveAttribute("aria-invalid", "true");
    await expect(blank).toHaveAccessibleDescription("Each option needs a label.");
  },
};

/** A rating's maximum is sent as a number over the configuration the attribute held; a new currency's code as typed. */
export const SavesTypeFields: Story = {
  beforeEach: () =>
    mockApi([
      [
        /PATCH \/api\/v1\/attributes\//,
        (_request, body) => {
          sent.push(body);
          return json(200, rows[5]);
        },
      ],
      [
        /POST \/api\/v1\/attributes$/,
        (_request, body) => {
          sent.push(body);
          return json(201, attributeRow(7, "cost", "currency", { currency: "EUR" }));
        },
      ],
      [/GET \/api\/v1\/attributes/, () => json(200, page)],
    ]),
  play: async ({ userEvent }) => {
    sent.length = 0;
    await userEvent.click(card(canvas, "score"));
    const max = canvas.getByRole("spinbutton", { name: "Maximum" });
    await userEvent.clear(max);
    await userEvent.type(max, "8");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await expect(sent[0]?.config).toEqual({ max: 8 });
    await userEvent.click(canvas.getByRole("button", { name: "Add attribute" }));
    const form = within(canvas.getByRole("form", { name: "New attribute" }));
    await waitFor(() => expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await userEvent.keyboard("Cost");
    await chooseType(userEvent, form, "currency");
    // A currency starts filled in, as Attio's does, so a dollar amount is one choice (A18).
    const currency = form.getByRole("textbox", { name: "Currency" });
    await expect(currency).toHaveValue("USD");
    // Places up to the currency's own, its own chosen while none is set, each with an example.
    const places = form.getByRole("combobox", { name: "Decimal places" });
    const choices = () => Array.from(places.querySelectorAll("option"), (o) => o.textContent);
    await expect(choices()).toEqual([
      "0 · 1,251 USD",
      "1 · 1,250.5 USD",
      "2 · 1,250.50 USD (USD's decimals)",
    ]);
    await expect(places).toHaveDisplayValue("2 · 1,250.50 USD (USD's decimals)");
    await userEvent.clear(currency);
    await userEvent.type(currency, "JPY");
    await expect(choices()).toEqual(["0 · 1,251 JPY (JPY's decimals)"]);
    await userEvent.clear(currency);
    await userEvent.type(currency, "EUR");
    await expect(places).toHaveDisplayValue("2 · 1,250.50 EUR (EUR's decimals)");
    await userEvent.click(form.getByRole("button", { name: "Add attribute" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    // The currency's own places are no setting, so none is sent.
    await expect(sent[1]).toMatchObject({ slug: "cost", type: "currency" });
    await expect(sent[1]?.config).toEqual({ currency: "EUR" });
  },
};

/**
 * A number's decimal places (Attio's number format): a select of "As typed" and 0 to 4, each with
 * 1250.5 shown at it; the row says the setting, and "As typed" sends the settings without it.
 */
export const DecimalPlaces: Story = {
  name: "Decimal places",
  beforeEach: () => {
    let weight = attributeRow(7, "weight", "number", { decimal_places: 0 });
    return mockApi([
      [
        /PATCH \/api\/v1\/attributes\//,
        (_request, body) => {
          sent.push(body);
          weight = attributeRow(7, "weight", "number", body.config as never);
          return json(200, weight);
        },
      ],
      [
        /GET \/api\/v1\/attributes/,
        () => json(200, { ...page, items: rows.map((r) => (r.slug === "weight" ? weight : r)) }),
      ],
    ]);
  },
  play: async ({ userEvent }) => {
    sent.length = 0;
    await userEvent.click(card(canvas, "weight"));
    const places = canvas.getByRole("combobox", { name: "Decimal places" });
    await expect(Array.from(places.querySelectorAll("option"), (o) => o.textContent)).toEqual([
      "As typed",
      "0 · 1,251",
      "1 · 1,250.5",
      "2 · 1,250.50",
      "3 · 1,250.500",
      "4 · 1,250.5000",
    ]);
    await expect(places).toHaveValue("0");
    await userEvent.selectOptions(places, "2 · 1,250.50");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await expect(sent[0]?.config).toEqual({ decimal_places: 2 });
    await waitFor(() =>
      expect(card(canvas, "weight")).toHaveTextContent("Sentinel weightNumber2 decimal places"),
    );
    await userEvent.click(card(canvas, "weight"));
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Decimal places" }),
      "As typed",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    await expect(sent[1]?.config).toEqual({});
    await waitFor(() =>
      expect(card(canvas, "weight")).toHaveTextContent(/^Sentinel weightNumber$/),
    );
  },
};

/** Decimal places the server refuses: its sentence at the select, which takes focus, and no alert. */
export const DecimalPlacesProblem: Story = {
  name: "Decimal places problem",
  beforeEach: api([
    [
      /PATCH \/api\/v1\/attributes\//,
      () =>
        json(
          400,
          failure("invalid", "Sentinel decimal places.", {
            issues: [{ path: ["config", "decimal_places"], message: "Sentinel decimal places." }],
          }),
        ),
    ],
  ]),
  play: async ({ userEvent }) => {
    await userEvent.click(card(canvas, "weight"));
    const places = canvas.getByRole("combobox", { name: "Decimal places" });
    await userEvent.selectOptions(places, "3 · 1,250.500");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(places).toHaveAccessibleDescription("Sentinel decimal places."));
    await expect(places).toHaveFocus();
    await expect(places).toHaveAttribute("aria-invalid", "true");
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** The list with one more row, as first read and read again after a write. */
const withRow = (row: Attribute, writes: Route[] = []) => {
  const listed = { items: [...rows, row], next_cursor: null };
  return {
    parameters: { queries: queries(definitionManager(), listed) },
    beforeEach: () => mockApi([...writes, [/GET \/api\/v1\/attributes/, () => json(200, listed)]]),
  };
};
const choicesOf = (select: HTMLElement) =>
  Array.from(select.querySelectorAll("option"), (o) => o.textContent);

/**
 * A currency's places past its own decimals, set through the API, which the select does not
 * offer: shown as they are and chosen, so the select never says another setting than the row.
 */
export const DecimalPlacesPastTheCurrency: Story = {
  name: "Decimal places past the currency's",
  ...withRow(attributeRow(8, "fee", "currency", { currency: "USD", decimal_places: 4 })),
  play: async ({ userEvent }) => {
    await expect(card(canvas, "fee")).toHaveTextContent(
      /^Sentinel feeCurrencyUSD4 decimal places$/,
    );
    await userEvent.click(card(canvas, "fee"));
    const places = canvas.getByRole("combobox", { name: "Decimal places" });
    await expect(choicesOf(places)).toEqual([
      "0 · 1,251 USD",
      "1 · 1,250.5 USD",
      "2 · 1,250.50 USD (USD's decimals)",
      "4 · 1,250.5000 USD",
    ]);
    await expect(places).toHaveDisplayValue("4 · 1,250.5000 USD");
  },
};

/**
 * A currency's own decimals set through the API are no setting: the row says nothing of them and
 * the select chooses the currency's own, as when none is set.
 */
export const DecimalPlacesTheCurrencysOwn: Story = {
  name: "Decimal places the currency's own",
  ...withRow(attributeRow(8, "fee", "currency", { currency: "USD", decimal_places: 2 })),
  play: async ({ userEvent }) => {
    await expect(card(canvas, "fee")).toHaveTextContent(/^Sentinel feeCurrencyUSD$/);
    await userEvent.click(card(canvas, "fee"));
    await expect(canvas.getByRole("combobox", { name: "Decimal places" })).toHaveDisplayValue(
      "2 · 1,250.50 USD (USD's decimals)",
    );
  },
};

/**
 * A new currency's places past the decimals of the code it changes to are dropped, so the select
 * offers what it shows and nothing past it is sent.
 */
export const DecimalPlacesFollowTheCurrency: Story = {
  name: "Decimal places follow the currency",
  beforeEach: api([
    [
      /POST \/api\/v1\/attributes$/,
      (_request, body) => {
        sent.push(body);
        return json(201, attributeRow(8, "fee", "currency", { currency: "JPY" }));
      },
    ],
  ]),
  play: async ({ userEvent }) => {
    sent.length = 0;
    await userEvent.click(canvas.getByRole("button", { name: "Add attribute" }));
    const form = within(canvas.getByRole("form", { name: "New attribute" }));
    await waitFor(() => expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await userEvent.keyboard("Fee");
    await chooseType(userEvent, form, "currency");
    const places = form.getByRole("combobox", { name: "Decimal places" });
    await userEvent.selectOptions(places, "1 · 1,250.5 USD");
    const currency = form.getByRole("textbox", { name: "Currency" });
    await userEvent.clear(currency);
    await userEvent.type(currency, "JPY");
    await expect(choicesOf(places)).toEqual(["0 · 1,251 JPY (JPY's decimals)"]);
    await userEvent.click(form.getByRole("button", { name: "Add attribute" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await expect(sent[0]?.config).toEqual({ currency: "JPY" });
  },
};

/** A built-in attribute is a static row: its facts, with nothing to open, save, or archive. */
export const BuiltIn: Story = {
  play: async () => {
    const list = within(canvas.getByRole("list", { name: "Attributes" }));
    await expect(list.getByText("Built in")).toBeVisible();
    await expect(list.queryByRole("button", { name: /^Sentinel name/ })).toBeNull();
  },
};

/**
 * The archived open from their disclosure, each with Restore, the way back once Archive's toast
 * has gone (final review S15; FB-1).
 */
export const ArchivedGroup: Story = {
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/attributes\/[^/]+\/restore$/,
        (request) => {
          sent.push({ restored: new URL(request.url).pathname });
          return json(200, { ...rows[4], archived_at: null });
        },
      ],
      [/GET \/api\/v1\/attributes/, () => json(200, page)],
    ]),
  play: async ({ userEvent }) => {
    sent.length = 0;
    await userEvent.click(canvas.getByText("Archived (1)"));
    const archived = within(canvas.getByRole("list", { name: "Archived attributes" }));
    await expect(archived.getByText("Sentinel fax")).toBeVisible();
    await userEvent.click(archived.getByRole("button", { name: "Restore Sentinel fax" }));
    await waitFor(() =>
      expect(sent).toEqual([{ restored: `/api/v1/attributes/${rows[4]?.id}/restore` }]),
    );
  },
};

/** A name the server refuses: its sentence at Name, which takes focus, and no alert. */
export const NameProblem: Story = {
  beforeEach: api([
    [
      /PATCH \/api\/v1\/attributes\//,
      () =>
        json(
          400,
          failure("invalid", "Sentinel enter a name.", {
            issues: [{ path: ["name"], message: "Sentinel enter a name." }],
          }),
        ),
    ],
  ]),
  play: async ({ userEvent }) => {
    await userEvent.click(card(canvas, "vendor"));
    const name = canvas.getByRole("textbox", { name: "Name" });
    // A name the contract takes and the server refuses, so the server's sentence shows.
    await userEvent.clear(name);
    await userEvent.type(name, "Sentinel taken");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    // The field's description, its type, then the problem.
    await waitFor(() => expect(name).toHaveAccessibleDescription("Text Sentinel enter a name."));
    await expect(name).toHaveFocus();
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/**
 * Archive is not asked first (final review S15): the dialog closes, the row leaves, and a toast
 * says so with Undo, which sends restore-attribute, as Linear's archive offers Undo.
 */
export const ArchiveUndo: Story = {
  decorators: [withToaster],
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/attributes\/[^/]+\/(archive|restore)$/,
        (request) => {
          const act = new URL(request.url).pathname.split("/").at(-1);
          sent.push({ act });
          return json(200, {
            ...rows[0],
            archived_at: act === "archive" ? "2026-10-31T09:00:00Z" : null,
          });
        },
      ],
      [/GET \/api\/v1\/attributes/, () => json(200, page)],
    ]),
  play: async ({ userEvent }) => {
    sent.length = 0;
    await userEvent.click(card(canvas, "amount"));
    await layerShown("dialog", "Edit Sentinel amount");
    await userEvent.click(canvas.getByRole("button", { name: "Archive" }));
    await expect(canvas.queryByRole("alertdialog")).toBeNull();
    await waitFor(() =>
      expect(canvas.queryByRole("dialog", { name: "Edit Sentinel amount" })).toBeNull(),
    );
    await expect(await canvas.findByText("Archived Sentinel amount")).toBeVisible();
    await waitFor(() => expect(sent).toEqual([{ act: "archive" }]));
    await userEvent.click(canvas.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sent).toEqual([{ act: "archive" }, { act: "restore" }]));
  },
};

/** A use the server names as Archive is sent, missed by the list's read, is said in a toast. */
export const InUse: Story = {
  decorators: [withToaster],
  beforeEach: api([
    [
      /POST \/api\/v1\/attributes\/[^/]+\/archive$/,
      () =>
        json(
          422,
          failure("refused", "Sentinel Purchase request uses Amount in Legal review.", {
            refusal: { code: "attribute-in-use", message: "Sentinel refusal." },
          }),
        ),
    ],
  ]),
  play: async ({ userEvent }) => {
    await userEvent.click(card(canvas, "amount"));
    await layerShown("dialog", "Edit Sentinel amount");
    await userEvent.click(canvas.getByRole("button", { name: "Archive" }));
    await expect(
      await canvas.findByText("Sentinel Purchase request uses Amount in Legal review."),
    ).toBeVisible();
    // The toast that said it at once is taken back with the refusal.
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Undo" })).toBeNull());
  },
};

/**
 * A new attribute: its key follows its name, under More, a choice asks for its options, and Multiple values is
 * asked only of a type whose number of values it does not fix.
 */
export const NewAttribute: Story = {
  play: async ({ userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add attribute" }));
    const form = within(canvas.getByRole("form", { name: "New attribute" }));
    await waitFor(() => expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await userEvent.keyboard("Cost centre");
    await userEvent.click(form.getByRole("button", { name: "More" }));
    await expect(form.getByText(/^Key used by the API/)).toHaveTextContent(
      "Key used by the API: cost_centre",
    );
    await expect(form.queryByRole("textbox", { name: "Slug" })).toBeNull();
    await expect(form.getByRole("checkbox", { name: "Multiple values" })).not.toBeChecked();
    for (const type of ["select", "multi_select", "checkbox"] as const) {
      await chooseType(userEvent, form, type);
      await expect(form.queryByRole("checkbox", { name: "Multiple values" })).toBeNull();
    }
    await chooseType(userEvent, form, "multi_select");
    await expect(form.getByRole("group", { name: "Options" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Add attribute" })).toHaveFocus(),
    );
  },
};

/** A reader who may not change them sees static rows, options inline, and no Add attribute. */
export const Reader: Story = {
  args: { editable: false },
  parameters: { queries: queries(session()) },
  play: async () => {
    await expect(canvas.queryByRole("button", { name: "Add attribute" })).toBeNull();
    const list = within(canvas.getByRole("list", { name: "Attributes" }));
    await expect(list.queryByRole("button")).toBeNull();
    await expect(list.getByText("Sentinel equipment, Sentinel services")).toBeVisible();
  },
};

/**
 * At 390 px rows and the dialog's controls are at touch size, the dialog a sheet from the bottom,
 * and nothing scrolls sideways.
 */
export const Phone: Story = {
  tags: ["touch"],
  globals: { viewport: { value: "phone" } },
  play: async () => {
    await expect(card(canvas, "vendor").getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    await openSheet(card(canvas, "category"), "dialog", "Edit Sentinel category");
    for (const name of ["Save", "Cancel", "Archive", "Add option"]) {
      await expect(canvas.getByRole("button", { name }).getBoundingClientRect().height).toBe(44);
    }
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

/**
 * Which attribute names each record (wave 7): a select of the object's text and record
 * attributes of one value, "Choose an attribute" while none is, with what the rule names by; a choice sends `update-object` with its id.
 */
export const RecordNaming: Story = {
  name: "Record naming",
  beforeEach: api([
    [
      /PATCH .*\/objects\/[^/]+$/,
      (_request, body) => {
        sent.push(body);
        return json(200, objectRow({ title_attribute_id: body.title_attribute_id as string }));
      },
    ],
  ]),
  play: async ({ userEvent }) => {
    sent.length = 0;
    const naming = canvas.getByRole("combobox", { name: "Each record is named by" });
    await expect(naming).toHaveValue("");
    await expect(
      within(naming)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Choose an attribute", "Sentinel vendor", "Sentinel name"]);
    await expect(
      canvas.getByText(/^Until one is chosen, each record is named by its Sentinel vendor/),
    ).toBeVisible();
    await userEvent.selectOptions(naming, "Sentinel name");
    await waitFor(() => expect(sent).toEqual([{ title_attribute_id: rows[3]?.id }]));
  },
};

/** To a reader who may not define the object, which attribute names each record, in words. */
export const RecordNamingRead: Story = {
  name: "Record naming, read only",
  args: { editable: false },
  play: async () => {
    await expect(canvas.getByText("Each record is named by its Sentinel vendor.")).toBeVisible();
    await expect(canvas.queryByRole("combobox", { name: "Each record is named by" })).toBeNull();
  },
};

const inUse =
  "Sentinel approval uses Sentinel amount in Legal review. The form Sentinel intake sets Sentinel amount. Remove it there to archive Sentinel amount.";

/**
 * What uses each attribute, on its row, as Attio's object settings say it (OR-10): Archive is not
 * offered on one in use, and says why under the open row.
 */
export const UsedBy: Story = {
  beforeEach: api([
    [
      /GET \/api\/v1\/attribute-uses/,
      () =>
        json(200, {
          items: [
            {
              attribute_id: rows[0]?.id,
              processes: [
                { name: "Sentinel approval", project_name: null, parts: ["Legal review"] },
              ],
              forms: [{ name: "Sentinel intake", project_name: null }],
              hidden: 0,
              archive_refusal: inUse,
            },
          ],
          next_cursor: null,
        }),
    ],
  ]),
  play: async ({ userEvent }) => {
    const amount = await waitFor(() => {
      const row = card(canvas, "amount");
      expect(row).toHaveTextContent("Used by Sentinel approval, the form Sentinel intake");
      return row;
    });
    await expect(card(canvas, "vendor")).not.toHaveTextContent("Used by");
    await userEvent.click(amount);
    const archive = canvas.getByRole("button", { name: "Archive" });
    await expect(archive).toHaveAttribute("aria-disabled", "true");
    await expect(archive).toHaveAccessibleDescription(inUse);
  },
};

/**
 * Party's attributes, the organization's: one line says they are shared by every project, since
 * a change here applies everywhere (OBJ-X5).
 */
export const OrganizationsObject: Story = {
  args: { owner: { object_id: partyObject.id } },
  parameters: {
    queries: [
      [keys.session(), definitionManager()],
      [attributeList({ object_id: partyObject.id }).queryKey, page],
      [objectList(PROJECT_ID).queryKey, { items: [objectRow(), partyObject], next_cursor: null }],
    ],
  },
  play: async () => {
    await expect(
      canvas.getByText(
        "Parties are shared by every project in Example. Changes here apply everywhere.",
      ),
    ).toBeVisible();
  },
};

/**
 * Escape closes the dialog and keeps what was typed for the next Add attribute, as every create
 * dialog keeps its draft until Cancel (IN-2, review S4).
 */
export const KeepsDraft: Story = {
  name: "Keeps what was typed",
  play: async ({ userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add attribute" }));
    let form = await layerShown("dialog", "New attribute");
    await waitFor(() => expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await userEvent.keyboard("Cost centre");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Add attribute" })).toHaveFocus(),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Add attribute" }));
    form = await layerShown("dialog", "New attribute");
    await expect(form.getByRole("textbox", { name: "Name" })).toHaveValue("Cost centre");
    await userEvent.click(form.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(canvas.queryByRole("dialog")).toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Add attribute" }));
    form = await layerShown("dialog", "New attribute");
    await expect(form.getByRole("textbox", { name: "Name" })).toHaveValue("");
  },
};
