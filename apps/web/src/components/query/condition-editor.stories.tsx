import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { ListField } from "@/lib/query-fields";
import { QueryWhenContext } from "@/lib/query-when";
import type { RecordRow } from "@/lib/tables";
import {
  attributeRow,
  caseQueries,
  manyParties,
  mockApi,
  pagedRecords,
  partyObject,
  refused,
  untilAnswered,
} from "@/testing/stories";
import { ConditionEditor } from "./condition-editor";

const meta = {
  title: "Filters/Condition editor",
  component: ConditionEditor,
  parameters: { queries: caseQueries() },
  args: {
    field: { key: "attribute:amount", name: "Sentinel amount", kind: "number", many: false },
    onApply: fn(),
    onCancel: fn(),
    // No popover places focus in a story, so the editor does (review N1).
    autoFocus: true,
  },
} satisfies Meta<typeof ConditionEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

type Play = Parameters<NonNullable<Story["play"]>>[0];

/** A span between two relative days, as Between and Relative choose it: its How many field. */
async function relativeSpan({ canvas, userEvent }: Pick<Play, "canvas" | "userEvent">) {
  await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Operator" }), "between");
  await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Date" }), "relative");
  return canvas.getByRole("spinbutton", { name: "How many" });
}

/** A number's operators, closed by its kind; between asks for two values. */
export const ANumber: Story = {
  name: "A number",
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Operator" }), "between");
    await userEvent.type(canvas.getByRole("spinbutton", { name: "From" }), "5");
    await userEvent.type(canvas.getByRole("spinbutton", { name: "To" }), "50");
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenCalledWith({
      field: "attribute:amount",
      op: "between",
      value: [5, 50],
    });
  },
};

/** A value of the wrong shape is refused in the server's own sentence, before anything is sent. */
export const Refused: Story = {
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Operator" }), "less than");
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Sentinel amount less than needs a value.",
    );
    await expect(args.onApply).not.toHaveBeenCalled();
  },
};

/** A choice's values ticked by label; an empty one takes no value. */
export const AChoice: Story = {
  name: "A choice",
  args: {
    field: {
      key: "attribute:category",
      name: "Sentinel category",
      kind: "choice",
      many: true,
      options: [
        { id: "a", label: "Sentinel equipment" },
        { id: "b", label: "Sentinel services" },
      ],
    },
  },
  play: async ({ canvas, args, userEvent }) => {
    const operators = canvas.getByRole("combobox", { name: "Operator" });
    await expect([...operators.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "is any of",
      "is none of",
      "includes all of",
      "is empty",
      "is not empty",
    ]);
    const values = within(canvas.getByRole("group", { name: "Values" }));
    await userEvent.click(values.getByRole("checkbox", { name: "Sentinel services" }));
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenLastCalledWith({
      field: "attribute:category",
      op: "any_of",
      value: ["b"],
    });
    await userEvent.selectOptions(operators, "is empty");
    await expect(canvas.queryByRole("group", { name: "Values" })).toBeNull();
  },
};

/** Yes or no, and a date, each with its own control. */
export const YesNoAndDate: Story = {
  name: "Yes or no, and a date",
  args: {
    field: { key: "attribute:urgent", name: "Sentinel urgent", kind: "yes_no", many: false },
  },
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Value" }), "No");
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenLastCalledWith({
      field: "attribute:urgent",
      op: "is",
      value: false,
    });
  },
};

/** A text's operators, editing a condition already set. */
export const EditingText: Story = {
  name: "Editing a text condition",
  args: {
    field: { key: "attribute:vendor", name: "Sentinel vendor", kind: "text", many: false },
    initial: { field: "attribute:vendor", op: "contains", value: "Acme" },
  },
  play: async ({ canvas, args, userEvent }) => {
    const value = canvas.getByRole("textbox", { name: "Value" });
    await expect(value).toHaveValue("Acme");
    await userEvent.clear(value);
    await userEvent.type(value, "Bolt");
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenLastCalledWith({
      field: "attribute:vendor",
      op: "contains",
      value: "Bolt",
    });
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(args.onCancel).toHaveBeenCalled();
  },
};

