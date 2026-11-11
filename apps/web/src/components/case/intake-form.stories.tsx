import type { FormSchema } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type ComponentProps, useEffect, useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { keptText } from "@/lib/kept-intake";
import { keys } from "@/lib/keys";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  attributeRow,
  caseQueries,
  checkRun,
  choicesQuery,
  held,
  heldCheck,
  intakeFields,
  mockApi,
  never,
  offline,
  PROCESS_ID,
  PROJECT_ID,
  pageWidth,
  partyObject,
  preview,
  recordId,
  recordRow,
  release,
  settled,
  storyCase,
  unsentSaved,
  vendorNamed,
} from "@/testing/stories";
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
    intakeFields.amount,
    intakeFields.vendor,
    { slug: "urgent", label: "Urgent", type: "checkbox", attribute: "urgent" },
    { slug: "category", label: "Category", type: "select", attribute: "category", options },
    intakeFields.reason,
  ],
};

/**
 * The same form with no field required, which the stories of what the server answers send: a
 * required field left empty is refused in the browser before anything is sent (owner, 24 October).
 */
const unrequired: FormSchema = {
  ...purchase,
  fields: purchase.fields.map((f) => ({ ...f, required: false })),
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
/** How many starts a story sent, dry runs apart. */
let startsSent = 0;
/**
 * The start answered by `answer`, and its dry run, which the browser sends beside a start it
 * refuses (and on intent), by `dry`: by default it finds nothing more.
 */
const startAnswers =
  (
    answer: () => Response | Promise<Response>,
    dry: () => Response = () => json(200, preview("Sentinel starting does this.")),
  ) =>
  () =>
    mockApi([
      [/POST .*\/cases\?dry_run=true$/, dry],
      [
        /POST .*\/projects\/[^/]+\/cases$/,
        (_request, body) => {
          sent = body;
          startsSent++;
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
  decorators: [pageWidth],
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
        // In the zone times are shown in, UTC for a story (review R2-S5).
        call_at: "2026-10-01T09:30:00.000Z",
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

/** The error summary, "There is a problem", once it has taken focus; its alert, inside it. */
const problemsSummary = async (canvas: ReturnType<typeof within>) => {
  const heading = await canvas.findByRole("heading", { name: "There is a problem", level: 2 });
  const alert = heading.closest("[role=alert]") as HTMLElement;
  await waitFor(() => expect(alert.parentElement).toHaveFocus());
  return alert;
};

/** The server's answer to the purchase form sent empty: its three problems. */
const threeProblems = () => json(400, failure("invalid", "3 fields need changes.", { issues }));

/**
 * Each problem at its field, at once, found in the browser by the form's own check, and in the
 * error summary, which takes focus and links to each (IN-5, FM-1); no count by the button goes
 * stale. Nothing is sent to start the case (owner, 24 October). A field's problem clears when it is
 * edited, and leaves the summary; the others stay until the next send.
 */
export const Invalid: Story = {
  args: { schema: purchase },
  // The dry run beside the browser's refusal finds the same, as the server would.
  beforeEach: startAnswers(threeProblems, threeProblems),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("checkbox", { name: "Urgent" }));
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    const amount = canvas.getByRole("textbox", { name: "Amount" });
    const summary = await problemsSummary(canvas);
    await expect(
      within(summary)
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual([
      "Amount is required.",
      "Vendor is required.",
      "Reason for the purchase is required.",
    ]);
    await userEvent.click(within(summary).getByRole("link", { name: "Amount is required." }));
    await expect(amount).toHaveFocus();
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await expect(amount).toHaveAccessibleDescription("USD Amount is required.");
    const vendor = canvas.getByRole("textbox", { name: /^Vendor/ });
    await expect(vendor).toHaveAccessibleDescription("Vendor is required.");
    await expect(
      canvas.getByRole("textbox", { name: "Reason for the purchase" }),
    ).toHaveAccessibleDescription("Reason for the purchase is required.");
    await expect(canvas.queryByText("3 fields need changes.")).toBeNull();
    await expect(canvas.getByRole("checkbox", { name: "Urgent" })).toBeChecked();
    await userEvent.type(amount, "10");
    await expect(amount).not.toHaveAttribute("aria-invalid");
    await expect(amount).toHaveAccessibleDescription("USD");
    await waitFor(() =>
      expect(within(summary).queryByRole("link", { name: "Amount is required." })).toBeNull(),
    );
    await expect(vendor).toHaveAttribute("aria-invalid", "true");
    await expect(sent).toBeUndefined();
  },
};

/**
 * An empty Submit opens the error summary, "There is a problem", which takes focus and links to
 * each field, a link moving focus to its field and leaving the address as it is (IN-5, FM-1).
 */
export const RefusedShowsSummary: Story = {
  args: { schema: purchase },
  beforeEach: startAnswers(threeProblems, threeProblems),
  play: async ({ canvas, userEvent }) => {
    const address = window.location.href;
    await userEvent.click(canvas.getByRole("button", start));
    const summary = await problemsSummary(canvas);
    await expect(summary.parentElement).not.toHaveAttribute("role");
    await userEvent.click(within(summary).getByRole("link", { name: "Vendor is required." }));
    await expect(canvas.getByRole("textbox", { name: /^Vendor/ })).toHaveFocus();
    await userEvent.click(
      within(summary).getByRole("link", { name: "Reason for the purchase is required." }),
    );
    await expect(canvas.getByRole("textbox", { name: "Reason for the purchase" })).toHaveFocus();
    await expect(window.location.href).toBe(address);
    await expect(sent).toBeUndefined();
  },
};

/**
 * One problem opens the summary too, as GOV.UK's does, so New case always opens a refusal the same
 * way: the summary takes focus, and its link goes to the field.
 */
export const OneProblem: Story = {
  name: "One problem",
  args: { schema: purchase },
  beforeEach: startAnswers(
    () => json(400, failure("invalid", "Vendor is required.", { issues: issues.slice(1, 2) })),
    () => json(400, failure("invalid", "Vendor is required.", { issues: issues.slice(1, 2) })),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Amount" }), "10");
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason for the purchase" }), "Desks");
    await userEvent.click(canvas.getByRole("button", start));
    const vendor = canvas.getByRole("textbox", { name: /^Vendor/ });
    const summary = await problemsSummary(canvas);
    await expect(vendor).toHaveAccessibleDescription("Vendor is required.");
    await userEvent.click(within(summary).getByRole("link", { name: "Vendor is required." }));
    await expect(vendor).toHaveFocus();
  },
};

/**
 * The summary links each problem a field shows and lists after them those no field shows, so none
 * is lost: the browser finds the vendor missing at once, and the dry run beside it the record's cost
 * centre, which no field of the form holds, merged in the same round (owner, 24 October).
 */
export const ProblemNoFieldShows: Story = {
  name: "Problem no field shows",
  args: {
    schema: {
      ...unrequired,
      fields: [
        ...unrequired.fields.slice(0, 1),
        intakeFields.vendor,
        ...unrequired.fields.slice(2),
      ],
    },
  },
  beforeEach: startAnswers(never, () =>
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
    await waitFor(() =>
      expect(canvas.getByRole("textbox", { name: /^Vendor/ })).toHaveAccessibleDescription(
        "Vendor is required.",
      ),
    );
    await expect(sent).toBeUndefined();
    const alert = await canvas.findByRole("alert");
    await waitFor(() =>
      expect(
        within(alert)
          .getAllByRole("listitem")
          .map((i) => i.textContent),
      ).toEqual(["Vendor is required.", "Sentinel cost centre is required."]),
    );
    await expect(within(alert).getAllByRole("link")).toHaveLength(1);
    await expect(alert).not.toHaveTextContent("2 fields need changes.");
  },
};

const parties = [
  recordRow(1, { object_id: partyObject.id, title: "Sentinel Acme" }),
  recordRow(2, { object_id: partyObject.id, title: "Sentinel Globex" }),
];

/** A party chosen from the records of the object its attribute names, and sent as a reference. */
export const NamingAParty: Story = {
  name: "Naming a party",
  args: {
    schema: {
      schemaVersion: 1,
      fields: [
        {
          slug: "payee",
          label: "Payee",
          type: "record_reference",
          required: true,
          attribute: "payee",
        },
      ],
    },
    attributes: [attributeRow(1, "payee", "record_reference", { object_id: partyObject.id })],
  },
  parameters: {
    queries: [...caseQueries(), choicesQuery(partyObject.id, parties)],
  },
  play: async ({ canvas, userEvent, args }) => {
    const payee = canvas.getByRole("combobox", { name: "Payee" });
    await waitFor(() => expect(payee).toHaveFocus());
    await expect(payee).toHaveAttribute("placeholder", "Choose one");
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.click(
      await within(document.body).findByRole("option", { name: "Sentinel Globex" }),
    );
    await waitFor(() => expect(within(document.body).queryByRole("listbox")).toBeNull());
    await expect(payee).toHaveValue("Sentinel Globex");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(args.onStarted).toHaveBeenCalled());
    await expect(sent).toEqual({
      process_id: PROCESS_ID,
      intake_values: { payee: { record_id: recordId(2) } },
    });
  },
};

/** The server's answer, to the send and to its dry run alike, when Areas is sent empty. */
const areasRequired = () =>
  json(
    400,
    failure("invalid", "Areas is required.", {
      issues: [{ path: ["intake_values", "areas"], message: "Areas is required." }],
    }),
  );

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
  beforeEach: startAnswers(areasRequired, areasRequired),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", start));
    const summary = await problemsSummary(canvas);
    await userEvent.click(within(summary).getByRole("link", { name: "Areas is required." }));
    await expect(canvas.getByRole("checkbox", { name: "Equipment" })).toHaveFocus();
    await expect(canvas.getByRole("group", { name: "Areas" })).toHaveAccessibleDescription(
      "Areas is required.",
    );
    // Found in the browser: nothing was sent to start the case.
    await expect(sent).toBeUndefined();
  },
};

/** The server's answer when it refuses the areas chosen. */
const areasRefused = () =>
  json(
    400,
    failure("invalid", "The request is not valid.", {
      issues: [{ path: ["intake_values", "areas"], message: "Sentinel choose the areas again." }],
    }),
  );

/**
 * A multi-select's problem clears as a choice other than its first changes, by the shared rule
 * alone (`useProblems`), and leaves the error summary (D-7, owner's Q5). An intake form asks no
 * address, so a multi-select is its one field of several controls.
 */
export const AProblemClearsAsAnyChoiceChanges: Story = {
  args: {
    schema: {
      schemaVersion: 1,
      fields: [
        { slug: "summary", label: "Summary", type: "text" },
        { slug: "areas", label: "Areas", type: "multi_select", options },
      ],
    },
  },
  beforeEach: startAnswers(areasRefused),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", start));
    const summary = await problemsSummary(canvas);
    await expect(
      within(summary).getByRole("link", { name: "Sentinel choose the areas again." }),
    ).toBeVisible();
    const areas = canvas.getByRole("group", { name: /^Areas/ });
    await expect(areas).toHaveAccessibleDescription("Sentinel choose the areas again.");
    await userEvent.click(canvas.getByRole("checkbox", { name: "Services" }));
    await waitFor(() => expect(areas).toHaveAccessibleDescription(""));
    await expect(
      canvas.queryByRole("link", { name: "Sentinel choose the areas again." }),
    ).toBeNull();
  },
};

