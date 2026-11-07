import { Button } from "@ofrecord/ui/components/button";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useId, useState } from "react";
import { expect, waitFor, within } from "storybook/test";
import { FieldProblem } from "@/components/field-problem";
import { ErrorSummary, TextField, useProblems } from "@/components/fields";
import { ApiError } from "@/lib/api";
import { failure } from "@/testing/fixtures";

/** Every problem the harness's submit may name, one at each field, by its path. */
const ALL = {
  name: "Enter a name.",
  kind: "Choose a kind.",
  colours: "Choose at least one colour.",
  address: "Enter the address.",
};
type Path = keyof typeof ALL;

/** A refused submit naming `paths`' problems. */
const refusal = (paths: readonly Path[]) =>
  new ApiError(
    400,
    failure("invalid", "The request is not valid.", {
      issues: paths.map((path) => ({ path: [path], message: ALL[path] })),
    }) as ConstructorParameters<typeof ApiError>[1],
  );

/**
 * A small form drawn as the app's forms are: a text field, a radio group whose fieldset has the
 * field's id, a multi-select whose first choice has the field's id and the others `${id}-<option>`,
 * and an address whose first line has it and the others `${id}-<part>` (ValueControl's own ids).
 */
function Harness({
  paths = Object.keys(ALL) as Path[],
  summary = false,
}: {
  paths?: Path[];
  /** Whether it is a long form, which opens an error summary that takes focus. */
  summary?: boolean;
}) {
  const id = useId();
  const [error, setError] = useState<Error | null>(null);
  const { problems, listed, unshown } = useProblems(
    error,
    [
      ["name", `${id}-name`],
      ["kind", `${id}-kind`],
      ["colours", `${id}-colours`],
      ["address", `${id}-address`],
    ],
    summary ? { summary: `${id}-problems` } : {},
  );
  return (
    <form
      noValidate
      aria-label="Harness"
      className="flex max-w-md flex-col gap-4 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(refusal(paths));
      }}
    >
      {summary && <ErrorSummary id={`${id}-problems`} listed={listed} unshown={unshown} />}
      <TextField id={`${id}-name`} label="Name" problem={problems.name} />
      <fieldset
        id={`${id}-kind`}
        aria-describedby={problems.kind ? `${id}-kind-error` : undefined}
        className="flex flex-col gap-1"
      >
        <legend className="text-sm font-medium">Kind</legend>
        {["Grant", "Loan"].map((kind) => (
          <label key={kind} className="flex items-center gap-2 text-sm">
            <input type="radio" name="kind" value={kind} />
            {kind}
          </label>
        ))}
        <FieldProblem id={`${id}-kind`} problem={problems.kind} />
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">Colours</legend>
        {["red", "blue"].map((colour, index) => {
          const control = index === 0 ? `${id}-colours` : `${id}-colours-${colour}`;
          return (
            <div key={colour} className="flex items-center gap-2">
              <Checkbox id={control} />
              <FieldLabel htmlFor={control} className="font-normal">
                {colour}
              </FieldLabel>
            </div>
          );
        })}
        <FieldProblem id={`${id}-colours`} problem={problems.colours} />
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">Address</legend>
        {["line1", "line2"].map((part, index) => {
          const control = index === 0 ? `${id}-address` : `${id}-address-${part}`;
          return (
            <div key={part} className="flex flex-col gap-1">
              <FieldLabel htmlFor={control} className="font-normal">
                {part === "line1" ? "Address line 1" : "Address line 2"}
              </FieldLabel>
              <Input id={control} />
            </div>
          );
        })}
        <FieldProblem id={`${id}-address`} problem={problems.address} />
      </fieldset>
      <Button type="submit" className="self-start">
        Save
      </Button>
    </form>
  );
}

const meta = {
  title: "Forms/Fields",
  component: Harness,
} satisfies Meta<typeof Harness>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A field made of several controls clears its problem as any of them changes, not only the one
 * with the field's id: a multi-select's second choice, an address's second line.
 */
export const AnotherPartOfAFieldClearsItsProblem: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(await canvas.findByText("Choose at least one colour.")).toBeVisible();
    await expect(canvas.getByText("Enter the address.")).toBeVisible();
    await userEvent.click(canvas.getByRole("checkbox", { name: "blue" }));
    await waitFor(() => expect(canvas.queryByText("Choose at least one colour.")).toBeNull());
    await userEvent.type(canvas.getByRole("textbox", { name: "Address line 2" }), "Suite 4");
    await waitFor(() => expect(canvas.queryByText("Enter the address.")).toBeNull());
    await expect(canvas.getByText("Enter a name.")).toBeVisible();
  },
};

/**
 * A problem at a radio group whose fieldset has the field's id takes focus on its first radio
 * when it is the first shown, and clears when a radio is chosen.
 */
export const AGroupsProblemClearsAndTakesFocus: Story = {
  args: { paths: ["kind", "colours"] },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(await canvas.findByText("Choose a kind.")).toBeVisible();
    await waitFor(() => expect(canvas.getByRole("radio", { name: "Grant" })).toHaveFocus());
    await userEvent.click(canvas.getByRole("radio", { name: "Loan" }));
    await waitFor(() => expect(canvas.queryByText("Choose a kind.")).toBeNull());
    await expect(canvas.getByText("Choose at least one colour.")).toBeVisible();
  },
};

/**
 * A long form's refusal opens its error summary, "There is a problem", which takes focus: each
 * problem a link to its field, which focuses the field and leaves the address as it is (IN-5,
 * FM-1). The box that takes focus has no role; the alert is inside it (GOV.UK's current pattern).
 */
export const TheSummaryTakesFocusAndLinksToEachField: Story = {
  args: { summary: true },
  play: async ({ canvas, userEvent }) => {
    const address = window.location.href;
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    const alert = await canvas.findByRole("alert");
    await expect(
      within(alert).getByRole("heading", { name: "There is a problem", level: 2 }),
    ).toBeVisible();
    const box = alert.parentElement as HTMLElement;
    await waitFor(() => expect(box).toHaveFocus());
    await expect(box).not.toHaveAttribute("role");
    const links = within(alert).getAllByRole("link");
    await expect(links.map((link) => link.textContent)).toEqual(Object.values(ALL));
    await userEvent.click(within(alert).getByRole("link", { name: "Choose a kind." }));
    await expect(canvas.getByRole("radio", { name: "Grant" })).toHaveFocus();
    await userEvent.click(within(alert).getByRole("link", { name: "Enter a name." }));
    await expect(canvas.getByRole("textbox", { name: "Name" })).toHaveFocus();
    await expect(window.location.href).toBe(address);
  },
};

/** An item leaves the summary as its field's problem clears, and the summary goes when it is empty. */
export const AnItemLeavesTheSummaryAsItsFieldChanges: Story = {
  args: { summary: true, paths: ["name", "kind"] },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    const alert = await canvas.findByRole("alert");
    await userEvent.type(canvas.getByRole("textbox", { name: "Name" }), "Ada");
    await waitFor(() =>
      expect(within(alert).queryByRole("link", { name: "Enter a name." })).toBeNull(),
    );
    await expect(within(alert).getByRole("link", { name: "Choose a kind." })).toBeVisible();
    await userEvent.click(canvas.getByRole("radio", { name: "Loan" }));
    await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
    await expect(canvas.queryByText("There is a problem")).toBeNull();
  },
};
