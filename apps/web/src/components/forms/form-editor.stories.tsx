import type { FormSchema } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import { attributeList, processList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  attributeRow,
  choicesQuery,
  FORM_ID,
  formQueries,
  formRow,
  formVersion,
  inPalette,
  keepDraft,
  mockApi,
  never,
  OBJECT_ID,
  offline,
  openPalette,
  page,
  partyObject,
  processListItem,
  purchaseForm,
  purchasing,
  type Route,
  recordRow,
  session,
  settled,
  withShell,
} from "@/testing/stories";
import { EditForm } from "./form-editor";

const v1 = formVersion(1, { ...purchaseForm, fields: purchaseForm.fields.slice(0, 1) });
const v2 = formVersion(2);
const changed: FormSchema = {
  ...purchaseForm,
  fields: purchaseForm.fields.map((f, i) => (i === 0 ? { ...f, label: "Sentinel why" } : f)),
};
const saving = new RegExp(`POST /api/v1/forms/${FORM_ID}/versions$`);
let sent: Record<string, unknown> | undefined;

/** Answers the editor's calls for one story with `handlers`; with `draft`, keeps it stored, edited from `base`. */
const api =
  (handlers: Route[] = [], options: { draft?: FormSchema; base?: string | null } = {}) =>
  () => {
    sent = undefined;
    mockApi(handlers);
    if (options.draft)
      keepDraft(
        { form_id: FORM_ID },
        options.draft,
        options.base === undefined ? v2.id : options.base,
      );
  };

const meta = {
  title: "Forms/Form editor",
  component: EditForm,
  args: { project: purchasing(), slug: "purchase-request" },
  parameters: { layout: "fullscreen", queries: formQueries() },
  beforeEach: api(),
  decorators: [withShell],
} satisfies Meta<typeof EditForm>;
export default meta;
type Story = StoryObj<typeof meta>;

const save = (canvas: ReturnType<typeof within>, n = 3) =>
  canvas.getByRole("button", { name: `Publish version ${n}` });
const preview = (canvas: ReturnType<typeof within>) =>
  within(canvas.getByRole("region", { name: "Preview" }));
const fields = (canvas: ReturnType<typeof within>) =>
  within(canvas.getByRole("list", { name: "Fields" }));
/** Add field, then the kind of question `kind` from its menu. */
const addField = async (canvas: ReturnType<typeof within>, kind: string) => {
  await userEvent.click(canvas.getByRole("button", { name: "Add field" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: kind }));
};

/**
 * The current version as it was saved: a card per field with its type, Required, and where it
 * saves; the preview draws the form as a requester sees it; Save disabled with why.
 */
export const PurchaseRequest: Story = {
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { name: "Sentinel purchase form", level: 1 }),
    ).toBeVisible();
    await expect(save(canvas)).toHaveAttribute("aria-disabled", "true");
    await expect(save(canvas)).toHaveAccessibleDescription("No changes to publish.");
    const [reason, amount, category] = fields(canvas).getAllByRole("button");
    await expect(reason).toHaveTextContent("Sentinel reason · Short answer · Required");
    await expect(amount).toHaveTextContent("Sentinel amount · Money · Saves to Sentinel amount");
    await expect(category).toHaveTextContent("Sentinel category · One choice · Only on this form");
    await expect(preview(canvas).getByRole("textbox", { name: "Sentinel reason" })).toBeVisible();
    await expect(
      preview(canvas).getByRole("combobox", { name: "Sentinel category (optional)" }),
    ).toBeVisible();
    await expect(preview(canvas).queryByRole("button", { name: /Start case/ })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Discard changes" })).toBeNull();
    // A form's checks are edited with the process that takes it in.
    await expect(
      canvas.getByText("Checks on this form are set in each process that takes it in."),
    ).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Purchase request" })).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request/edit",
    );
  },
};

/**
 * A form with no version starts with no field and no preview: Add field, then a kind, opens a new card with focus
 * on its label, the preview follows what is typed, and Save makes version 1.
 */