/** The form with its schema read again, equal but a new object, when the story sends `read-again`, as a refetch of the process would. */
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
  args: { schema: purchase },
  render: (args) => <ReadAgainForm {...args} />,
  beforeEach: startAnswers(threeProblems, threeProblems),
  play: async ({ canvas, userEvent }) => {
    const reason = canvas.getByRole("textbox", { name: "Reason for the purchase" });
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Amount" })).toHaveFocus());
    await userEvent.click(canvas.getByRole("button", start));
    await problemsSummary(canvas);
    await userEvent.click(reason);
    window.dispatchEvent(new Event("read-again"));
    await settled();
    await expect(reason).toHaveFocus();
  },
};

/**
 * "Sending" at once, busy, and not sent twice: pressing it again or Cmd or Ctrl with Enter sends
 * nothing more (quality web-14, D-22).
 */
export const Sending: Story = {
  args: { schema: unrequired },
  beforeEach: startAnswers(never),
  play: async ({ canvas, userEvent }) => {
    startsSent = 0;
    await userEvent.click(canvas.getByRole("button", start));
    const button = await canvas.findByRole("button", { name: "Sending" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAttribute("aria-busy", "true");
    await userEvent.click(button);
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await settled();
    await expect(startsSent).toBe(1);
  },
};

/** The session ended: sign in again in a new tab, and what was typed is still here. */
export const SignedOut: Story = {
  args: { schema: unrequired },
  name: "Signed out",
  beforeEach: startAnswers(() => json(401, failure("not_signed_in", "Sign in to continue."))),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: /^Vendor/ }), "Northwind");
    await userEvent.click(canvas.getByRole("button", start));
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent("Your session ended. Sign in again, then try again.");
    await expect(canvas.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "target",
      "_blank",
    );
    await expect(canvas.getByRole("textbox", { name: /^Vendor/ })).toHaveValue("Northwind");
    // Base UI's checkbox submits its unchecked value, so an unticked box is sent as no.
    await expect(sent).toEqual({
      process_id: PROCESS_ID,
      intake_values: { vendor: "Northwind", urgent: false },
    });
  },
};

