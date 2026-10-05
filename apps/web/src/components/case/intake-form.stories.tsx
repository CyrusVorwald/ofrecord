import type { FormSchema } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useEffect, useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { commandResult, failure, json } from "@/testing/fixtures";
import { caseQueries, mockApi, never, PROCESS_ID, PROJECT_ID, storyCase } from "@/testing/stories";
import { IntakeForm } from "./intake-form";

const options = [
  { id: "equipment", label: "Equipment" },
  { id: "services", label: "Services" },
  { id: "software", label: "Software" },
];

/** The purchase request's intake form, as the template ships it. */
const purchase: FormSchema = {
  schemaVersion: 1,
  fields: [
    {
      slug: "amount",
      label: "Amount",
      type: "currency",
      currency: "USD",
      required: true,
      attribute: "amount",
    },
    { slug: "vendor", label: "Vendor", type: "text", required: true, attribute: "vendor" },
    { slug: "urgent", label: "Urgent", type: "checkbox", attribute: "urgent" },
    { slug: "category", label: "Category", type: "select", attribute: "category", options },
    { slug: "reason", label: "Reason for the purchase", type: "text", required: true },
  ],
};

/** A field of each of the ten types, the first two described. */
const everyType: FormSchema = {
  schemaVersion: 1,
  fields: [
    {
      slug: "summary",
      label: "Summary",
      type: "text",
      required: true,
      description: "Sentinel what the summary is for.",
    },
    {
      slug: "seats",
      label: "Seats",
      type: "number",
      description: "Sentinel how seats are counted.",
    },
    { slug: "amount", label: "Amount", type: "currency", currency: "USD", required: true },
    { slug: "needed_by", label: "Needed by", type: "date" },
    { slug: "call_at", label: "Call at", type: "timestamp" },
    { slug: "urgent", label: "Urgent", type: "checkbox" },
    { slug: "category", label: "Category", type: "select", options },
    { slug: "areas", label: "Areas", type: "multi_select", options },
    { slug: "contact", label: "Contact", type: "email" },
    { slug: "phone", label: "Phone", type: "phone" },
  ],
};

const started = storyCase();
let sent: Record<string, unknown> | undefined;
const startAnswers = (answer: () => Response | Promise<Response>) => () =>
  mockApi([
    [
      /POST .*\/projects\/[^/]+\/cases$/,
      (_request, body) => {
        sent = body;
        return answer();
      },
    ],
  ]);

const meta = {
  title: "Case/Intake form",
  component: IntakeForm,
  parameters: { queries: caseQueries() },
  args: {
    project: { id: PROJECT_ID },
    processId: PROCESS_ID,
    schema: purchase,
    onStarted: fn(async () => {}),
  },
  beforeEach: () => {
    sent = undefined;
    return startAnswers(() => json(201, commandResult(started)))();
  },
  decorators: [
    (Story) => (
      <div className="max-w-2xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof IntakeForm>;
export default meta;
type Story = StoryObj<typeof meta>;

const start = { name: "Start case" };

/**
 * Every type filled and sent in the shape the API takes; the answered case goes to the page. The
 * first field has focus on arrival, the amount reads its currency, and the keys to send show.
 */
export const Filling: Story = {
  args: { schema: everyType },
  play: async ({ canvas, userEvent, args }) => {
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Summary" })).toHaveFocus());
    await expect(canvas.getByRole("textbox", { name: "Amount" })).toHaveAccessibleDescription(
      "USD",
    );
    await expect(canvas.getByRole("button", start)).toHaveAttribute("aria-keyshortcuts");
    await expect(canvas.getByText(/Enter$/)).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Category (optional)" })).toHaveDisplayValue(
      "None",
    );
    await expect(canvas.getByRole("textbox", { name: "Summary" })).toHaveAccessibleDescription(
      "Sentinel what the summary is for.",
    );
    await expect(canvas.getByRole("textbox", { name: "Summary" })).toHaveAttribute(
      "aria-required",
      "true",
    );
    await expect(canvas.getByRole("textbox", { name: "Summary" })).not.toHaveAttribute("required");
    await expect(canvas.getByRole("textbox", { name: "Seats (optional)" })).toBeVisible();
    await expect(canvas.getByText("USD")).toBeVisible();
    await userEvent.type(canvas.getByRole("textbox", { name: "Summary" }), "New laptops");
    await userEvent.type(canvas.getByRole("textbox", { name: "Seats (optional)" }), "12");
    await userEvent.type(canvas.getByRole("textbox", { name: "Amount" }), "30,000.00");
    // The browser's date and time fields take their value by parts; set it as a picker would.
    Object.assign(canvas.getByLabelText("Needed by (optional)"), { value: "2026-10-01" });
    Object.assign(canvas.getByLabelText(/^Call at \(optional\)/), { value: "2026-10-01T09:30" });
    await userEvent.click(canvas.getByRole("checkbox", { name: "Urgent" }));
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Category (optional)" }),
      "services",
    );
    const areas = canvas.getByRole("group", { name: "Areas (optional)" });
    await expect(areas.tagName).toBe("FIELDSET");
    await userEvent.click(canvas.getByRole("checkbox", { name: "Equipment" }));
    await userEvent.click(canvas.getByRole("checkbox", { name: "Software" }));
    await userEvent.type(canvas.getByRole("textbox", { name: "Contact (optional)" }), "a@b.co");
    await userEvent.type(canvas.getByRole("textbox", { name: "Phone (optional)" }), "555 0100");
    // Cmd or Ctrl with Enter sends from any field.
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(args.onStarted).toHaveBeenCalled());
    await expect(sent).toEqual({
      process_id: PROCESS_ID,
      intake_values: {
        summary: "New laptops",
        seats: 12,
        amount: { amount: "30,000.00", currency: "USD" },
        needed_by: "2026-10-01",
        call_at: new Date("2026-10-01T09:30").toISOString(),
        urgent: true,
        category: { option_id: "services" },
        areas: [{ option_id: "equipment" }, { option_id: "software" }],
        contact: "a@b.co",
        phone: "555 0100",
      },
    });
  },
};

