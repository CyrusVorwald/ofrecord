import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import type { StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import {
  editorApi as api,
  editorMeta,
  purchaseDefinition,
  sentinelOutcomes,
  sentinelSentences,
  unfolded,
} from "@/testing/stories";

/** The purchase request with its budget review applying from an amount of 25,000. */
const applying = (appliesWhen: Requirement["appliesWhen"]): ProcessDefinition => ({
  ...purchaseDefinition,
  requirements: purchaseDefinition.requirements.map((r) =>
    r.id === "budget" ? { ...r, appliesWhen } : r,
  ),
});
const fromAmount = applying({ all: [{ attribute: "amount", is: [{ op: ">=", value: 25000 }] }] });

/** What the latest check sent as the budget review's applicability. */
let sent: unknown;
const recording = (draft: ProcessDefinition, findings: object[] = []) =>
  api(
    [
      [
        /POST .*\/process-check$/,
        (_request, body) => {
          const definition = body.definition as ProcessDefinition;
          sent = definition.requirements.find((r) => r.id === "budget")?.appliesWhen;
          return json(200, {
            findings,
            blocking: false,
            sentences: sentinelSentences(definition),
            outcomes: sentinelOutcomes(definition),
            changes: [],
            change_parts: [],
            checks_unavailable: null,
            starts_with: null,
            role_holders: {},
          });
        },
      ],
    ],
    { draft },
  );

const meta = { title: "Process/Applicability", ...editorMeta(recording(fromAmount)) };
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens the budget review's card, read by its sentence, or by its name while a 400 stands. */
const openBudget = async (canvas: ReturnType<typeof within>) => {
  // Its summary is the check's sentence, or the problem the check found in it.
  const opener = { name: /^Sentinel budget review/ };
  const group = { name: "Sentinel budget review" };
  // A problem the draft's check finds at once opens its card (owner, 24 October), so it may be open.
  await waitFor(() =>
    expect(
      canvas.queryByRole("group", group) ?? canvas.queryByRole("button", opener),
    ).not.toBeNull(),
  );
  if (!canvas.queryByRole("group", group))
    await userEvent.click(canvas.getByRole("button", opener));
  return unfolded(canvas, "Sentinel budget review");
};
const test = (card: ReturnType<typeof within>, n: number) =>
  within(card.getByRole("group", { name: `Condition ${n}` }));

/**
 * A test is an attribute, a comparison, and a value; a number compares by more or less, and what is
 * typed is sent as a number.
 */
export const Compares: Story = {
  play: async ({ canvas }) => {
    const first = test(await openBudget(canvas), 1);
    await expect(first.getByRole("combobox", { name: "Attribute" })).toHaveValue("amount");
    const comparison = first.getByRole("combobox", { name: "Comparison" });
    await expect(comparison).toHaveValue(">=");
    await expect(within(comparison).getAllByRole("option")).toHaveLength(5);
    const value = first.getByRole("spinbutton", { name: "Value" });
    await expect(value).toHaveValue(25000);
    await userEvent.selectOptions(comparison, ">");
    await userEvent.clear(value);
    await userEvent.type(value, "30000");
    await waitFor(() =>
      expect(sent).toEqual({ all: [{ attribute: "amount", is: [{ op: ">", value: 30000 }] }] }),
    );
  },
};

/**
 * Add condition adds one after an "and", focused on its attribute to choose, its labels for a screen
 * reader alone; a yes or no attribute is only "is", its value Yes or No, and a choice starts at its
 * first option, chosen by its label and sent by its id.
 */
export const AddTest: Story = {
  play: async ({ canvas }) => {
    const card = await openBudget(canvas);
    await userEvent.click(card.getByRole("button", { name: "Add condition" }));
    const second = test(card, 2);
    const attribute = second.getByRole("combobox", { name: "Attribute" });
    await waitFor(() => expect(attribute).toHaveFocus());
    await expect(attribute).toHaveValue("");
    await expect(card.getByText("and")).toBeVisible();
    // Labelled on the first row alone: the second's names its control for screen readers only.
    await expect(getComputedStyle(second.getByText("Attribute")).clipPath).toBe("inset(50%)");
    await userEvent.selectOptions(attribute, "urgent");
    await expect(
      within(second.getByRole("combobox", { name: "Comparison" })).getAllByRole("option"),
    ).toHaveLength(1);
    await expect(second.getByRole("combobox", { name: "Value" })).toHaveValue("true");
    await waitFor(() =>
      expect(sent).toEqual({
        all: [
          { attribute: "amount", is: [{ op: ">=", value: 25000 }] },
          { attribute: "urgent", is: [true] },
        ],
      }),
    );
    await userEvent.selectOptions(attribute, "category");
    const choice = test(card, 2).getByRole("combobox", { name: "Value" });
    await expect(choice).toHaveValue("equipment");
    await userEvent.selectOptions(choice, "Sentinel services");
    await waitFor(() =>
      expect((sent as { all: unknown[] }).all[1]).toEqual({
        attribute: "category",
        is: ["services"],
      }),
    );
  },
};

/** Removing the last test leaves the requirement applying to every case, with focus on Add condition. */
export const RemoveLast: Story = {
  play: async ({ canvas }) => {
    const card = await openBudget(canvas);
    await userEvent.click(card.getByRole("button", { name: "Remove condition 1" }));
    await expect(card.queryByRole("group", { name: "Condition 1" })).toBeNull();
    await waitFor(() => expect(sent).toBeUndefined());
    await expect(card.getByRole("button", { name: "Add condition" })).toHaveFocus();
  },
};

/** A test still to choose its attribute, sent, comes back as a 400 that marks the attribute. */
export const AttributeToChoose: Story = {
  beforeEach: api(
    [
      [
        /POST .*\/process-check$/,
        () =>
          json(
            400,
            failure("invalid", "Check the fields marked.", {
              issues: [
                {
                  path: ["definition", "requirements", 1, "appliesWhen", "all", 1, "attribute"],
                  message: "Choose an attribute.",
                },
              ],
            }),
          ),
      ],
    ],
    {
      draft: applying({
        all: [
          { attribute: "amount", is: [{ op: ">=", value: 25000 }] },
          { attribute: "", is: [""] },
        ],
      }),
    },
  ),
  play: async ({ canvas }) => {
    const card = await openBudget(canvas);
    const attribute = test(card, 2).getByRole("combobox", { name: "Attribute" });
    await waitFor(() => expect(attribute).toHaveAttribute("aria-invalid", "true"));
    await expect(attribute).toHaveAccessibleDescription("Choose an attribute.");
    await expect(test(card, 1).getByRole("combobox", { name: "Attribute" })).not.toHaveAttribute(
      "aria-invalid",
    );
  },
};

const explained = {
  code: "applicability-explained",
  level: "ok",
  message: "Sentinel budget review applies when the category is services or software.",
  requirementIds: ["budget"],
};

/** A test the fields cannot hold is shown as the report explains it, and kept as it is. */
export const EditedThroughTheApi: Story = {
  beforeEach: recording(
    applying({ all: [{ attribute: "category", is: ["services", "software"] }] }),
    [explained],
  ),
  play: async ({ canvas }) => {
    const card = await openBudget(canvas);
    await expect(await card.findByText(explained.message)).toBeVisible();
    await expect(card.getByText("When it applies is edited through the API.")).toBeVisible();
    await expect(card.queryByRole("button", { name: "Add condition" })).toBeNull();
  },
};
