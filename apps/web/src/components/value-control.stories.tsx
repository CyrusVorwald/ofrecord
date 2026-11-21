import { FieldGroup } from "@ofrecord/ui/components/field";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { ValueField } from "@/lib/intake";
import { actorDirectory } from "@/lib/tables";
import { caseQueries, choicesQuery, OBJECT_ID, people, recordRow } from "@/testing/stories";
import { ValueControl } from "./value-control";

const options = [
  { id: "north", label: "North" },
  { id: "south", label: "South" },
];
/** A field of each type a record's attribute takes, each holding a value. */
const fields: [ValueField, unknown][] = [
  [{ slug: "vendor", label: "Vendor", type: "text", required: true }, "Acme"],
  [{ slug: "reason", label: "Reason", type: "text", long: true }, "Laptops"],
  [{ slug: "contact", label: "Contact", type: "email" }, "a@example.com"],
  [{ slug: "phone", label: "Phone", type: "phone" }, { e164: "+15550100" }],
  [{ slug: "seats", label: "Seats", type: "number" }, 12],
  [{ slug: "score", label: "Score", type: "rating", max: 10 }, 7],
  [{ slug: "amount", label: "Amount", type: "currency", currency: "USD" }, { amount: "1250.5" }],
  [{ slug: "due", label: "Due", type: "date" }, "2026-10-01"],
  [{ slug: "call", label: "Call at", type: "timestamp" }, null],
  [{ slug: "urgent", label: "Urgent", type: "checkbox" }, true],
  [{ slug: "tier", label: "Tier", type: "select", options }, { option_id: "south" }],
  [{ slug: "areas", label: "Areas", type: "multi_select", options }, [{ option_id: "north" }]],
  [
    { slug: "site", label: "Site", type: "location" },
    { line1: "1 Dock Road", city: "Leeds" },
  ],
  [{ slug: "parent", label: "Parent", type: "record_reference", objectId: OBJECT_ID }, null],
  [{ slug: "owner", label: "Owner", type: "actor_reference" }, { actor_id: people.sam.id }],
  [{ slug: "tags", label: "Tags", type: "text", multiple: true }, ["red", "blue"]],
];

function EveryType({ problem }: { problem?: string }) {
  return (
    <form aria-label="Every type" className="max-w-2xl p-4">
      <FieldGroup>
        {fields.map(([field, value], index) => (
          <ValueControl
            key={field.slug}
            field={field}
            id={`story-${field.slug}`}
            value={value}
            problem={index === 0 ? problem : undefined}
          />
        ))}
      </FieldGroup>
    </form>
  );
}