const issues = [
  { path: ["intake_values", "amount"], message: "Amount is required." },
  { path: ["intake_values", "vendor"], message: "Vendor is required." },
  { path: ["intake_values", "reason"], message: "Reason for the purchase is required." },
];

/**
 * Each problem at its field, and no summary: focus on the first reads its problem out, and no
 * count by the button goes stale. A field's problem clears when it is edited; the others stay
 * until the next send.
 */
export const Invalid: Story = {
  beforeEach: startAnswers(() =>
    json(400, failure("invalid", "3 fields need changes.", { issues })),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("checkbox", { name: "Urgent" }));
    await userEvent.click(canvas.getByRole("button", start));
    const amount = canvas.getByRole("textbox", { name: "Amount" });
    await waitFor(() => expect(amount).toHaveFocus());
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await expect(amount).toHaveAccessibleDescription("USD Amount is required.");
    const vendor = canvas.getByRole("textbox", { name: "Vendor" });
    await expect(vendor).toHaveAccessibleDescription("Vendor is required.");
    await expect(
      canvas.getByRole("textbox", { name: "Reason for the purchase" }),
    ).toHaveAccessibleDescription("Reason for the purchase is required.");
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(canvas.queryByText("3 fields need changes.")).toBeNull();
    await expect(canvas.getByRole("checkbox", { name: "Urgent" })).toBeChecked();
    await userEvent.type(amount, "10");
    await expect(amount).not.toHaveAttribute("aria-invalid");
    await expect(amount).toHaveAccessibleDescription("USD");
    await expect(vendor).toHaveAttribute("aria-invalid", "true");
  },
};