/** Offline, the button is disabled and says why, and the keys send nothing. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", start);
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(
      "You are offline. Starting a case needs a connection.",
    );
    // Dimmed as a natively disabled button is, though it stays focusable.
    await expect(getComputedStyle(button).opacity).toBe("0.5");
    await userEvent.type(canvas.getByRole("textbox", { name: /^Vendor/ }), "Northwind");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await settled();
    await expect(sent).toBeUndefined();
  },
};

/** The button stays pending until the case's page has opened, and a press starts no second case. */
export const Opening: Story = {
  args: { schema: unrequired, onStarted: fn(() => new Promise<void>(() => {})) },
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
  tags: ["touch"],
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", start).getBoundingClientRect().height).toBe(44);
    await expect(canvas.getByText(/Enter$/)).not.toBeVisible();
  },
};

/**
 * Hovering Start case asks what starting would do, as GitHub's new pull request names its reviewers
 * before it exists: the requirements it introduces and whom each asks, under the button and as its
 * description, with nothing started.
 */
export const WhatStartingDoes: Story = {
  name: "What starting does",
  beforeEach: () => {
    sent = undefined;
    mockApi([
      [
        /POST .*\/cases\?dry_run=true$/,
        () =>
          json(
            200,
            preview("Sentinel starting introduces Quote and Approval. Waiting on you for Quote."),
          ),
      ],
      [
        /POST .*\/projects\/[^/]+\/cases$/,
        (_request, body) => {
          sent = body;
          return json(201, commandResult(started));
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: /^Vendor/ }), "Northwind");
    await userEvent.hover(canvas.getByRole("button", start));
    const line = await canvas.findByText(/Sentinel starting introduces Quote/);
    await expect(line).toBeVisible();
    await expect(canvas.getByRole("button", start)).toHaveAccessibleDescription(
      line.textContent ?? "",
    );
    await expect(sent).toBeUndefined();
  },
};

/** What was typed and not started opens the form again, on a reload or another device. */
export const KeptFromBefore: Story = {
  name: "Kept from before",
  parameters: {
    queries: [
      ...caseQueries(),
      [
        keys.lists("unsent", { process_id: PROCESS_ID }),
        {
          items: [
            {
              case_id: null,
              record_id: null,
              process_id: PROCESS_ID,
              place: "intake",
              body: keptText(
                { vendor: "Sentinel Northwind", reason: "Sentinel laptops" },
                "another-tab",
              ),
              updated_at: "2026-09-26T09:00:00.000Z",
            },
          ],
          readAt: 0,
        },
      ],
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("textbox", { name: /^Vendor/ })).toHaveValue(
      "Sentinel Northwind",
    );
    await expect(canvas.getByRole("textbox", { name: "Reason for the purchase" })).toHaveValue(
      "Sentinel laptops",
    );
  },
};

let intakeClient: QueryClient | undefined;
const keptKey = keys.lists("unsent", { process_id: PROCESS_ID });
const keptRead = (body: string) => ({
  items: [
    {
      case_id: null,
      record_id: null,
      process_id: PROCESS_ID,
      place: "intake",
      body,
      updated_at: "2026-09-26T09:00:00.000Z",
    },
  ],
  readAt: Number.POSITIVE_INFINITY,
});

/**
 * The form typed in another tab while this one is being filled: nothing typed here is drawn over,
 * focus stays, and the form says it is open in another tab.
 */
export const OpenInAnotherTab: Story = {
  name: "Open in another tab",
  render: function Render(args) {
    intakeClient = useQueryClient();
    return <IntakeForm {...args} />;
  },
  play: async ({ canvas, userEvent }) => {
    const vendor = canvas.getByRole("textbox", { name: /^Vendor/ });
    await userEvent.type(vendor, "Sentinel mine");
    // Once this tab's words are saved, the other tab's arrive.
    await waitFor(() => expect(unsentSaved.length).toBeGreaterThan(0), { timeout: 3000 });
    intakeClient?.setQueryData(
      keptKey,
      keptRead(keptText({ vendor: "Sentinel theirs", reason: "Sentinel theirs" }, "another-tab")),
    );
    await expect(await canvas.findByText("This form is open in another tab.")).toBeVisible();
    await expect(vendor).toHaveValue("Sentinel mine");
    await expect(vendor).toHaveFocus();
    await expect(canvas.getByRole("textbox", { name: "Reason for the purchase" })).toHaveValue("");
  },
};

/** A form past what the server keeps says so, rather than being lost unsaid. */
export const TooLongToKeep: Story = {
  name: "Too long to keep",
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("textbox", { name: "Reason for the purchase" }));
    await userEvent.paste("x".repeat(20_001));
    await expect(await canvas.findByText("Not kept: the form is too long to keep.")).toBeVisible();
  },
};

