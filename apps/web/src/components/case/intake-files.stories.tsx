import type { Check, FormSchema, ProcessDefinition } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  checkRun,
  heldCheck,
  intakeFields,
  mockApi,
  PROCESS_ID,
  PROJECT_ID,
  pageWidth,
  type Route,
  storyCase,
} from "@/testing/stories";
import { dropFiles, type FakeUpload, fakeUploads, pdf } from "@/testing/uploads";
import { IntakeForm } from "./intake-form";

// A new case's form with its files (wave 7; docs/interaction-standard.md, IN-1, EF-3, EF-5): the
// whole form takes a drop, a paste, or Choose files; each file uploads as it lands, its chip named
// from it with its type applied, proposed, or asked; a value a file holds is offered under the
// field it compares, never filled; and one Submit sends the start, the files, and the submit.

/** The purchase request as the template ships it, in slice 2: the quote asked for, Why typed. */
const definition: ProcessDefinition = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [
    {
      id: "documents",
      name: "Quote",
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { role: "Requester" },
      requires: { documents: [{ type: "quote" }, { type: "justification", min: 0 }] },
    },
  ],
  stages: [],
  milestones: [],
  documentTypes: [
    {
      type: "quote",
      checks: [
        {
          id: "quote-amount",
          name: "Quoted amount",
          question: "What total does the quote ask for?",
          answer: { type: "value", of: "amount", compare: { op: "=", with: { field: "amount" } } },
          reads: [{ document: "quote" }],
          setting: "advise",
        },
      ],
    },
  ],
};
const schema: FormSchema = {
  schemaVersion: 1,
  fields: [
    { slug: "item", label: "Item", type: "text", required: true, attribute: "item" },
    // Not required here, so a story that names only the item sends it; a required field left
    // empty is refused in the browser before anything is sent (owner, 24 October).
    { ...intakeFields.amount, required: false },
    { ...intakeFields.vendor, required: false },
    { ...intakeFields.reason, required: false },
  ],
};

const FILE = "0190a000-0000-7000-8000-00000000f001";
const RUN = "0190a000-0000-7000-8000-00000000c0de";
const accepts = [
  { slug: "quote", name: "Quote", missing: true },
  { slug: "justification", name: "Justification", missing: false },
];
const amountCheck = definition.documentTypes?.[0]?.checks[0] as Check;
const amountRun = checkRun(1, amountCheck, {
  id: RUN,
  attached_to: "document_type",
  moment: "upload",
  result: "clear",
  requester_sentence: null,
  reviewer_sentences: [],
});

/** What `run-checks` answers for the form's files: each file's type, the types, and the offers. */
const read = (
  type: { slug: string; source: string; check_run_id: string | null } | null,
  offers: unknown[] = [],
) =>
  json(200, {
    items: offers.length ? [amountRun] : [],
    summary: "",
    files: [{ file_id: FILE, type, sentence: null }],
    accepts,
    offers,
  });
const offer = {
  field: "amount",
  value: { amount: "1050.00", currency: "USD" },
  sentence: "The quote says 1,050.00 USD.",
  check_run_id: RUN,
  file_id: FILE,
  differs: false,
};

let sent: Record<string, unknown> | undefined;
const answering =
  (handlers: Route[], upload: (request: FakeUpload) => void = (r) => r.finish()) =>
  () => {
    sent = undefined;
    mockApi([
      ...handlers,
      [
        /POST .*\/uploads$/,
        () =>
          json(201, {
            file_id: FILE,
            upload: {
              url: "/storage/org/file?sig=x",
              method: "PUT",
              headers: { "Content-Type": "application/pdf" },
              expires_at: "2026-09-28T10:15:00.000Z",
            },
          }),
      ],
      [
        /POST .*\/uploads\/[^/]+\/read$/,
        () => json(200, { file_id: FILE, size_bytes: 8, has_text: true }),
      ],
      [
        /POST .*\/projects\/[^/]+\/cases$/,
        (_request, body) => {
          sent = body;
          return json(201, {
            ...commandResult(storyCase()),
            sent: "Sent to Rowan Reviewer for Budget review.",
          });
        },
      ],
    ]);
    fakeUploads(upload);
  };