export const Fresh: Story = {
  parameters: { queries: formQueries({ versions: [] }) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("list", { name: "Fields" })).toBeNull();
    await expect(canvas.getByText("No fields yet.")).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "Preview" })).toBeNull();
    await expect(save(canvas, 1)).toHaveAttribute("aria-disabled", "true");
    await addField(canvas, "Short answer");
    const card = within(canvas.getByRole("group", { name: "Unnamed field" }));
    const label = card.getByRole("textbox", { name: "Label" });
    await expect(label).toHaveFocus();
    await userEvent.keyboard("Cost centre");
    await expect(
      preview(canvas).getByRole("textbox", { name: "Cost centre (optional)" }),
    ).toBeVisible();
    await expect(save(canvas, 1)).not.toHaveAttribute("aria-disabled", "true");
    await expect(canvas.getByRole("button", { name: "Discard changes" })).toBeVisible();
  },
};

/**
 * The keyboard alone adds a paragraph: Enter opens Add field's kinds, an arrow reaches Paragraph,
 * Enter adds it with focus on its label, and the preview asks it as a paragraph.
 */
export const AddByKeys: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole("button", { name: "Add field" }).focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Short answer" })).toHaveFocus(),
    );
    await userEvent.keyboard("{ArrowDown}");
    await expect(screen.getByRole("menuitem", { name: "Paragraph" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const card = within(await canvas.findByRole("group", { name: "Unnamed field" }));
    await waitFor(() => expect(card.getByRole("textbox", { name: "Label" })).toHaveFocus());
    await expect(card.getByRole("combobox", { name: "Type" })).toHaveDisplayValue("Paragraph");
    await userEvent.keyboard("Details");
    const asked = preview(canvas).getByRole("textbox", { name: "Details (optional)" });
    await expect(asked.tagName).toBe("TEXTAREA");
  },
};

/** Required is one press beside a closed card, which then says so, as the preview does. */
export const RequiredBesideTheCard: Story = {
  play: async ({ canvas }) => {
    const required = canvas.getByRole("checkbox", { name: "Required for Sentinel amount" });
    await expect(required).not.toBeChecked();
    await userEvent.click(required);
    await expect(required).toBeChecked();
    await expect(fields(canvas).getByRole("button", { name: /Sentinel amount/ })).toHaveTextContent(
      "Sentinel amount · Money · Required · Saves to Sentinel amount",
    );
    await expect(preview(canvas).getByRole("textbox", { name: "Sentinel amount" })).toBeVisible();
    await expect(save(canvas)).not.toHaveAttribute("aria-disabled", "true");
  },
};

/** At 390 px a closed card keeps the row's width beside its Required, its words wrapping by word. */
export const RequiredOnAPhone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const card = fields(canvas).getByRole("button", { name: /Sentinel reason/ });
    await expect(card.getBoundingClientRect().width).toBeGreaterThan(200);
    await expect(
      canvas.getByRole("checkbox", { name: "Required for Sentinel reason" }),
    ).toBeVisible();
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

/**
 * A saved field's card opens in place with focus on its label: its type fixed and read-only,
 * Required, Description, its currency, and Saves to; Escape closes it, focus back on its card.
 */
export const OpenCard: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(fields(canvas).getByRole("button", { name: /Sentinel amount/ }));
    const card = within(canvas.getByRole("group", { name: "Sentinel amount" }));
    await expect(card.getByRole("textbox", { name: "Label" })).toHaveFocus();
    await expect(card.getByRole("textbox", { name: "Type" })).toHaveAttribute("readonly");
    await expect(card.getByRole("textbox", { name: "Type" })).toHaveValue("Money");
    await expect(card.getByRole("textbox", { name: "Currency" })).toHaveValue("USD");
    await expect(card.getByRole("combobox", { name: "Saves to" })).toHaveValue("amount");
    await expect(card.getByRole("checkbox", { name: "Required" })).not.toBeChecked();
    await userEvent.keyboard("{Escape}");
    await expect(fields(canvas).getByRole("button", { name: /Sentinel amount/ })).toHaveFocus();
  },
};