/**
 * A time relative to today: "the last 4 weeks", with the days it names in the Organization's
 * zone said under it, as of the list's instant.
 */
export const RelativeDates: Story = {
  name: "Relative dates",
  args: {
    field: { key: "started", name: "Started", kind: "instant", many: false },
  },
  decorators: [
    (Story) => (
      <QueryWhenContext
        value={{ at: new Date("2026-10-15T12:00:00Z"), timeZone: "America/New_York" }}
      >
        <Story />
      </QueryWhenContext>
    ),
  ],
  play: async ({ canvas, args, userEvent }) => {
    const many = await relativeSpan({ canvas, userEvent });
    await userEvent.clear(many);
    await userEvent.type(many, "4");
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Unit" }), "W");
    await expect(canvas.getByText("last 4 weeks · 17 Sept to 15 Oct")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenLastCalledWith({
      field: "started",
      op: "between",
      value: ["-P4W", "P0D"],
    });
  },
};

/** One time relative to today, either way: "30 days ago", with the day it names. */
export const RelativeOneDay: Story = {
  name: "Relative, one day",
  args: {
    field: { key: "started", name: "Started", kind: "instant", many: false },
    initial: { field: "started", op: "after", value: "-P30D" },
  },
  decorators: [
    (Story) => (
      <QueryWhenContext value={{ at: new Date("2026-10-15T12:00:00Z"), timeZone: "UTC" }}>
        <Story />
      </QueryWhenContext>
    ),
  ],
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByRole("combobox", { name: "Date" })).toHaveValue("relative");
    await expect(canvas.getByText("30 days ago · 15 Sept")).toBeVisible();
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Which way" }), "ahead");
    await expect(canvas.getByText("in 30 days · 14 Nov")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenLastCalledWith({
      field: "started",
      op: "after",
      value: "P30D",
    });
  },
};

/** When a case started, the date the relative stories edit. */
const started: ListField = { key: "started", name: "Started", kind: "instant", many: false };

/** Apply on a span with no count: the editor's own refusal, and nothing applied. */
async function refusedForNoCount({
  canvas,
  args,
  userEvent,
}: Pick<Play, "canvas" | "args" | "userEvent">) {
  await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
  await expect(canvas.getByRole("alert")).toHaveTextContent("Started between needs a value.");
  await expect(args.onApply).not.toHaveBeenCalled();
}

/**
 * How many emptied is no count, not 0: the field stays empty, and Apply says the editor's own
 * refusal, as every other empty value does (quality web-10).
 */
export const RelativeHowManyEmptied: Story = {
  name: "Relative, How many emptied",
  args: { field: started },
  play: async ({ canvas, args, userEvent }) => {
    const many = await relativeSpan({ canvas, userEvent });
    await expect(many).toHaveValue(null);
    await userEvent.type(many, "4");
    await userEvent.clear(many);
    await expect(many).toHaveValue(null);
    await refusedForNoCount({ canvas, args, userEvent });
  },
};

/**
 * A How many that is not a whole count in range is no count: Apply says the editor's own refusal,
 * as an emptied field does, on every browser, and the field keeps what was typed (quality web-16).
 */
export const RelativeHowManyNotWhole: Story = {
  name: "Relative, How many not a whole count",
  args: { field: started },
  play: async ({ canvas, args, userEvent }) => {
    const many = await relativeSpan({ canvas, userEvent });
    for (const typed of ["-3", "1.5", "0"]) {
      await userEvent.clear(many);
      await userEvent.type(many, typed);
      await refusedForNoCount({ canvas, args, userEvent });
      // What was typed stays in the field.
      await expect(many).toHaveValue(Number(typed));
    }
  },
};

