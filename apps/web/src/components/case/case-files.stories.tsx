import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { commandResult, failure, json } from "@/testing/fixtures";
import { caseQueries, mockApi, type Route, requirementOf, storyCase } from "@/testing/stories";
import { dropFiles as drop, type FakeUpload, fakeUploads, pdf } from "@/testing/uploads";
import { CaseFilesSection, forgetWaitingFiles, useCaseFiles } from "./case-files";
import { useFileTarget } from "./file-drop";

// The case page's files (wave 7, IN-1, EF-1, EF-5): dropped anywhere on the requirement's detail,
// pasted, or chosen several at once; each uploads, takes its type by the rule or asks, and is
// added as its own command, never shown as added before the server answers.

const quote = (missing: boolean, replaces = false) => ({
  slug: "quote",
  name: "Quote",
  missing,
  returned: false,
  replaces: replaces
    ? {
        id: "0190a000-0000-7000-8000-00000000d001",
        name: "Desk quote",
        sentence: "Any quote added becomes a new version of Desk quote.",
      }
    : null,
});
const justification = {
  slug: "justification",
  name: "Justification",
  missing: false,
  returned: false,
  replaces: null,
};
const detail = storyCase({
  evaluation: { actions: [{ command: "add-evidence", requirementId: "documents" }] },
});
const withAccepts = (accepts: RequirementEvaluation["evidence"]["accepts"]) =>
  requirementOf(detail, "documents", {
    status: "open",
    evidence: { needs: [], missing: [], stale: [], superseded: [], accepts },
  });

let n = 0;
const reserved = () => {
  n += 1;
  return json(201, {
    file_id: `0190a000-0000-7000-8000-00000000f00${n}`,
    upload: {
      url: `/storage/org/file-${n}?sig=x`,
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
      expires_at: "2026-09-28T10:15:00.000Z",
    },
  });
};
const added: Record<string, unknown>[] = [];
const answering =
  (handlers: Route[] = [], upload: (request: FakeUpload) => void = (r) => r.finish()) =>
  () => {
    n = 0;
    added.length = 0;
    forgetWaitingFiles();
    mockApi([
      ...handlers,
      [/POST .*\/uploads$/, reserved],
      [
        /POST .*\/add-evidence$/,
        (_request, body) => {
          added.push(body);
          return json(200, commandResult(detail));
        },
      ],
    ]);
    fakeUploads(upload);
  };

/** A requirement's detail as the case page draws it for its files: the drop surface and the section. */
function Detail({
  requirement,
  onAdded,
}: {
  requirement: RequirementEvaluation;
  onAdded: (result: CaseDetail) => void;
}) {
  const files = useCaseFiles({ detail, requirement, onAdded });
  const target = useFileTarget(files.add);
  return (
    <section aria-label="Quote" {...target.props} className="p-4">
      <p>Quote</p>
      <CaseFilesSection files={files} leads />
    </section>
  );
}