/**
 * A new field's kind is chosen first, from Add field's menu; a choice's options are typed there and drawn in the
 * preview, and it saves to no choice whose options do not hold its own.
 */
export const ChoiceWithOptions: Story = {
  play: async ({ canvas }) => {
    await addField(canvas, "One choice");
    await userEvent.keyboard("Urgency");
    const card = within(canvas.getByRole("group", { name: "Urgency" }));
    await expect(card.getByRole("combobox", { name: "Type" })).toHaveDisplayValue("One choice");
    await userEvent.click(card.getByRole("button", { name: "Add option" }));
    await expect(card.getByRole("textbox", { name: "Option 1" })).toHaveFocus();
    await userEvent.keyboard("Today{Enter}This week");
    const chosen = preview(canvas).getByRole("combobox", { name: "Urgency (optional)" });
    await expect(within(chosen).getByRole("option", { name: "This week" })).toBeInTheDocument();
    await expect(card.getByRole("button", { name: "Remove option 1" })).toBeVisible();
    await expect(
      within(card.getByRole("combobox", { name: "Saves to" })).getAllByRole("option"),
    ).toHaveLength(1);
  },
};

const PARTY_PROCESS = "0190a000-0000-7000-8000-0000000000e1";
const many = { is_multi_value: true };

/**
 * Saves to offers what every process taking the form in can hold, of the field's type: an attribute
 * of one process's object alone is not offered, nor is a multi-value one.
 */
export const SavesTo: Story = {
  parameters: {
    queries: [
      ...formQueries(),
      [
        processList(purchasing().id).queryKey,
        page([
          processListItem(),
          processListItem({ id: PARTY_PROCESS, object_id: partyObject.id }),
        ]),
      ],
      [
        attributeList({ object_id: OBJECT_ID }).queryKey,
        page([attributeRow(1, "amount", "currency"), attributeRow(2, "tags", "text", {}, many)]),
      ],
      [
        attributeList({ object_id: partyObject.id }).queryKey,
        page([
          attributeRow(11, "amount", "currency", {}, { object_id: partyObject.id }),
          attributeRow(12, "tax_id", "text", {}, { object_id: partyObject.id }),
          attributeRow(13, "tags", "text", {}, { ...many, object_id: partyObject.id }),
        ]),
      ],
    ],
  },
  play: async ({ canvas }) => {
    await userEvent.click(fields(canvas).getByRole("button", { name: /Sentinel amount/ }));
    const amount = within(canvas.getByRole("group", { name: "Sentinel amount" }));
    await expect(amount.getByRole("combobox", { name: "Saves to" })).toHaveValue("amount");
    await addField(canvas, "Short answer");
    const added = within(canvas.getByRole("group", { name: "Unnamed field" }));
    await expect(
      within(added.getByRole("combobox", { name: "Saves to" }))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Only on this form"]);
  },
};

/** A Money field saving to a currency attribute takes that attribute's currency (review S4). */
export const MoneyTakesItsAttributesCurrency: Story = {
  parameters: {
    queries: [
      ...formQueries(),
      [
        attributeList({ object_id: OBJECT_ID }).queryKey,
        page([attributeRow(1, "grant", "currency", { currency: "EUR" })]),
      ],
    ],
  },
  play: async ({ canvas }) => {
    await addField(canvas, "Money");
    await userEvent.keyboard("Grant");
    const card = within(canvas.getByRole("group", { name: "Grant" }));
    await expect(card.getByRole("textbox", { name: "Currency" })).toHaveValue("USD");
    await userEvent.selectOptions(card.getByRole("combobox", { name: "Saves to" }), "grant");
    await expect(card.getByRole("textbox", { name: "Currency" })).toHaveValue("EUR");
  },
};

/** A record field saves to a record attribute, and the preview chooses from that attribute's object. */
export const RecordField: Story = {
  parameters: {
    queries: [
      ...formQueries(),
      [
        attributeList({ object_id: OBJECT_ID }).queryKey,
        page([attributeRow(1, "payee", "record_reference", { object_id: partyObject.id })]),
      ],
      choicesQuery(partyObject.id, [
        recordRow(1, { object_id: partyObject.id, title: "Sentinel Globex" }),
      ]),
    ],
  },
  play: async ({ canvas }) => {
    await addField(canvas, "Record");
    await userEvent.keyboard("Payee");
    const card = within(canvas.getByRole("group", { name: "Payee" }));
    await expect(card.getByRole("combobox", { name: "Type" })).toHaveDisplayValue("Record");
    await userEvent.selectOptions(card.getByRole("combobox", { name: "Saves to" }), "payee");
    await userEvent.click(preview(canvas).getByRole("combobox", { name: "Payee (optional)" }));
    const globex = await within(document.body).findByRole("option", { name: "Sentinel Globex" });
    await waitFor(() => expect(globex).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("listbox")).toBeNull());
  },
};