/**
 * A span with one end relative reaches the relative editor; an end outside the relative grammar
 * (more than four digits) is read as no count, as the server reads it (quality web-10, f-30).
 */
export const RelativeSpanOutOfGrammar: Story = {
  name: "Relative, a span outside the grammar",
  args: {
    field: { key: "started", name: "Started", kind: "instant", many: false },
    initial: { field: "started", op: "between", value: ["-P99999D", "P0D"] },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("combobox", { name: "Date" })).toHaveValue("relative");
    await expect(canvas.getByRole("spinbutton", { name: "How many" })).toHaveValue(null);
  },
};

/** Each value with how many cases hold it, where the list counted them. */
export const Counted: Story = {
  args: {
    field: {
      key: "attribute:category",
      name: "Sentinel category",
      kind: "choice",
      many: false,
      options: [
        { id: "a", label: "Sentinel equipment" },
        { id: "b", label: "Sentinel services" },
      ],
    },
    counts: (value: string) => ({ a: 3, b: 1 })[value],
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("checkbox", { name: "Sentinel equipment" }),
    ).toHaveAccessibleDescription("3 cases");
    await expect(
      canvas.getByRole("checkbox", { name: "Sentinel services" }),
    ).toHaveAccessibleDescription("1 case");
    await expect(canvas.getByText("3 cases")).toBeVisible();
  },
};

/** A text condition opens on its value, its operator set to contains: typing and Enter apply it (RL-9). */
export const AText: Story = {
  name: "A text value takes the typing",
  args: { field: { key: "attribute:vendor", name: "Sentinel vendor", kind: "text", many: false } },
  play: async ({ canvas, args, userEvent }) => {
    const value = canvas.getByRole("textbox", { name: "Value" });
    await expect(value).toHaveFocus();
    await expect(canvas.getByRole("combobox", { name: "Operator" })).toHaveValue("contains");
    await userEvent.keyboard("north{Enter}");
    await expect(args.onApply).toHaveBeenCalledWith({
      field: "attribute:vendor",
      op: "contains",
      value: "north",
    });
  },
};

/** A choice opens on its first value, so Space ticks it (RL-9). */
export const AChoiceFocus: Story = {
  name: "A choice opens on its first value",
  args: {
    field: {
      key: "attribute:category",
      name: "Sentinel category",
      kind: "choice",
      many: false,
      options: [
        { id: "a", label: "Sentinel equipment" },
        { id: "b", label: "Sentinel services" },
      ],
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("checkbox", { name: "Sentinel equipment" })).toHaveFocus();
  },
};

const supplier: ListField = {
  key: "attribute:supplier",
  name: "Sentinel supplier",
  kind: "reference",
  many: false,
  attribute: attributeRow(9, "supplier", "record_reference", { object_id: partyObject.id }),
};
const reads = pagedRecords(manyParties);
const manyPartiesApi = () => {
  reads.reads.length = 0;
  mockApi(reads.routes);
};
const nameOf = (n: number) => `Sentinel party ${n}`;
const shownNames = (canvas: ReturnType<typeof within>) =>
  canvas
    .getAllByRole("checkbox")
    .map((box: HTMLElement) => box.getAttribute("aria-labelledby") ?? box.id);

/** Opening a reference's value list reads one page, however many records the object holds (F-01). */
export const OpensWithOnePageRead: Story = {
  name: "A reference opens with one page read",
  args: { field: supplier },
  beforeEach: manyPartiesApi,
  play: async ({ canvas }) => {
    await canvas.findByRole("checkbox", { name: nameOf(1) });
    // The first page drawn, and whatever it would ask for next asked.
    await untilAnswered(/GET .*\/records\?/);
    await expect(reads.reads).toHaveLength(1);
  },
};