// The form's Checks: run as it is filled, listed before the start, and holding it.

const concern = "Sentinel concern from Vendor named.";
const summary = "Sentinel before you submit: 1 thing a reviewer may send back.";
const runChecks = /POST .*\/check-runs$/;
const startCase = /POST .*\/projects\/[^/]+\/cases$/;
const dryRun = /POST .*\/cases\?dry_run=true$/;
/** The run-checks bodies a story sent, the starts, and the starts' dry runs, by body. */
const checked: Record<string, unknown>[] = [];
const starts: Record<string, unknown>[] = [];
const dried: Record<string, unknown>[] = [];
type Handler = (request: Request, body: Record<string, unknown>) => Response | Promise<Response>;
const checksAnswer =
  (runs = [checkRun(1, vendorNamed)], said = summary): Handler =>
  (_request, body) => {
    checked.push(body);
    return json(200, { items: runs, summary: said });
  };
const holding = () =>
  json(
    422,
    failure("refused", "Sentinel this cannot be submitted yet.", {
      refusal: { code: "check-held", message: "Sentinel this cannot be submitted yet." },
      checks: [heldCheck(1, vendorNamed)],
    }),
  );
/** Answers the Checks with `checks`, a start with `start`, and its dry run with `dry`. */
const withChecks =
  (checks: Handler = checksAnswer(), start: () => Response = holding, dry?: Handler) =>
  () => {
    for (const list of [checked, starts, dried]) list.length = 0;
    const confirm = () => json(200, preview("Sentinel this submits past Vendor named."));
    mockApi([
      [runChecks, checks],
      [
        dryRun,
        (request, body) => {
          dried.push(body);
          return (dry ?? confirm)(request, body);
        },
      ],
      [
        startCase,
        (_request, body) => {
          starts.push(body);
          return start();
        },
      ],
    ]);
  };
