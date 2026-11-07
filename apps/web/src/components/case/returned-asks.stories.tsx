import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor } from "storybook/test";
import { keys } from "@/lib/keys";
import { commandResult, failure, json } from "@/testing/fixtures";
import { layerShown } from "@/testing/stability";
import {
  attributeRow,
  caseQueries,
  categoryRefused,
  commenter,
  factFieldQueries,
  mockApi,
  phone,
  preview,
  recordRow,
  refusedCategoryClears,
  returnedAsks,
  settled,
  storyCase,
} from "@/testing/stories";
import { ReturnedAsks } from "./returned-asks";

const withAsks = (asked: ReturnType<typeof returnedAsks>) =>
  storyCase({ returned_asks: { documents: asked } });

const meta = {
  title: "Case/Returned asks",
  component: ReturnedAsks,
  args: { detail: withAsks(returnedAsks(["to_do", "to_do"])), requirementId: "documents" },
  decorators: [
    (Story) => (
      <div className="max-w-md p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ReturnedAsks>;
export default meta;
type Story = StoryObj<typeof meta>;

/** On the requirement it reopened, a message: who sent it back, the reason, and each ask still to do. */
export const AllStillToDo: Story = {
  name: "All still to do",
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Sentinel Ada Approver sent this back and asked for 2 things."),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel the quote is not signed.")).toBeVisible();
    await expect(canvas.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Sentinel to_do ask 1.",
      "Sentinel to_do ask 2.",
    ]);
  },
};

/** Done, the doubt with the reason given past it, and the reviewer's to judge, as the read words them. */
export const Mixed: Story = {
  args: { detail: withAsks(returnedAsks(["done", "doubt", "judge"])) },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Sentinel done ask 1.",
      "Sentinel doubt ask 2.Sentinel Riley Requester submitted anyway.",
      "Sentinel judge ask 3.",
    ]);
  },
};

/** On the requirement that returned it, once submitted again: the tally, and nothing left to do. */
export const TallyAll: Story = {
  name: "Tally, all done",
  args: {
    detail: withAsks(returnedAsks(["done", "done"], "Sentinel all 2 things were done.")),
    requirementId: "budget",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel all 2 things were done.")).toBeVisible();
    await expect(canvas.queryByRole("listitem")).toBeNull();
    await expect(canvas.queryByText(/sent this back/)).toBeNull();
  },
};

/** The tally of some, then the asks not done. */
export const TallySome: Story = {
  name: "Tally, some done",
  args: {
    detail: withAsks(returnedAsks(["done", "to_do", "doubt"], "Sentinel 1 of 3 were done.")),
    requirementId: "budget",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel 1 of 3 were done.")).toBeVisible();
    await expect(canvas.getByText("Quote")).toBeVisible();
    await expect(canvas.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Sentinel to_do ask 2.",
      "Sentinel doubt ask 3.Sentinel Riley Requester submitted anyway.",
    ]);
  },
};

/** Read by anyone but the reviewer who returned it: the tally names the reviewer, as the read words it. */
export const TallyToAnother: Story = {
  name: "Tally, read by another",
  args: {
    detail: withAsks(
      returnedAsks(["done", "to_do"], "Sentinel 1 of 2 things Ada Approver asked for were done."),
    ),
    requirementId: "budget",
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Sentinel 1 of 2 things Ada Approver asked for were done."),
    ).toBeVisible();
    await expect(canvas.queryByText(/you asked for/)).toBeNull();
  },
};

/** One return that reopened two requirements: a tally for each, named. */
export const TwoReopened: Story = {
  name: "Two requirements reopened",
  args: {
    detail: storyCase({
      returned_asks: {
        documents: returnedAsks(["done"], "Sentinel the quote was done."),
        legal: returnedAsks(["to_do"], "Sentinel the legal ask was not done."),
      },
    }),
    requirementId: "budget",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Quote")).toBeVisible();
    await expect(canvas.getByText("Legal review")).toBeVisible();
    await expect(canvas.getByText("Sentinel the legal ask was not done.")).toBeVisible();
  },
};

/** Before it was submitted again, the requirement that returned it shows nothing. */
export const NotYetResubmitted: Story = {
  name: "Not yet resubmitted",
  args: { requirementId: "budget" },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.textContent).toBe("");
  },
};