/** Alt with an arrow moves a field past the one beside it, in the stack and the preview alike. */
export const Reorder: Story = {
  play: async ({ canvas }) => {
    const amount = fields(canvas).getByRole("button", { name: /Sentinel amount/ });
    amount.focus();
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await waitFor(() =>
      expect(fields(canvas).getAllByRole("button")[0]).toHaveTextContent(/^Sentinel amount/),
    );
    await expect(fields(canvas).getAllByRole("button")[0]).toHaveFocus();
    const labels = preview(canvas)
      .getAllByRole("textbox")
      .map((input) => input.getAttribute("id"));
    await expect(labels[0]).toBe("preview-amount");
    await expect(save(canvas)).not.toHaveAttribute("aria-disabled", "true");
  },
};

/**
 * A 400 marks each field it names: a closed card says its problem, the first marked card opens
 * with its problem at its field, and Save waits for an edit.
 */
export const Problems: Story = {
  beforeEach: api(
    [
      [
        saving,
        () =>
          json(
            400,
            failure("invalid", "2 fields need changes.", {
              issues: [
                { path: ["schema", "fields", 0, "label"], message: "Sentinel enter a label." },
                { path: ["schema", "fields", 2, "options"], message: "Sentinel add an option." },
              ],
            }),
          ),
      ],
    ],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    await userEvent.click(save(canvas));
    const first = within(await canvas.findByRole("group", { name: "Sentinel why" }));
    await waitFor(() =>
      expect(first.getByRole("textbox", { name: "Label" })).toHaveAccessibleDescription(
        "Sentinel enter a label.",
      ),
    );
    await expect(first.getByRole("textbox", { name: "Label" })).toHaveFocus();
    await expect(
      fields(canvas).getByRole("button", { name: /Sentinel category/ }),
    ).toHaveTextContent("Sentinel add an option.");
    await expect(save(canvas)).toHaveAccessibleDescription("Fix the marked fields to publish.");
    await expect(canvas.queryByRole("alert")).toBeNull();
    // An edit lets Save send again; every mark stands until the next answer.
    await userEvent.keyboard("!");
    await expect(
      fields(canvas).getByRole("button", { name: /Sentinel category/ }),
    ).toHaveTextContent("Sentinel add an option.");
    await expect(save(canvas)).not.toHaveAttribute("aria-disabled", "true");
  },
};

/** What a 400 names at no card is said as one alert, however many it names (IN-5). */
export const FieldlessProblemsAreOneAlert: Story = {
  beforeEach: api(
    [
      [
        saving,
        () =>
          json(
            400,
            failure("invalid", "2 fields need changes.", {
              issues: [
                { path: ["schema"], message: "Sentinel the form is too long." },
                { path: ["base_version_id"], message: "Sentinel the version moved." },
              ],
            }),
          ),
      ],
    ],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    await userEvent.click(save(canvas));
    await expect(await canvas.findByText("Sentinel the form is too long.")).toBeVisible();
    const alerts = canvas.getAllByRole("alert");
    await expect(alerts).toHaveLength(1);
    await expect(alerts[0]).toHaveTextContent("Sentinel the form is too long.");
    await expect(alerts[0]).toHaveTextContent("Sentinel the version moved.");
  },
};

/**
 * Another version was saved first: the save sends the version the draft was edited from, and the
 * refusal ends in the process editor's notice, focus on Keep my changes, which bases the draft on it.
 */