const checkedArgs = { form: "purchase-request", checks: [vendorNamed], schema: unrequired };
const vendorField = (canvas: Parameters<NonNullable<Story["play"]>>[0]["canvas"]) =>
  canvas.getByRole("textbox", { name: /^Vendor/ });

/** A concern shows under the field it is about, describing it and never announced. */
export const ConcernUnderField: Story = {
  name: "Concern under the field",
  args: checkedArgs,
  beforeEach: withChecks(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(vendorField(canvas), "TBD");
    await waitFor(() => expect(vendorField(canvas)).toHaveAccessibleDescription(concern));
    // Under the field first, then in the list above the button.
    const [note] = canvas.getAllByText(concern);
    await expect(note).toBeVisible();
    await expect(vendorField(canvas)).not.toHaveAttribute("aria-invalid");
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(note?.closest("[aria-live], [role=alert]")).toBeNull();
    // One request, after the last key, with the values as the form shapes them.
    await expect(checked).toEqual([
      {
        process_id: PROCESS_ID,
        form: "purchase-request",
        values: { vendor: "TBD", urgent: false },
      },
    ]);
  },
};

/** A spinner where the note lands once the answer has taken 300 ms; typing never waits. */
export const SpinnerWhileChecking: Story = {
  name: "Spinner while checking",
  args: checkedArgs,
  beforeEach: () => withChecks(held(checksAnswer()))(),
  play: async ({ canvas, userEvent, canvasElement }) => {
    const spinner = () => canvasElement.querySelector('[data-slot="spinner"]');
    await userEvent.type(vendorField(canvas), "TBD");
    // Nothing shows before the request, nor for its first 300 ms.
    await expect(spinner()).toBeNull();
    await waitFor(() => expect(spinner()).not.toBeNull(), { timeout: 2000 });
    // Under the field, where its note will land.
    await expect(
      vendorField(canvas).compareDocumentPosition(spinner() as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent.type(vendorField(canvas), " Ltd");
    await expect(vendorField(canvas)).toHaveValue("TBD Ltd");
    release();
    await waitFor(() => expect(spinner()).toBeNull(), { timeout: 2000 });
  },
};

/**
 * The list stands above Start case from the first answer, under the server's count, each Check's
 * name above its sentence; Start case in view asks nothing already sent, so nothing moves.
 */
export const ListWithConcerns: Story = {
  name: "List with concerns",
  args: checkedArgs,
  beforeEach: withChecks(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(vendorField(canvas), "TBD");
    const said = await canvas.findByText(summary);
    await expect(said).toHaveAttribute("aria-live", "polite");
    const item = within(canvas.getByRole("listitem"));
    await expect(item.getByText("Vendor named")).toHaveClass("text-muted-foreground");
    await expect(item.getByText(concern)).toBeVisible();
    const button = canvas.getByRole("button", start);
    const top = button.getBoundingClientRect().top;
    await userEvent.hover(button);
    await expect(checked).toHaveLength(1);
    await expect(button.getBoundingClientRect().top).toBe(top);
  },
};

/** On a phone, the list above the button the width of the form. */
export const ListOnAPhone: Story = {
  ...ListWithConcerns,
  name: "List on a phone",
  globals: { viewport: { value: "phone" } },
};

/** A refused list says so once beside it; Checks unavailable say nothing and stop. */
export const ListRefused: Story = {
  name: "List refused",
  args: checkedArgs,
  beforeEach: withChecks((_request, body) => {
    checked.push(body);
    const code = checked.length === 1 ? "checks-limited" : "checks-unavailable";
    return json(
      422,
      failure("refused", `Sentinel ${code}.`, { refusal: { code, message: `Sentinel ${code}.` } }),
    );
  }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(vendorField(canvas), "TBD");
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Sentinel checks-limited.");
    await userEvent.type(vendorField(canvas), " Ltd");
    await waitFor(() => expect(checked).toHaveLength(2), { timeout: 2000 });
    await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
    await userEvent.type(vendorField(canvas), "!");
    await settled();
    await expect(checked).toHaveLength(2);
  },
};

/** With nothing found, the server's line alone. */
export const ListWithNone: Story = {
  name: "List with none",
  args: checkedArgs,
  beforeEach: withChecks(
    checksAnswer(
      [checkRun(1, vendorNamed, { result: "clear", requester_sentence: null })],
      "Sentinel the checks found nothing.",
    ),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(vendorField(canvas), "Acme");
    await expect(await canvas.findByText("Sentinel the checks found nothing.")).toBeVisible();
    await expect(canvas.queryByRole("listitem")).toBeNull();
  },
};

/** Offline no Check runs, and the form says so beside the list. */
export const OfflineChecks: Story = {
  name: "Offline checks",
  args: checkedArgs,
  beforeEach: () => {
    withChecks()();
    return offline();
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("You are offline. Checks need a connection.")).toBeVisible();
    await userEvent.type(vendorField(canvas), "TBD");
    await settled();
    await expect(checked).toEqual([]);
  },
};

/** A held start names the refusal, then each held Check in place, its sentence, prompt, and reasons. */
export const HeldWithReasons: Story = {
  name: "Held with reasons",
  args: checkedArgs,
  beforeEach: withChecks(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", start));
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel this cannot be submitted yet.");
    const group = canvas.getByRole("group", { name: "Vendor named" });
    await expect(
      alert.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect(group).toHaveTextContent("Sentinel Vendor named holds this.");
    await expect(group).toHaveTextContent("Sentinel fix this or give a reason.");
    for (const label of ["The check is wrong", "Fixing it later", "Other"])
      await expect(canvas.getByRole("radio", { name: label })).not.toBeChecked();
    await expect(canvas.getByRole("textbox", { name: "More about the reason" })).toHaveAttribute(
      "maxlength",
      "2000",
    );
    // The list gives way to the held Checks.
    await expect(canvas.queryByText(summary)).toBeNull();
  },
};

/** On a phone, the held Check's box and its reasons within the form's width. */
export const HeldOnAPhone: Story = {
  ...HeldWithReasons,
  name: "Held on a phone",
  globals: { viewport: { value: "phone" } },
};

/** A held Check goes once the field it reads is fixed, and so do its reasons from the start. */
export const HeldThenFixed: Story = {
  name: "Held, then fixed",
  args: checkedArgs,
  beforeEach: withChecks(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(vendorField(canvas), "TBD");
    await userEvent.click(canvas.getByRole("button", start));
    const group = await canvas.findByRole("group", { name: "Vendor named" });
    await userEvent.click(within(group).getByRole("radio", { name: "Other" }));
    await userEvent.type(vendorField(canvas), " Ltd");
    await waitFor(() => expect(canvas.queryByRole("group", { name: "Vendor named" })).toBeNull());
    await userEvent.click(canvas.getByRole("button", start));
    await waitFor(() => expect(starts).toHaveLength(2));
    await expect(starts[1]).not.toHaveProperty("check_overrides");
  },
};

/** Other with no reason: the dry run names the field, which is marked and says why. */
export const OtherWithoutReason: Story = {
  name: "Other without a reason",
  args: checkedArgs,
  beforeEach: withChecks(checksAnswer(), undefined, () =>
    json(
      400,
      failure("invalid", "Sentinel a field needs changes.", {
        issues: [{ path: ["check_overrides", 0, "reason"], message: "Enter a reason." }],
      }),
    ),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", start));
    await userEvent.click(await canvas.findByRole("radio", { name: "Other" }));
    await userEvent.click(canvas.getByRole("button", start));
    const more = canvas.getByRole("textbox", { name: "More about the reason" });
    await waitFor(() => expect(more).toHaveAttribute("aria-invalid", "true"));
    await expect(more).toHaveAccessibleDescription("Enter a reason.");
    await expect(starts).toHaveLength(1);
    // Edited, the field's problem clears, as every field's does.
    await userEvent.type(more, "Soon.");
    await expect(more).not.toHaveAttribute("aria-invalid", "true");
    await expect(canvas.queryByText("Enter a reason.")).toBeNull();
  },
};

/** A start's dry run that fails says so under the button, and the press sends nothing. */
export const DryRunFailed: Story = {
  name: "Dry run failed",
  args: checkedArgs,
  beforeEach: withChecks(checksAnswer(), undefined, () =>
    json(500, failure("internal", "Sentinel something went wrong.")),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", start));
    await userEvent.click(await canvas.findByRole("radio", { name: "Fixing it later" }));
    await userEvent.click(canvas.getByRole("button", start));
    await expect(await canvas.findByText("Sentinel something went wrong.")).toBeVisible();
    await expect(starts).toHaveLength(1);
  },
};

/** With a reason, the start confirms by showing: a press before its confirmation sends nothing. */
export const OverrideConfirmation: Story = {
  name: "Override confirmation",
  args: checkedArgs,
  // The first start is held, and the next goes through; the dry run waits to be released.
  beforeEach: () =>
    withChecks(
      checksAnswer(),
      () => (starts.length === 1 ? holding() : json(201, commandResult(started))),
      held(() => json(200, preview("Sentinel this submits past Vendor named."))),
    )(),
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", start));
    await userEvent.click(await canvas.findByRole("radio", { name: "The check is wrong" }));
    await userEvent.click(canvas.getByRole("button", start));
    // Every intent asks what starting would do; the start past the held Check asks with its reason.
    await waitFor(() => expect(dried.filter((b) => b.check_overrides)).toHaveLength(1));
    await expect(starts).toHaveLength(1);
    release();
    const confirmation = await canvas.findByText("Sentinel this submits past Vendor named.");
    await expect(canvas.getByRole("button", start)).toHaveAccessibleDescription(
      confirmation.textContent ?? "",
    );
    await userEvent.click(canvas.getByRole("button", start));
    await waitFor(() => expect(args.onStarted).toHaveBeenCalled());
    await expect(starts[1]).toMatchObject({
      check_overrides: [
        { check_run_id: heldCheck(1, vendorNamed).check_run_id, reason_kind: "check_wrong" },
      ],
    });
  },
};

const stale = "Sentinel this changed after it was checked.";
/** A stale start says so in place of the list, which is asked for again; its answer clears it. */
export const Stale: Story = {
  args: checkedArgs,
  beforeEach: () => {
    const now = checksAnswer();
    const later = held(checksAnswer());
    withChecks(
      (request, body) => (checked.length === 0 ? now(request, body) : later(request, body)),
      () =>
        json(422, failure("refused", stale, { refusal: { code: "check-stale", message: stale } })),
    )();
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(vendorField(canvas), "TBD");
    await waitFor(() => expect(checked).toHaveLength(1), { timeout: 2000 });
    await userEvent.click(canvas.getByRole("button", start));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(stale);
    await expect(canvas.queryByText(summary)).toBeNull();
    release();
    await expect(await canvas.findByText(summary)).toBeVisible();
    await expect(checked).toHaveLength(2);
    await expect(canvas.queryByText(stale)).toBeNull();
  },
};
