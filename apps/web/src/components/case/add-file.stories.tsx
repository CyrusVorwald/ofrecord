import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, waitFor } from "storybook/test";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  mockApi,
  never,
  offline,
  type Route,
  requirementOf,
  storyCase,
} from "@/testing/stories";
import { FakeUpload, fakeUploads } from "@/testing/uploads";
import { AddFile } from "./add-file";

const justification = {
  slug: "justification",
  name: "Justification",
  missing: true,
  returned: false,
  replaces: null,
};
const quoteType = { slug: "quote", name: "Quote", missing: false, returned: false, replaces: null };
const accepts = [justification, quoteType];
const detail = storyCase({
  evaluation: { actions: [{ command: "add-evidence", requirementId: "documents" }] },
});
const documents = requirementOf(detail, "documents", {
  status: "open",
  evidence: {
    needs: [],
    missing: ["Sentinel the justification is missing."],
    stale: [],
    superseded: [],
    accepts,
  },
});

const reserved = () =>
  json(201, {
    file_id: "0190a000-0000-7000-8000-00000000f001",
    upload: {
      url: "/storage/org/file?sig=x",
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
      expires_at: "2026-09-28T10:15:00.000Z",
    },
  });

/** The API and the upload for one story, which Storybook restores before the next. */
const answering =
  (handlers: Route[], upload: (request: FakeUpload) => void = (r) => r.finish()) =>
  () => {
    mockApi(handlers);
    fakeUploads(upload);
  };

const quote = new File(["%PDF-1.7"], "northwind-quote.pdf", { type: "application/pdf" });

const meta = {
  title: "Case/Add a file",
  component: AddFile,
  parameters: { queries: caseQueries() },
  args: { detail, requirement: documents, leads: true, onAdded: fn() },
  beforeEach: answering([[/POST .*\/uploads$/, reserved]]),
  decorators: [
    (Story) => (
      <div className="max-w-md p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AddFile>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Chooses the file as the picker would. */
async function choose(
  canvasElement: HTMLElement,
  userEvent: { upload: (e: HTMLElement, f: File) => Promise<void> },
  file = quote,
) {
  const input = canvasElement.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("No file input.");
  await userEvent.upload(input, file);
}

/** The bodies `add-evidence` was sent in one story. */
const sentBodies: Record<string, unknown>[] = [];
const recorded = answering([
  [/POST .*\/uploads$/, reserved],
  [
    /POST .*\/add-evidence$/,
    (_request, body) => {
      sentBodies.push(body);
      return json(200, commandResult(detail));
    },
  ],
]);
const recording = () => {
  sentBodies.length = 0;
  return recorded();
};

/**
 * The types the requirement accepts, the missing first and chosen. One button chooses the file,
 * saying the limit, and then adds it; the name starts as the file's own.
 */
export const SeveralTypes: Story = {
  name: "Several types",
  play: async ({ canvas, canvasElement, userEvent }) => {
    const type = canvas.getByRole("combobox", { name: "What is it?" });
    await expect(type).toHaveValue("justification");
    await expect([...(type as HTMLSelectElement).options].map((o) => o.text)).toEqual([
      "Justification",
      "Quote",
    ]);
    await expect(canvas.getByRole("button", { name: "Choose file" })).toHaveAccessibleDescription(
      "Up to 64 MB.",
    );
    await expect(canvas.queryByRole("textbox")).toBeNull();
    await choose(canvasElement, userEvent);
    await expect(canvas.getByRole("button", { name: "Add file" })).toHaveAccessibleDescription(
      "northwind-quote.pdf",
    );
    await expect(canvas.getByRole("button", { name: "Choose another file" })).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "Name" })).toHaveValue("northwind-quote.pdf");
    await expect(canvas.queryByRole("button", { name: "Choose file" })).toBeNull();
  },
};

/** Once a file is chosen, its type stays as it was though a live update reorders the types. */
export const TypeKept: Story = {
  name: "Type kept",
  render: function Render(args) {
    const [requirement, setRequirement] = useState(args.requirement);
    const reordered = {
      ...requirement.evidence,
      accepts: [{ ...quoteType, missing: true }, justification],
    };
    return (
      <>
        <AddFile {...args} requirement={requirement} />
        <button
          type="button"
          onClick={() => setRequirement({ ...requirement, evidence: reordered })}
        >
          Sentinel live update
        </button>
      </>
    );
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Sentinel live update" }));
    await expect(canvas.getByRole("combobox", { name: "What is it?" })).toHaveValue(
      "justification",
    );
  },
};

/**
 * A fixed type the requirement no longer accepts falls to the first it does, shown and sent alike,
 * and the file stays chosen.
 */