/** A record past the first page is found by typing its name (F-01, I-01). */
export const FindsARecordPastTheFirstPage: Story = {
  name: "A reference finds a record past the first page",
  args: { field: supplier },
  beforeEach: manyPartiesApi,
  play: async ({ canvas, args, userEvent }) => {
    const box = await canvas.findByRole("searchbox", { name: "Find a value" });
    await waitFor(() => expect(box).toHaveFocus());
    await userEvent.type(box, nameOf(110));
    await userEvent.click(await canvas.findByRole("checkbox", { name: nameOf(110) }));
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenCalledWith({
      field: supplier.key,
      op: "any_of",
      value: [manyParties[109]?.id],
    });
  },
};

/** Inside a form, Enter in the box ticks the first found value and applies nothing. */
export const EnterInTheBoxTicksAndDoesNotApply: Story = {
  name: "Enter in the box ticks and does not apply",
  args: { field: supplier },
  beforeEach: manyPartiesApi,
  play: async ({ canvas, args, userEvent }) => {
    const box = await canvas.findByRole("searchbox", { name: "Find a value" });
    // Enter before the search has rested still lands on what the search finds.
    await userEvent.type(box, `${nameOf(110)}{Enter}`);
    await waitFor(() => expect(canvas.getByRole("checkbox", { name: nameOf(110) })).toBeChecked());
    await expect(args.onApply).not.toHaveBeenCalled();
    await expect(box).toHaveFocus();
  },
};

/** Guard: a tick moves no row, since rows under the pointer hold still (ST-1). */
export const TickingMovesNoRow: Story = {
  name: "Ticking moves no row",
  args: { field: supplier },
  beforeEach: manyPartiesApi,
  play: async ({ canvas, userEvent }) => {
    const third = await canvas.findByRole("checkbox", { name: nameOf(3) });
    const before = shownNames(canvas);
    await userEvent.click(third);
    await expect(third).toBeChecked();
    await expect(shownNames(canvas)).toEqual(before);
  },
};

/** Guard: a value chosen past the first page stays ticked, by its name, when the list opens. */
export const ChosenValuePastThePageStaysTicked: Story = {
  name: "A chosen value past the page stays ticked",
  args: {
    field: supplier,
    initial: { field: supplier.key, op: "any_of", value: [manyParties[109]?.id as string] },
  },
  beforeEach: manyPartiesApi,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("checkbox", { name: nameOf(110) })).toBeChecked();
  },
};

/** What the list says grows and shrinks; Apply stays where the pointer left it (ST-1). */
export const ApplyHoldsStillAsTheListChanges: Story = {
  name: "Apply holds still as the list changes",
  args: { field: supplier },
  beforeEach: manyPartiesApi,
  play: async ({ canvas }) => {
    await expect(await applyMovedBy(canvas, "no such name", "No record matches.")).toBe(0);
  },
};

/** The reference with a value past the page already chosen. */
const withChosen = {
  args: {
    field: supplier,
    initial: {
      field: supplier.key,
      op: "any_of" as const,
      value: [(manyParties[109] as RecordRow).id],
    },
  },
  beforeEach: manyPartiesApi,
};

/** Apply's place, then what it is after typing `typed` until `said` shows. */
async function applyMovedBy(canvas: ReturnType<typeof within>, typed: string, said: string) {
  const apply = canvas.getByRole("button", { name: "Apply" });
  await canvas.findByRole("checkbox", { name: nameOf(1) });
  const before = apply.getBoundingClientRect().top;
  await userEvent.type(canvas.getByRole("searchbox", { name: "Find a value" }), typed);
  await canvas.findByText(said, {}, { timeout: 20_000 });
  return apply.getBoundingClientRect().top - before;
}

/** The box's first row is Enter's only with words typed; Cmd or Ctrl with Enter always applies. */
export const ModEnterApplies: Story = {
  name: "Cmd Enter applies",
  ...withChosen,
  play: async ({ canvas, args, userEvent }) => {
    const box = await canvas.findByRole("searchbox", { name: "Find a value" });
    await canvas.findByRole("checkbox", { name: nameOf(110) });
    await userEvent.type(box, "party{Control>}{Enter}{/Control}");
    await waitFor(() => expect(args.onApply).toHaveBeenCalledTimes(1));
    await expect(args.onApply).toHaveBeenCalledWith({
      field: supplier.key,
      op: "any_of",
      value: [manyParties[109]?.id],
    });
  },
};