/** A case whose Return asked about `slug`, its value `value`, the reader one who may change it. */
const askedAbout = (slug: string, label: string, value: unknown) => {
  const asked = returnedAsks(["to_do"]);
  const base = storyCase();
  return {
    ...storyCase({
      returned_asks: {
        documents: {
          ...asked,
          asks: asked.asks.map((a) => ({
            ...a,
            about: { field: slug },
            attribute: slug,
            sentence: `Sentinel still to do: change ${label}.`,
          })),
        },
      },
    }),
    values: value === undefined ? {} : { [slug]: value },
    evaluation: base.evaluation,
  };
};

const recordQueries = [
  ...caseQueries(),
  [keys.session(), commenter()],
  ...factFieldQueries([
    attributeRow(1, "item", "text", {}, { name: "Item" }),
    attributeRow(2, "vendor", "text", {}, { name: "Vendor" }),
    attributeRow(3, "reference", "text", {}, { name: "Reference" }),
  ]),
];

let sent: Record<string, unknown>[] = [];
const recordWrites = () => {
  sent = [];
  return mockApi([
    [
      /PATCH \/api\/v1\/records\/[^/]+$/,
      (_request, body) => {
        sent.push(body);
        return json(200, { ...recordRow(1), values: body.values as Record<string, unknown> });
      },
    ],
  ]);
};

/** Opens the ask's Change and answers its popover's field, once settled. */
async function opened(label: string) {
  const change = await screen.findByRole("button", { name: `Change ${label}` });
  await userEvent.click(change);
  const layer = await layerShown("dialog");
  return { change, layer, field: layer.getByRole("textbox", { name: new RegExp(`^${label}`) }) };
}

/**
 * Change and the field's name opens that one field in a popover on the button, with its own Save
 * and Cancel (final review B1): the ask stays where it is above it, Save sends that value alone with
 * what it opened with as `expected`, never the page's Save bar, and focus returns to the button.
 */