/** One problem at its field needs no summary: focus and the field's description say it. */
export const OneProblem: Story = {
  name: "One problem",
  beforeEach: startAnswers(() =>
    json(400, failure("invalid", "Vendor is required.", { issues: issues.slice(1, 2) })),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", start));
    const vendor = canvas.getByRole("textbox", { name: "Vendor" });
    await waitFor(() => expect(vendor).toHaveFocus());
    await expect(vendor).toHaveAccessibleDescription("Vendor is required.");
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** The summary lists only the problems no field shows, so none is lost and none is said twice. */
export const ProblemNoFieldShows: Story = {
  name: "Problem no field shows",
  beforeEach: startAnswers(() =>
    json(
      400,
      failure("invalid", "2 fields need changes.", {
        issues: [
          issues[1],
          { path: ["values", "cost_centre"], message: "Sentinel cost centre is required." },
        ],
      }),
    ),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", start));
    const alert = await canvas.findByRole("alert");
    await expect(within(alert).getByRole("listitem")).toHaveTextContent(
      "Sentinel cost centre is required.",
    );
    await expect(alert).not.toHaveTextContent("Vendor");
    await expect(alert).not.toHaveTextContent("2 fields need changes.");
  },
};

/** A required multi-select sent empty: focus reaches its first box, which the reader sees. */
export const RequiredChoiceEmpty: Story = {
  name: "Required choice sent empty",
  args: {
    schema: {
      schemaVersion: 1,
      fields: [
        { slug: "summary", label: "Summary", type: "text" },
        { slug: "areas", label: "Areas", type: "multi_select", required: true, options },
      ],
    },
  },
  beforeEach: startAnswers(() =>
    json(
      400,
      failure("invalid", "Areas is required.", {
        issues: [{ path: ["intake_values", "areas"], message: "Areas is required." }],
      }),
    ),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", start));
    await waitFor(() => expect(canvas.getByRole("checkbox", { name: "Equipment" })).toHaveFocus());
    await expect(canvas.getByRole("group", { name: "Areas" })).toHaveAccessibleDescription(
      "Areas is required.",
    );
    await expect(sent).toEqual({ process_id: PROCESS_ID, intake_values: {} });
  },
};

/** The form with its schema read again, equal but a new object, when the page sends `read-again`. */
function ReadAgainForm(props: ComponentProps<typeof IntakeForm>) {
  const [schema, setSchema] = useState(props.schema);
  useEffect(() => {
    const read = () => setSchema(structuredClone(props.schema));
    window.addEventListener("read-again", read);
    return () => window.removeEventListener("read-again", read);
  }, [props.schema]);
  return <IntakeForm {...props} schema={schema} />;
}

/** A read of the process again moves no focus, after arrival or after an answer. */
export const ReadAgain: Story = {
  name: "Read again",
  render: (args) => <ReadAgainForm {...args} />,
  beforeEach: startAnswers(() =>
    json(400, failure("invalid", "3 fields need changes.", { issues })),
  ),
  play: async ({ canvas, userEvent }) => {
    const reason = canvas.getByRole("textbox", { name: "Reason for the purchase" });
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Amount" })).toHaveFocus());
    await userEvent.click(canvas.getByRole("button", start));
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Amount" })).toHaveFocus());
    await userEvent.click(reason);
    window.dispatchEvent(new Event("read-again"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(reason).toHaveFocus();
  },
};

/** "Sending" at once, busy, and not sent twice. */
export const Sending: Story = {
  beforeEach: startAnswers(never),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", start));
    const button = await canvas.findByRole("button", { name: "Sending" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAttribute("aria-busy", "true");
  },
};

/** The session ended: sign in again in a new tab, and what was typed is still here. */
export const SignedOut: Story = {
  name: "Signed out",
  beforeEach: startAnswers(() => json(401, failure("not_signed_in", "Sign in to continue."))),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Vendor" }), "Northwind");
    await userEvent.click(canvas.getByRole("button", start));
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent("Your session ended. Sign in again, then try again.");
    await expect(canvas.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "target",
      "_blank",
    );
    await expect(canvas.getByRole("textbox", { name: "Vendor" })).toHaveValue("Northwind");
    // Base UI's checkbox submits its unchecked value, so an unticked box is sent as no.
    await expect(sent).toEqual({
      process_id: PROCESS_ID,
      intake_values: { vendor: "Northwind", urgent: false },
    });
  },
};

/** Offline, the button is disabled and says why, and the keys send nothing. */
export const Offline: Story = {
  beforeEach: () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    return () => Reflect.deleteProperty(navigator, "onLine");
  },
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", start);
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(
      "You are offline. Starting a case needs a connection.",
    );
    // Dimmed as a natively disabled button is, though it stays focusable.
    await expect(getComputedStyle(button).opacity).toBe("0.5");
    await userEvent.type(canvas.getByRole("textbox", { name: "Vendor" }), "Northwind");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(sent).toBeUndefined();
  },
};

/** The button stays pending until the case's page has opened, and a press starts no second case. */
export const Opening: Story = {
  args: { onStarted: fn(() => new Promise<void>(() => {})) },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", start));
    await waitFor(() => expect(args.onStarted).toHaveBeenCalled());
    const button = canvas.getByRole("button", { name: "Sending" });
    sent = undefined;
    await userEvent.click(button);
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(sent).toBeUndefined();
  },
};

/** On a phone the button is the width of the form, and the keys to send are not shown. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", start).getBoundingClientRect().height).toBe(44);
    await expect(canvas.getByText(/Enter$/)).not.toBeVisible();
  },
};