export const TypeGone: Story = {
  name: "Type gone",
  beforeEach: recording,
  render: function Render(args) {
    const [requirement, setRequirement] = useState(args.requirement);
    const narrowed = { ...requirement.evidence, accepts: [{ ...quoteType, missing: true }] };
    return (
      <>
        <AddFile {...args} requirement={requirement} />
        <button
          type="button"
          onClick={() => setRequirement({ ...requirement, evidence: narrowed })}
        >
          Sentinel live update
        </button>
      </>
    );
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Sentinel live update" }));
    await expect(canvas.getByText("Quote")).toBeVisible();
    await expect(canvas.getByText("northwind-quote.pdf")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    await waitFor(() =>
      expect(sentBodies).toEqual([expect.objectContaining({ document_type_slug: "quote" })]),
    );
  },
};

/**
 * A condition counts evidence and names no type, so the requirement accepts each type its process
 * asks for, and the file goes as the type chosen.
 */
export const OnACondition: Story = {
  name: "On a condition",
  beforeEach: recording,
  args: {
    requirement: requirementOf(detail, "documents", {
      status: "open",
      origin: "condition",
      evidence: {
        needs: ["at least 1 piece of evidence"],
        missing: ["1 more piece of evidence is missing."],
        stale: [],
        superseded: [],
        accepts: [
          {
            slug: "financial-report",
            name: "Financial report",
            missing: true,
            returned: false,
            replaces: null,
          },
          {
            slug: "performance-report",
            name: "Performance report",
            missing: true,
            returned: false,
            replaces: null,
          },
        ],
      },
    }),
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "What is it?" }),
      "performance-report",
    );
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    await waitFor(() =>
      expect(sentBodies).toEqual([
        expect.objectContaining({ document_type_slug: "performance-report" }),
      ]),
    );
  },
};

/** Another file chosen after a name is typed keeps the typed name. */
export const NameKept: Story = {
  name: "Name kept",
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    const name = canvas.getByRole("textbox", { name: "Name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Sentinel typed name");
    await choose(
      canvasElement,
      userEvent,
      new File(["%PDF-1.7"], "other.pdf", { type: "application/pdf" }),
    );
    await expect(canvas.getByText("other.pdf")).toBeVisible();
    await expect(name).toHaveValue("Sentinel typed name");
  },
};

/**
 * A file named with a tab and 300 characters is offered under its name as the server stores it,
 * and sent under its own.
 */
export const OddName: Story = {
  name: "Odd name",
  beforeEach: recording,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const own = `quote\t${"q".repeat(300)}.pdf`;
    await choose(
      canvasElement,
      userEvent,
      new File(["%PDF-1.7"], own, { type: "application/pdf" }),
    );
    const offered = `quote${"q".repeat(246)}.pdf`;
    await expect(canvas.getByRole("textbox", { name: "Name" })).toHaveValue(offered);
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    await waitFor(() =>
      expect(sentBodies).toEqual([expect.objectContaining({ original_name: own, name: offered })]),
    );
  },
};

/** The server's problem with the name shows at Name, and nowhere else. */
export const NameRefused: Story = {
  name: "Name refused",
  beforeEach: answering([
    [/POST .*\/uploads$/, reserved],
    [
      /POST .*\/add-evidence$/,
      () =>
        json(
          400,
          failure("invalid", "The request is not valid.", {
            issues: [{ path: ["name"], message: "Sentinel a shorter name." }],
          }),
        ),
    ],
  ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    const name = canvas.getByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveAccessibleDescription("Sentinel a shorter name."));
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(canvas.queryByText("The request is not valid.")).toBeNull();
  },
};

/** One type is said, not chosen. */
export const OneType: Story = {
  name: "One type",
  args: {
    requirement: {
      ...documents,
      evidence: { ...documents.evidence, accepts: [{ ...quoteType, missing: true }] },
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("combobox")).toBeNull();
    await expect(canvas.getByText("Quote")).toBeVisible();
  },
};

/** A type that would replace a document says so in the server's words, and takes no name. */
export const Replacing: Story = {
  args: {
    requirement: {
      ...documents,
      evidence: {
        ...documents.evidence,
        accepts: [
          justification,
          {
            ...quoteType,
            replaces: {
              id: "d1",
              name: "Desk quote",
              sentence: "Sentinel it replaces Desk quote.",
            },
          },
        ],
      },
    },
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvas.queryByText("Sentinel it replaces Desk quote.")).toBeNull();
    const type = canvas.getByRole("combobox", { name: "What is it?" });
    await userEvent.selectOptions(type, "quote");
    await expect(type).toHaveAccessibleDescription("Sentinel it replaces Desk quote.");
    await choose(canvasElement, userEvent);
    await expect(canvas.queryByRole("textbox", { name: "Name" })).toBeNull();
  },
};

/**
 * While the bytes go, the bar says how much has gone, after the delay a pending indicator waits,
 * with Cancel; the button is not the command's, and nothing can change under the upload.
 */