export const ChangeTheField: Story = {
  name: "Change the field",
  args: { detail: askedAbout("vendor", "Vendor", "Northwind") },
  parameters: { queries: recordQueries },
  beforeEach: recordWrites,
  play: async ({ canvas }) => {
    const ask = canvas.getAllByRole("listitem")[0] as HTMLElement;
    const was = ask.getBoundingClientRect();
    const { change, layer, field } = await opened("Vendor");
    await expect(field).toHaveValue("Northwind");
    await expect(
      layer.getByText("Saving re-checks the open cases that use this record."),
    ).toBeVisible();
    await expect(ask.getBoundingClientRect()).toEqual(was);
    await expect(screen.queryByRole("region", { name: "Changes to save" })).toBeNull();
    await userEvent.clear(field);
    await userEvent.type(field, "Contoso");
    await userEvent.click(layer.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(sent).toEqual([
        expect.objectContaining({
          values: { vendor: "Contoso" },
          expected: { vendor: "Northwind" },
        }),
      ]),
    );
    await waitFor(() => expect(change).toHaveFocus());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
};

/** An empty value is changed the same way: no value drawn anywhere is needed (B1). */
export const EmptyField: Story = {
  name: "Empty field",
  args: { detail: askedAbout("reference", "Reference", undefined) },
  parameters: { queries: recordQueries },
  beforeEach: recordWrites,
  play: async () => {
    const { layer, field } = await opened("Reference");
    await expect(field).toHaveValue("");
    await userEvent.type(field, "PO-17");
    await userEvent.click(layer.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(sent).toEqual([
        expect.objectContaining({ values: { reference: "PO-17" }, expected: { reference: null } }),
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
};

/** The value that names the case, never drawn among its facts, is changed the same way (B1). */
export const NamingField: Story = {
  name: "Naming field",
  args: { detail: askedAbout("item", "Item", "Desks") },
  parameters: { queries: recordQueries },
  beforeEach: recordWrites,
  play: async () => {
    const { layer, field, change } = await opened("Item");
    await expect(field).toHaveValue("Desks");
    await userEvent.click(layer.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(change).toHaveFocus());
    await expect(sent).toEqual([]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
};

/** On a phone the field is a sheet titled by the ask, its sentence the sheet's heading (B1). */
export const OnAPhone: Story = {
  name: "On a phone",
  globals: phone,
  args: { detail: askedAbout("vendor", "Vendor", "Northwind") },
  parameters: { queries: recordQueries },
  beforeEach: recordWrites,
  play: async () => {
    const { layer } = await opened("Vendor");
    await expect(
      layer.getByRole("heading", { name: "Sentinel still to do: change Vendor." }),
    ).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
};

/** A case whose Return asked about its own Category, a `set-fact`, the reader offered it. */
const ownAsked = () => {
  const asked = askedAbout("category", "Category", "Equipment");
  return {
    ...asked,
    evaluation: {
      ...asked.evaluation,
      actions: [...asked.evaluation.actions, { command: "set-fact" as const }],
    },
  };
};
const ownQueries = [
  ...caseQueries(),
  [keys.session(), commenter()],
  ...factFieldQueries([], [attributeRow(3, "category", "text", {}, { name: "Category" })]),
];
let commands: Record<string, unknown>[] = [];
let answerPreview: () => void = () => {};
/** The dry run answers only when `answerPreview` is called, so a story holds Checking… open. */
const ownWrites = () => {
  commands = [];
  const held = new Promise<void>((resolve) => {
    answerPreview = resolve;
  });
  return mockApi([
    [
      /POST .*\/set-fact\?dry_run=true$/,
      async () => {
        await held;
        return json(200, preview("Sentinel changing Category reopens nothing."));
      },
    ],
    [
      /POST .*\/set-fact$/,
      (_request, body) => {
        commands.push(body);
        return json(200, commandResult(ownAsked()));
      },
    ],
  ]);
};

/**
 * The case's own value changes by `set-fact`, a command: Cmd or Ctrl with Enter while its line is
 * still Checking… sends nothing (review B1, EF-1); once the dry run's line shows, it sends.
 */
export const CaseValueWaitsForItsLine: Story = {
  name: "Case value waits for its line",
  args: { detail: ownAsked() },
  parameters: { queries: ownQueries },
  beforeEach: ownWrites,
  play: async () => {
    const { layer, field } = await opened("Category");
    await userEvent.clear(field);
    await userEvent.type(field, "Furniture");
    await expect(await layer.findByRole("button", { name: "Checking…" })).toBeVisible();
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await settled();
    await expect(commands).toEqual([]);
    answerPreview();
    await expect(
      await layer.findByText("Sentinel changing Category reopens nothing."),
    ).toBeVisible();
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() =>
      expect(commands).toEqual([
        expect.objectContaining({ attribute: "category", value: "Furniture" }),
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
};

/** A record's value the server refuses: its problem at the field, cleared as the value changes (D-7). */
export const RecordValueRefusedClearsAsChanged: Story = {
  name: "Record value refused clears as changed",
  args: { detail: askedAbout("vendor", "Vendor", "Northwind") },
  parameters: { queries: recordQueries },
  beforeEach: () =>
    mockApi([
      [
        /PATCH \/api\/v1\/records\/[^/]+$/,
        () =>
          json(
            400,
            failure("invalid", "The request is not valid.", {
              issues: [{ path: ["values", "vendor"], message: "Sentinel name a vendor we use." }],
            }),
          ),
      ],
    ]),
  play: async () => {
    const { layer, field } = await opened("Vendor");
    await userEvent.clear(field);
    await userEvent.type(field, "Contoso");
    await userEvent.click(layer.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(field).toHaveAccessibleDescription(/Sentinel name a vendor we use\./),
    );
    await expect(layer.queryByText("The request is not valid.")).toBeNull();
    await userEvent.type(field, "s");
    await waitFor(() => expect(field).not.toHaveAttribute("aria-invalid"));
  },
};

/** The case's own value the command refuses: its problem at the field, cleared as it changes (D-7). */
export const CaseValueRefusedClearsAsChanged: Story = {
  name: "Case value refused clears as changed",
  args: { detail: ownAsked() },
  parameters: { queries: ownQueries },
  beforeEach: categoryRefused,
  play: async () => {
    const { layer, field } = await opened("Category");
    await refusedCategoryClears(layer, field, () =>
      userEvent.click(layer.getByRole("button", { name: "Save" })),
    );
  },
};