/** A reopened chip: Enter in the empty box applies, keeping what is ticked. */
export const EnterOnAnEmptyBoxAppliesAndKeepsValues: Story = {
  name: "Enter on an empty box applies and keeps values",
  ...withChosen,
  play: async ({ canvas, args, userEvent }) => {
    await canvas.findByRole("checkbox", { name: nameOf(110) });
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(args.onApply).toHaveBeenCalledWith({
        field: supplier.key,
        op: "any_of",
        value: [manyParties[109]?.id],
      }),
    );
  },
};

/** While searching, a value already ticked stays listed after what the search found. */
export const ChosenValueStaysInViewWhileSearching: Story = {
  name: "A chosen value stays in view while searching",
  args: { field: supplier },
  beforeEach: manyPartiesApi,
  play: async ({ canvas, userEvent }) => {
    const box = await canvas.findByRole("searchbox", { name: "Find a value" });
    await userEvent.type(box, `${nameOf(55)}{Enter}`);
    await waitFor(() => expect(canvas.getByRole("checkbox", { name: nameOf(55) })).toBeChecked());
    await userEvent.clear(box);
    await userEvent.type(box, nameOf(56));
    const found = await canvas.findByRole("checkbox", { name: nameOf(56) });
    await expect(await canvas.findByRole("checkbox", { name: nameOf(55) })).toBeChecked();
    await expect(canvas.getAllByRole("checkbox")[0]).toBe(found);
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(found).toBeChecked());
    await expect(canvas.getByRole("checkbox", { name: nameOf(55) })).toBeChecked();
  },
};

/** A failed search keeps Apply where it was, saying so in the place held. */
export const ApplyHoldsStillWhenTheSearchFails: Story = {
  name: "Apply holds still when the search fails",
  args: { field: supplier },
  beforeEach: () => mockApi([refused(/GET .*\/records\?.*q=/), ...reads.routes]),
  play: async ({ canvas }) => {
    await expect(await applyMovedBy(canvas, "x", "Could not search")).toBe(0);
  },
};

/** A long name stays inside the popover, on two lines at most. */
export const ALongNameStaysInside: Story = {
  name: "A long name stays inside",
  args: {
    field: {
      key: "attribute:category",
      name: "Sentinel category",
      kind: "choice",
      many: true,
      options: [{ id: "a", label: "Sentinel ".repeat(14) }],
    },
  },
  play: async ({ canvas }) => {
    const form = canvas.getByRole("form").getBoundingClientRect();
    const name = canvas.getByText(/^Sentinel Sentinel/).getBoundingClientRect();
    await expect(name.right).toBeLessThanOrEqual(form.right);
  },
};

/** A closed list past 10 values gets the same box, read on the client, with no request (I-01). */
export const ALongClosedList: Story = {
  name: "A long closed list",
  args: {
    field: {
      key: "attribute:category",
      name: "Sentinel category",
      kind: "choice",
      many: true,
      options: Array.from({ length: 11 }, (_, i) => ({
        id: `c${i}`,
        label: `Sentinel kind ${i}`,
      })),
    },
  },
  play: async ({ canvas, args, userEvent }) => {
    const box = canvas.getByRole("searchbox", { name: "Find a value" });
    await waitFor(() => expect(box).toHaveFocus());
    await userEvent.type(box, "kind 7{Enter}");
    await expect(canvas.getAllByRole("checkbox")).toHaveLength(1);
    await expect(canvas.getByRole("checkbox", { name: "Sentinel kind 7" })).toBeChecked();
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenCalledWith({
      field: "attribute:category",
      op: "any_of",
      value: ["c7"],
    });
  },
};