const meta = {
  title: "Value control",
  component: EveryType,
  parameters: {
    queries: [
      ...caseQueries(),
      [
        actorDirectory.queryKey,
        {
          items: [
            { id: people.sam.id, kind: "member", display_name: people.sam.name, disabled_at: null },
            { id: `${people.sam.id}0`, kind: "system", display_name: "System", disabled_at: null },
          ],
          next_cursor: null,
        },
      ],
      choicesQuery(OBJECT_ID, [recordRow(1), recordRow(2, { title: null })]),
    ],
  },
} satisfies Meta<typeof EveryType>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each type's control, holding the value as stored, labelled, the optional ones saying so, a currency's code beside its amount. */
export const EachType: Story = {
  name: "Each type",
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("textbox", { name: "Vendor" })).toHaveValue("Acme");
    await expect(canvas.getByRole("textbox", { name: "Reason (optional)" })).toHaveValue("Laptops");
    await expect(canvas.getByRole("textbox", { name: "Phone (optional)" })).toHaveValue(
      "+15550100",
    );
    await expect(canvas.getByRole("spinbutton", { name: "Score (optional)" })).toHaveAttribute(
      "max",
      "10",
    );
    // The amount as stored, grouped, never at its attribute's decimal places, so an edit keeps it.
    await expect(canvas.getByRole("textbox", { name: "Amount (optional)" })).toHaveValue("1,250.5");
    await expect(
      canvas.getByRole("textbox", { name: "Amount (optional)" }),
    ).toHaveAccessibleDescription("USD");
    // A time is filled in the reader's zone, which its label names.
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " ");
    await expect(canvas.getByLabelText(`Call at (optional) ${zone}`)).toBeVisible();
    await expect(canvas.getByRole("checkbox", { name: "Urgent" })).toBeChecked();
    await expect(canvas.getByRole("combobox", { name: "Tier (optional)" })).toHaveValue("south");
    const areas = within(canvas.getByRole("group", { name: "Areas (optional)" }));
    await expect(areas.getByRole("checkbox", { name: "North" })).toBeChecked();
    await expect(areas.getByRole("checkbox", { name: "South" })).not.toBeChecked();
    const site = within(canvas.getByRole("group", { name: "Site (optional)" }));
    await expect(site.getByRole("textbox", { name: "Address line 1" })).toHaveValue("1 Dock Road");
    await expect(site.getByRole("textbox", { name: "City" })).toHaveValue("Leeds");
    const parent = canvas.getByRole("combobox", { name: "Parent (optional)" });
    await expect(parent).toHaveAttribute("placeholder", "None");
    await userEvent.click(parent);
    const list = within(document.body);
    const option = await list.findByRole("option", { name: "Sentinel vendor 1" });
    // The popup fades in, so the option is visible once its animation ends.
    await waitFor(() => expect(option).toBeVisible());
    // A record with no title is named by its first fact.
    await expect(list.getByRole("option", { name: "Sentinel vendor 2" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(list.queryByRole("listbox")).toBeNull());
    const owner = canvas.getByRole("combobox", { name: "Owner (optional)" });
    await expect(owner).toHaveValue(people.sam.id);
    // Members alone, never the System Actor.
    await expect(within(owner).queryByRole("option", { name: "System" })).toBeNull();
  },
};

/** A field of several values has a control per value; Add another adds one and puts focus in it. */
export const Several: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("textbox", { name: "Tags (optional)" })).toHaveValue("red");
    await expect(canvas.getByRole("textbox", { name: "Tags 2" })).toHaveValue("blue");
    await userEvent.click(canvas.getByRole("button", { name: "Add another" }));
    await expect(canvas.getByRole("textbox", { name: "Tags 3" })).toHaveFocus();
  },
};

/** The server's problem with a field shows under it, marks it, and describes it. */
export const Problem: Story = {
  args: { problem: "Sentinel vendor is required." },
  play: async ({ canvas }) => {
    const vendor = canvas.getByRole("textbox", { name: "Vendor" });
    await expect(vendor).toHaveAttribute("aria-invalid", "true");
    await expect(vendor).toHaveAccessibleDescription("Sentinel vendor is required.");
  },
};

/**
 * Opened where the value stands (records-lists RL-16): the label is for a screen reader alone, the
 * value's own label already naming it, and Add another is an icon beside the last control, so the
 * field takes no more lines than its values.
 */
export const SeveralInPlace: Story = {
  name: "Several, in place",
  render: () => (
    <form aria-label="In place" className="max-w-xs p-4">
      <ValueControl
        field={{ slug: "phone", label: "Phone", type: "phone", multiple: true }}
        id="phone"
        value={[]}
        inPlace
      />
    </form>
  ),
  play: async ({ canvas, userEvent }) => {
    const phone = canvas.getByRole("textbox", { name: "Phone (optional)" });
    await expect(canvas.getByText("Phone")).toHaveClass("sr-only");
    const add = canvas.getByRole("button", { name: "Add another" });
    // On the control's own line.
    const top = (e: Element) => e.getBoundingClientRect().top;
    await expect(Math.abs(top(add) - top(phone))).toBeLessThan(8);
    await userEvent.click(add);
    await expect(canvas.getByRole("textbox", { name: "Phone 2" })).toHaveFocus();
  },
};