export const FormChanged: Story = {
  parameters: { queries: formQueries({ versions: [v1] }) },
  beforeEach: api(
    [
      [
        saving,
        (_request, body) => {
          sent = body;
          return json(
            422,
            failure("refused", "Sentinel version 2 was saved.", {
              refusal: { code: "form-changed", message: "Sentinel version 2 was saved." },
            }),
          );
        },
      ],
      [/GET .*\/forms\/[^/]+\/versions/, () => json(200, page([v1, v2]))],
      [/GET .*\/forms\?/, () => json(200, page([formRow()]))],
    ],
    { draft: changed, base: v1.id },
  ),
  play: async ({ canvas }) => {
    await userEvent.click(save(canvas, 2));
    await expect(
      await canvas.findByText("Your changes are based on version 1; version 2 is now current."),
    ).toBeVisible();
    await expect(
      canvas.getByText("Keep my changes publishes your draft over version 2."),
    ).toBeVisible();
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Keep my changes" })).toHaveFocus(),
    );
    await expect(sent?.base_version_id).toBe(v1.id);
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(canvas.getByRole("link", { name: "See version 2" })).toHaveAttribute(
      "href",
      "/projects/purchasing/forms/purchase-request/versions/2",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Keep my changes" }));
    await waitFor(() => expect(save(canvas)).not.toHaveAttribute("aria-disabled", "true"));
    await expect(canvas.queryByText(/is now current/)).toBeNull();
    await expect(
      canvas.getByRole("heading", { name: "Sentinel purchase form", level: 1 }),
    ).toHaveFocus();
  },
};

/** How many saves a story sent. */
let saves = 0;

/**
 * Saving: the button says so, pressing it again sends nothing more, and Discard cannot be pressed;
 * new fields are named from their labels (quality web-14, D-22).
 */
export const Saving: Story = {
  beforeEach: api(
    [
      [
        saving,
        (_request, body) => {
          sent = body;
          saves++;
          return never();
        },
      ],
    ],
    {
      draft: {
        ...purchaseForm,
        fields: [...purchaseForm.fields, { slug: "new_1", label: "Cost centre", type: "text" }],
      },
    },
  ),
  play: async ({ canvas }) => {
    saves = 0;
    await userEvent.click(save(canvas));
    const sending = canvas.getByRole("button", { name: "Sending" });
    await expect(sending).toHaveAttribute("aria-busy", "true");
    await userEvent.click(sending);
    await settled();
    await expect(saves).toBe(1);
    await expect(canvas.getByRole("button", { name: "Discard changes" })).toBeDisabled();
    await waitFor(() => expect(sent).toBeDefined());
    const schema = sent?.schema as FormSchema | undefined;
    await expect(schema?.fields.map((f) => f.slug)).toEqual([
      "reason",
      "amount",
      "category",
      "cost_centre",
    ]);
  },
};

/** Offline, Save is disabled and says why; the draft stays. */
export const Offline: Story = {
  beforeEach: () => {
    api([], { draft: changed })();
    return offline();
  },
  play: async ({ canvas }) => {
    await expect(save(canvas)).toHaveAttribute("aria-disabled", "true");
    await expect(save(canvas)).toHaveAccessibleDescription(
      "You are offline. Publishing needs a connection.",
    );
    await expect(fields(canvas).getByRole("button", { name: /Sentinel why/ })).toBeVisible();
  },
};

const renamed = "Sentinel reason renamed to Sentinel why.";
/** A route's answer that hands what was sent to `keep` first. */
const kept =
  (keep: (body: Record<string, unknown>) => unknown, answer: () => Response | Promise<Response>) =>
  (_request: Request, body: Record<string, unknown>) => {
    keep(body);
    return answer();
  };
/** What the last check of the form was sent. */
let formChecked: Record<string, unknown> | undefined;

/**
 * A changed draft says in the rail what publishing changes, as the server words it against the
 * version it was edited from (AU-10), and asks why, which Publish sends (AU-13).
 */