const meta = {
  title: "Case/Add files",
  component: Detail,
  parameters: { queries: caseQueries() },
  args: { requirement: withAccepts([quote(true), justification]), onAdded: fn() },
  beforeEach: answering(),
  decorators: [
    (Story) => (
      <div className="max-w-md">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Detail>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * One file dropped while one type is missing: the rule types it, it uploads and is added at once,
 * one command, with no question, no Name field, and no Add file press.
 */
export const DroppedOnTheDetail: Story = {
  play: async ({ canvas, canvasElement, args }) => {
    const surface = canvasElement.querySelector("section") as HTMLElement;
    drop(surface, [pdf("scan.pdf")]);
    await waitFor(() => expect(args.onAdded).toHaveBeenCalledTimes(1));
    expect(added).toEqual([
      expect.objectContaining({
        document_type_slug: "quote",
        type_source: "only_type",
        original_name: "scan.pdf",
      }),
    ]);
    expect(canvas.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(canvas.queryByRole("button", { name: /Add file/ })).toBeNull();
  },
};

/** Choose files takes several at once, and the chooser's input says so (`multiple`). */
export const ChoosesSeveral: Story = {
  args: { requirement: withAccepts([quote(false), justification]) },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const input = canvasElement.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input?.multiple).toBe(true);
    await userEvent.upload(input as HTMLInputElement, [pdf("a.pdf"), pdf("b.pdf")]);
    // Neither file's type can be read: each asks, and nothing is added until it is chosen.
    const files = await canvas.findByRole("list", { name: "Files being added" });
    await waitFor(() =>
      expect(within(files).getAllByRole("button", { name: /What is this\? Type of/ })).toHaveLength(
        2,
      ),
    );
    expect(added).toEqual([]);
    await userEvent.click(
      within(files).getAllByRole("button", { name: /What is this\?/ })[0] as HTMLElement,
    );
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Justification" }),
    );
    await waitFor(() =>
      expect(added).toEqual([
        expect.objectContaining({ document_type_slug: "justification", type_source: "person" }),
      ]),
    );
    // The menu gone, its focus guards with it.
    await waitFor(() => expect(within(document.body).queryByRole("menu")).toBeNull());
  },
};

/** A name that names a type proposes it, shown as a guess ("Quote?"), waiting for the person. */
export const ProposedByItsName: Story = {
  args: { requirement: withAccepts([quote(false), justification]) },
  play: async ({ canvas, canvasElement }) => {
    drop(canvasElement.querySelector("section") as HTMLElement, [
      pdf("Northwind quote Q-1022.pdf"),
    ]);
    await canvas.findByRole("button", { name: "Quote? Type of Northwind quote Q-1022.pdf" });
    expect(added).toEqual([]);
  },
};

/** A file that would replace a document already here asks first: Replace, or Add as new. */
export const AsksBeforeReplacing: Story = {
  args: { requirement: withAccepts([quote(false, true)]) },
  play: async ({ canvas, canvasElement, userEvent }) => {
    drop(canvasElement.querySelector("section") as HTMLElement, [pdf("new-quote.pdf")]);
    await canvas.findByText("Any quote added becomes a new version of Desk quote.");
    expect(added).toEqual([]);
    await userEvent.click(canvas.getByRole("button", { name: "Add as new" }));
    await waitFor(() =>
      expect(added).toEqual([
        expect.objectContaining({ as_new: true, document_type_slug: "quote" }),
      ]),
    );
  },
};

/** While a file is added, its chip says Adding, never added before the server answers (FB-2). */
export const Adding: Story = {
  beforeEach: answering([[/POST .*\/add-evidence$/, () => new Promise<Response>(() => {})]]),
  play: async ({ canvas, canvasElement }) => {
    drop(canvasElement.querySelector("section") as HTMLElement, [pdf("scan.pdf")]);
    await canvas.findByText("Adding");
  },
};

/** An upload that stopped says so at its chip, with Try again, which reserves a new link. */
export const UploadStopped: Story = {
  beforeEach: answering([], (r) => r.fail()),
  play: async ({ canvas, canvasElement }) => {
    drop(canvasElement.querySelector("section") as HTMLElement, [pdf("scan.pdf")]);
    await canvas.findByText("The upload stopped. Check your connection, then try again.");
    expect(canvas.getByRole("button", { name: "Try again" })).toBeVisible();
  },
};

/** A refused file says the server's sentence at its chip; nothing was added. */
export const Refused: Story = {
  beforeEach: answering([
    [
      /POST .*\/add-evidence$/,
      () =>
        json(
          422,
          failure("refused", "Quote asks for no budget.", {
            refusal: {
              code: "type-not-needed",
              message: "Quote asks for no budget.",
            },
          }),
        ),
    ],
  ]),
  play: async ({ canvas, canvasElement, args }) => {
    drop(canvasElement.querySelector("section") as HTMLElement, [pdf("scan.pdf")]);
    await canvas.findByText("Quote asks for no budget.");
    expect(args.onAdded).not.toHaveBeenCalled();
  },
};