export const Uploading: Story = {
  beforeEach: answering([[/POST .*\/uploads$/, reserved]], (r) => r.progress(0.4)),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    await expect(canvas.queryByRole("progressbar")).toBeNull();
    const progress = await canvas.findByRole("progressbar", { name: "Uploading" });
    await waitFor(() => expect(progress).toHaveAttribute("aria-valuenow", "40"));
    await expect(progress).toHaveAttribute("aria-valuetext", "40%");
    const button = canvas.getByRole("button", { name: "Add file" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).not.toHaveAttribute("aria-busy");
    await expect(canvas.getByRole("combobox", { name: "What is it?" })).toBeDisabled();
    await expect(canvas.getByRole("textbox", { name: "Name" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeVisible();
  },
};

/** Cancelled, the upload stops with nothing to report, the file stays chosen, and focus stays. */
export const Cancelled: Story = {
  beforeEach: answering([[/POST .*\/uploads$/, reserved]], (r) => r.progress(0.4)),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Cancel" }));
    await expect(canvas.queryByRole("progressbar")).toBeNull();
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Add file" })).toHaveFocus();
    await expect(canvas.getByText("northwind-quote.pdf")).toBeVisible();
  },
};

/** Once uploaded, the command is pending until the server answers, and cannot be cancelled. */
export const Adding: Story = {
  beforeEach: answering([
    [/POST .*\/uploads$/, reserved],
    [/POST .*\/add-evidence$/, never],
  ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    await expect(await canvas.findByRole("button", { name: "Sending" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await expect(canvas.queryByRole("button", { name: "Cancel" })).toBeNull();
  },
};

/** An upload that stopped says so, and the button starts it again from the reservation. */
export const UploadFailed: Story = {
  name: "Upload failed",
  beforeEach: answering([[/POST .*\/uploads$/, reserved]], (r) => r.fail()),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "The upload stopped. Check your connection, then try again.",
    );
    await expect(canvas.queryByRole("button", { name: "Add file" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(FakeUpload.sent).toHaveLength(2));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("The upload stopped.");
  },
};

/** The server's refusal of the size, at the file. */
export const TooLarge: Story = {
  name: "Too large",
  beforeEach: answering([
    [
      /POST .*\/uploads$/,
      () =>
        json(
          400,
          failure("invalid", "Sentinel choose a smaller file.", {
            issues: [{ path: ["size_bytes"], message: "Sentinel choose a smaller file." }],
          }),
        ),
    ],
  ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    const another = canvas.getByRole("button", { name: "Choose another file" });
    await waitFor(() =>
      expect(another).toHaveAccessibleDescription("Sentinel choose a smaller file."),
    );
    await expect(canvas.queryByRole("button", { name: "Try again" })).toBeNull();
  },
};

/** A refusal keeps the file, so another type can be chosen and sent. */
export const Refused: Story = {
  beforeEach: answering([
    [/POST .*\/uploads$/, reserved],
    [
      /POST .*\/add-evidence$/,
      () =>
        json(
          422,
          failure("refused", "Sentinel it does not ask for that.", {
            refusal: { code: "type-not-needed", message: "Sentinel it does not ask for that." },
          }),
        ),
    ],
  ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Sentinel it does not ask for that.",
    );
    await expect(canvas.getByText("northwind-quote.pdf")).toBeVisible();
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "What is it?" }), "quote");
    await expect(canvas.getByRole("button", { name: "Add file" })).toBeEnabled();
  },
};

/** Whether the server has answered Session ended's command. */
let answered = false;
/** A session that ended is the shell's to say, so the section adds no second alert. */
export const SessionEnded: Story = {
  name: "Session ended",
  beforeEach: () => {
    answered = false;
    return answering([
      [/POST .*\/uploads$/, reserved],
      [
        /POST .*\/add-evidence$/,
        () => {
          answered = true;
          return json(401, failure("not_signed_in", "Sentinel sign in.", {}));
        },
      ],
    ])();
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    await waitFor(() => expect(answered).toBe(true));
    await waitFor(() => expect(canvas.getByRole("button", { name: "Add file" })).toBeEnabled());
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** Offline, the button is disabled and says why. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    const button = canvas.getByRole("button", { name: "Choose file" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(
      "Up to 64 MB. You are offline. Adding a file needs a connection.",
    );
  },
};

/** Added: the answer goes to the page, and the form is empty again. */
export const Done: Story = {
  beforeEach: answering([
    [/POST .*\/uploads$/, reserved],
    [/POST .*\/add-evidence$/, () => json(200, commandResult(detail))],
  ]),
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    await choose(canvasElement, userEvent);
    await userEvent.type(canvas.getByRole("textbox", { name: "Name" }), " Q");
    await userEvent.click(canvas.getByRole("button", { name: "Add file" }));
    await waitFor(() => expect(args.onAdded).toHaveBeenCalledOnce());
    await expect(await canvas.findByRole("button", { name: "Choose file" })).toBeVisible();
    await expect(canvas.queryByRole("textbox", { name: "Name" })).toBeNull();
  },
};

/** A file dropped on the form is chosen as one picked, the form outlined while it is over it. */
export const Dropped: Story = {
  play: async ({ canvas, canvasElement }) => {
    const form = canvasElement.querySelector("form") as HTMLFormElement;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["x"], "quote.pdf", { type: "application/pdf" }));
    form.dispatchEvent(
      new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }),
    );
    await waitFor(() => expect(form).toHaveAttribute("data-over"));
    form.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    await expect(await canvas.findByRole("textbox", { name: "Name" })).toHaveValue("quote.pdf");
    await expect(form).not.toHaveAttribute("data-over");
  },
};