const meta = {
  title: "Case/New case's files",
  component: IntakeForm,
  parameters: { queries: caseQueries() },
  args: {
    project: { id: PROJECT_ID },
    processId: PROCESS_ID,
    schema,
    definition,
    form: "purchase-request",
    onStarted: fn(async () => {}),
  },
  beforeEach: answering([
    [
      /POST .*\/check-runs$/,
      () => read({ slug: "quote", source: "only_type", check_run_id: null }, [offer]),
    ],
  ]),
  decorators: [pageWidth],
} satisfies Meta<typeof IntakeForm>;
export default meta;
type Story = StoryObj<typeof meta>;

const drop = (form: HTMLElement, files: File[]) =>
  dropFiles(form.querySelector("[data-over], form > div") ?? form, files);
const surface = (canvasElement: HTMLElement) =>
  canvasElement.querySelector("form > div") as HTMLElement;

/**
 * Empty: Choose files with its limits, Submit request, and no field asking what a file is. A drag
 * of files over the form outlines it.
 */
export const Empty: Story = {
  play: async ({ canvas, canvasElement }) => {
    expect(canvas.getByRole("button", { name: "Choose files" })).toBeVisible();
    // Said in view under the files, and to a screen reader on Choose files in the footer.
    expect(
      canvas
        .getAllByText(/Drop or paste files here\. Up to 64 MB each, 20 files, 256 MB in all\./)
        .filter((e) => !e.classList.contains("sr-only")),
    ).toHaveLength(1);
    expect(canvas.getByRole("button", { name: "Choose files" })).toHaveAccessibleDescription(
      /^Drop or paste files here\./,
    );
    expect(canvas.getByRole("button", { name: "Submit request" })).toBeVisible();
    expect(canvas.queryByRole("combobox", { name: /What is it/ })).toBeNull();
    const data = new DataTransfer();
    data.items.add(pdf("quote.pdf"));
    surface(canvasElement).dispatchEvent(
      new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data }),
    );
    await waitFor(() => expect(surface(canvasElement)).toHaveAttribute("data-over"));
  },
};