export const WhatChangesAndWhy: Story = {
  beforeEach: api(
    [
      [saving, kept((body) => (sent = body), never)],
      [
        new RegExp(`POST /api/v1/forms/${FORM_ID}/check$`),
        kept(
          (body) => (formChecked = body),
          () => json(200, { changes: [renamed] }),
        ),
      ],
    ],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    const changes = within(await canvas.findByRole("region", { name: "What changes" }));
    await expect(changes.getByRole("listitem")).toHaveTextContent(renamed);
    await expect(formChecked?.base_version_id).toBe(v2.id);
    await userEvent.type(
      canvas.getByRole("textbox", { name: "Why this version (optional)" }),
      "Sentinel clearer label.",
    );
    await userEvent.click(save(canvas));
    await waitFor(() => expect(sent?.reason).toBe("Sentinel clearer label."));
  },
};

/** A reader who may not save the form's versions is told so, with the way back. */
export const NotPermitted: Story = {
  parameters: { queries: formQueries({ reader: session() }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("You cannot publish a version of this form")).toBeVisible();
    await expect(
      canvas.getByRole("link", { name: "Back to Sentinel purchase form" }),
    ).toHaveAttribute("href", "/projects/purchasing/forms/purchase-request");
  },
};

/** On a phone a long name wraps in the way back, which stays on the screen. */
export const NotPermittedLongName: Story = {
  globals: { viewport: { value: "phone" } },
  parameters: {
    queries: formQueries({
      reader: session(),
      name: "Sentinel purchase request form for the regional offices and their equipment suppliers",
    }),
  },
  play: async ({ canvas }) => {
    const back = canvas.getByRole("link", { name: /^Back to Sentinel purchase request form/ });
    const { left, right, height } = back.getBoundingClientRect();
    await expect(left).toBeGreaterThanOrEqual(0);
    await expect(right).toBeLessThanOrEqual(390);
    await expect(height).toBeGreaterThanOrEqual(44);
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

/** In a card, any option is removable, Move up keeps focus, and Remove sends it to the next card. */
export const CardActions: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(fields(canvas).getByRole("button", { name: /Sentinel category/ }));
    const open = within(canvas.getByRole("group", { name: "Sentinel category" }));
    await userEvent.click(open.getByRole("button", { name: "Remove option 1" }));
    await expect(open.getByRole("textbox", { name: "Option 1" })).toHaveFocus();
    await userEvent.click(canvas.getByRole("button", { name: "Move up" }));
    await expect(canvas.getByRole("button", { name: "Move up" })).toHaveFocus();
    await expect(fields(canvas).getAllByRole("listitem")[1]).toContainElement(
      open.getByRole("textbox", { name: "Label" }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    await expect(fields(canvas).getByRole("button", { name: /Sentinel amount/ })).toHaveFocus();
  },
};

/** Discard changes from the palette opens the confirmation with focus in it. */
export const DiscardFromThePalette: Story = {
  beforeEach: api([], { draft: changed }),
  decorators: [inPalette],
  play: async ({ userEvent }) => {
    await openPalette(userEvent);
    await userEvent.click(await screen.findByRole("option", { name: "Discard changes" }));
    // Asked in a dialog over the editor, Cancel focused.
    const dialog = await screen.findByRole("alertdialog", { name: "Discard changes?" });
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus(),
    );
  },
};

/** A field of each kind from the palette, focus on its label as Add field's menu leaves it (N5). */
export const AddFromThePalette: Story = {
  decorators: [inPalette],
  play: async ({ canvas, userEvent }) => {
    // As the editor opens, focus on its name.
    canvas.getByRole("heading", { level: 1 }).focus();
    await openPalette(userEvent);
    await userEvent.keyboard("Add money field");
    await screen.findByRole("option", { name: /^Add money field/ });
    await userEvent.keyboard("{Enter}");
    const card = within(await canvas.findByRole("group", { name: "Unnamed field" }));
    await waitFor(() => expect(card.getByRole("textbox", { name: "Label" })).toHaveFocus());
    await expect(card.getByRole("combobox", { name: "Type" })).toHaveDisplayValue("Money");
  },
};