/** While a file uploads, its chip says so and Submit waits, saying why (CP-4). */
export const Uploading: Story = {
  beforeEach: answering([], () => {}),
  play: async ({ canvas, canvasElement }) => {
    drop(surface(canvasElement), [pdf("quote.pdf")]);
    await canvas.findByText("Waiting for 1 file.");
    expect(canvas.getByRole("button", { name: "Submit request" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(canvas.getByText("Uploading")).toBeVisible();
  },
};

/** An upload that stopped says so at its chip, with Try again. */
export const FailedFile: Story = {
  beforeEach: answering([], (r) => r.fail()),
  play: async ({ canvas, canvasElement }) => {
    drop(surface(canvasElement), [pdf("quote.pdf")]);
    await canvas.findByText("The upload stopped. Check your connection, then try again.");
    expect(canvas.getByRole("button", { name: "Try again" })).toBeVisible();
  },
};

/**
 * The one file is the quote by rule, and its total is offered under Amount, never filled: Use
 * takes it, and the start sends the file, the submit, and where Amount came from.
 */
export const OfferedValue: Story = {
  play: async ({ canvas, canvasElement, userEvent, args }) => {
    drop(surface(canvasElement), [pdf("scan.pdf")]);
    const use = await canvas.findByRole("button", { name: /^Use what the file says/ });
    expect(canvas.getByText("The quote says 1,050.00 USD")).toBeVisible();
    expect(canvas.getByRole("textbox", { name: /^Amount/ })).toHaveValue("");
    // Typed by elimination among two types, so a guess, said as one (EF-5), and confirmed.
    expect(canvas.getByRole("button", { name: "Quote? Type of scan.pdf" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Confirm scan.pdf is Quote" }));
    await userEvent.click(use);
    await waitFor(() =>
      expect(canvas.getByRole("textbox", { name: /^Amount/ })).toHaveValue("1,050.00"),
    );
    expect(canvas.queryByRole("button", { name: /^Use what the file says/ })).toBeNull();
    await userEvent.type(canvas.getByRole("textbox", { name: "Item" }), "Desks");
    await userEvent.type(canvas.getByRole("textbox", { name: /^Vendor/ }), "Northwind");
    await userEvent.type(
      canvas.getByRole("textbox", { name: /^Reason for the purchase/ }),
      "None left.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Submit request" }));
    await waitFor(() => expect(args.onStarted).toHaveBeenCalled());
    expect(sent).toMatchObject({
      submit: true,
      files: [
        {
          file_id: FILE,
          original_name: "scan.pdf",
          document_type_slug: "quote",
          type_source: "only_type",
        },
      ],
      intake_sources: { amount: { check_run_id: RUN } },
    });
  },
};

/**
 * A Check's proposal shows as a guess ("Quote?"), muted, and never binds unconfirmed: Submit asks
 * for the file's type at the files, naming it, and sends nothing; Confirm, one press, makes it the
 * type the start binds, as the Check proposed it (clarity review, minor 9).
 */
export const Proposed: Story = {
  beforeEach: answering([
    [/POST .*\/check-runs$/, () => read({ slug: "quote", source: "check", check_run_id: RUN })],
  ]),
  play: async ({ canvas, canvasElement, userEvent, args }) => {
    drop(surface(canvasElement), [pdf("scan.pdf")]);
    await canvas.findByRole("button", { name: "Quote? Type of scan.pdf" });
    await userEvent.type(canvas.getByRole("textbox", { name: "Item" }), "Desks");
    await userEvent.click(canvas.getByRole("button", { name: "Submit request" }));
    const files = within(canvas.getByRole("region", { name: "Files" }));
    const ask = files.getByRole("alert");
    await waitFor(() =>
      expect(ask).toHaveTextContent("Say what scan.pdf is: confirm Quote, or choose its type."),
    );
    await waitFor(() => expect(ask).toHaveFocus());
    expect(sent).toBeUndefined();
    await userEvent.click(files.getByRole("button", { name: "Confirm scan.pdf is Quote" }));
    await canvas.findByRole("button", { name: "Quote Type of scan.pdf" });
    expect(ask).toBeEmptyDOMElement();
    await userEvent.click(canvas.getByRole("button", { name: "Submit request" }));
    await waitFor(() => expect(args.onStarted).toHaveBeenCalled());
    expect(sent).toMatchObject({
      files: [{ document_type_slug: "quote", type_source: "check", check_run_id: RUN }],
    });
  },
};

/**
 * The rule's type said as known only where nothing else could be meant: a file whose name names the
 * missing type is the quote; one whose name names nothing is only guessed to be ("Quote?").
 */
export const KnownAndGuessed: Story = {
  beforeEach: answering([
    [
      /POST .*\/check-runs$/,
      () => read({ slug: "quote", source: "only_type", check_run_id: null }),
    ],
  ]),
  play: async ({ canvas, canvasElement }) => {
    drop(surface(canvasElement), [pdf("northwind-quote.pdf")]);
    await canvas.findByRole("button", { name: "Quote Type of northwind-quote.pdf" });
  },
};

/** No rule, name, or sure Check: the chip asks, and a choice in its menu is the person's. */
export const Asked: Story = {
  beforeEach: answering([[/POST .*\/check-runs$/, () => read(null)]]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    drop(surface(canvasElement), [pdf("scan.pdf")]);
    const ask = await canvas.findByRole("button", { name: "What is this? Type of scan.pdf" });
    await userEvent.click(ask);
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Justification" }),
    );
    await canvas.findByRole("button", { name: "Justification Type of scan.pdf" });
    // The menu gone, its focus guards with it.
    await waitFor(() => expect(within(document.body).queryByRole("menu")).toBeNull());
  },
};

type Played = Parameters<NonNullable<Story["play"]>>[0];
/** A scan dropped and guessed a quote, confirmed, the item named, and Submit request pressed. */
async function submitWithScan(
  canvas: Played["canvas"],
  canvasElement: HTMLElement,
  userEvent: Played["userEvent"],
) {
  drop(surface(canvasElement), [pdf("scan.pdf")]);
  await canvas.findByRole("button", { name: "Quote? Type of scan.pdf" });
  await userEvent.click(canvas.getByRole("button", { name: "Confirm scan.pdf is Quote" }));
  await userEvent.type(canvas.getByRole("textbox", { name: "Item" }), "Desks");
  await userEvent.click(canvas.getByRole("button", { name: "Submit request" }));
}

/** A Check that holds the submit shows "Fix this, or give a reason" in the form; nothing was made. */
export const HeldCheck: Story = {
  beforeEach: answering([
    [
      /POST .*\/check-runs$/,
      () => read({ slug: "quote", source: "only_type", check_run_id: null }),
    ],
    [
      /POST .*\/projects\/[^/]+\/cases$/,
      () =>
        json(
          422,
          failure("refused", "This cannot be submitted yet. 1 check needs a fix or a reason.", {
            refusal: {
              code: "check-held",
              message: "This cannot be submitted yet. 1 check needs a fix or a reason.",
            },
            checks: [
              heldCheck(1, {
                id: "vendor-on-quote",
                name: "Vendor on quote",
                question: "Is the quote from the vendor the request names?",
                answer: { type: "yes_no" },
                reads: [{ document: "quote" }],
                setting: "require",
              }),
            ],
          }),
        ),
    ],
  ]),
  play: async ({ canvas, canvasElement, userEvent, args }) => {
    await submitWithScan(canvas, canvasElement, userEvent);
    await canvas.findByRole("radio", { name: "The check is wrong" });
    expect(args.onStarted).not.toHaveBeenCalled();
  },
};

/** A refusal of a file is said above the button, the form and its files kept. */
export const RefusedAtFiles: Story = {
  beforeEach: answering([
    [
      /POST .*\/check-runs$/,
      () => read({ slug: "quote", source: "only_type", check_run_id: null }),
    ],
    [
      /POST .*\/projects\/[^/]+\/cases$/,
      () =>
        json(
          422,
          failure("refused", "That upload was not found. Start the upload again.", {
            refusal: {
              code: "upload-missing",
              message: "That upload was not found. Start the upload again.",
            },
          }),
        ),
    ],
  ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await submitWithScan(canvas, canvasElement, userEvent);
    await canvas.findByText("That upload was not found. Start the upload again.");
    expect(canvas.getByRole("list", { name: "Files" })).toBeVisible();
  },
};

const missingQuote = () =>
  json(
    422,
    failure("refused", "Quote is not ready for Submit. The quote is missing.", {
      refusal: {
        code: "evidence-missing",
        message: "Quote is not ready for Submit. The quote is missing.",
        ask: "Add the quote.",
      },
    }),
  );

/**
 * Submitted with no quote: what to do is said at the files, in the person's words, never the
 * step's "not ready for Submit" under the fields (clarity critique, requester).
 */
export const MissingQuote: Story = {
  beforeEach: answering([
    [/\?dry_run=true$/, missingQuote],
    [/POST .*\/projects\/[^/]+\/cases$/, missingQuote],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Item" }), "Desks");
    await userEvent.click(canvas.getByRole("button", { name: "Submit request" }));
    const files = within(canvas.getByRole("region", { name: "Files" }));
    await expect(await files.findByRole("alert")).toHaveTextContent("Add the quote.");
    expect(canvas.queryByText(/is not ready for Submit/)).toBeNull();
  },
};

/** In a dialog, Create more keeps the form open after a start, empties it, and says whom it went to. */
export const CreateMore: Story = {
  args: { offersCreateMore: true },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("checkbox", { name: "Create more" }));
    await userEvent.type(canvas.getByRole("textbox", { name: "Item" }), "Desks");
    await userEvent.click(canvas.getByRole("button", { name: "Submit request" }));
    await canvas.findByText("Sent to Rowan Reviewer for Budget review.");
    expect(args.onStarted).not.toHaveBeenCalled();
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Item" })).toHaveValue(""));
    expect(canvas.getByRole("textbox", { name: "Item" })).toHaveFocus();
  },
};
