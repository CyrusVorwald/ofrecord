import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import { caseQueries, documentVersion, evidence, mockApi } from "@/testing/stories";
import { EvidenceList } from "./evidence-list";

const old = evidence(1, {
  requirement_id: "documents",
  superseded_by_evidence_id: evidence(2).id,
  superseded_sentence: "Sentinel the quote was replaced by a newer version.",
});
const newer = evidence(2, {
  requirement_id: "documents",
  version_text: "Sentinel version 2, replaces version 1.",
  supersedes_evidence_id: old.id,
});
const sheet = evidence(3, {
  requirement_id: "budget",
  document_name: "Budget sheet",
  document_type_name: "Budget",
  stale: "source_changed",
  stale_sentence: "Sentinel the budget changed at its source after it was added.",
});
const form = evidence(4, {
  kind: "form_response",
  document_version_id: null,
  form_response_id: "0190a000-0000-7000-8000-000000009001",
  document_id: null,
  document_name: null,
  document_type_slug: null,
  document_type_name: null,
  version_number: null,
  current_version_id: null,
  version_status: null,
  content_type: null,
  size_bytes: null,
  original_name: null,
  has_text: null,
  form_id: "0190a000-0000-7000-8000-000000009000",
  form_name: "Purchase request",
  file_text: null,
});
const hidden = evidence(5, { document_id: null, document_name: null, file_text: null });
/** Result `n` of a Check on an item, in the given sentences. */
const result = (n: number, reviewer_sentences: string[]) => ({
  check_run_id: `0190a000-0000-7000-8000-0000000c000${n}`,
  check_id: `check-${n}`,
  check_name: `Check ${n}`,
  result: "concern" as const,
  requester_sentence: `Sentinel requester ${n}.`,
  reviewer_sentences,
  track_record: `Sentinel track record ${n}.`,
});

const meta = {
  title: "Case/Evidence",
  component: EvidenceList,
  parameters: { queries: caseQueries() },
  args: {
    items: [form, hidden, old, newer, sheet],
    requirements: [
      { id: "documents", name: "Quote and justification" },
      { id: "budget", name: "Budget review" },
    ],
    added: true,
  },
} satisfies Meta<typeof EvidenceList>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Every kind of item, grouped by what it was added toward: a form response, a document the reader
 * cannot see, a replaced version and the one after it, and a document changed at its source.
 */
export const EveryKind: Story = {
  name: "Every kind",
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("list", { name: "Quote and justification" })).toBeVisible();
    await expect(canvas.getByRole("list", { name: "Budget review" })).toBeVisible();
    await expect(canvas.getByText("Purchase request")).toBeVisible();
    await expect(canvas.getByText("A document you cannot see")).toBeVisible();
    for (const sentence of [
      "Sentinel file 1.",
      "Sentinel version 2, replaces version 1.",
      "Sentinel the quote was replaced by a newer version.",
      "Sentinel the budget changed at its source after it was added.",
    ]) {
      await expect(canvas.getByText(sentence, { exact: true })).toBeVisible();
    }
    await expect(canvas.getByText("Replaced")).toBeVisible();
    await expect(canvas.getAllByText(/Added by Riley Requester/).length).toBeGreaterThan(0);
    // Only a document the reader can see opens, by its name, and downloads.
    await expect(canvas.getAllByRole("link")).toHaveLength(3);
    const opener = canvas.getByRole("link", { name: "Budget sheet" });
    await expect(opener).toBeVisible();
    // A name that opens its document is underlined at rest, not only under the pointer.
    await expect(getComputedStyle(opener).textDecorationLine).toBe("underline");
    await expect(canvas.getByText("Purchase request").closest("li")).toHaveTextContent(
      /Form response/,
    );
    await expect(canvas.getAllByRole("button", { name: /^Download/ })).toHaveLength(3);
    // The items toward no requirement come first, documents before the rest.
    const [first] = canvas.getAllByRole("list");
    await expect(first).not.toHaveAccessibleName();
    const rows = within(first as HTMLElement).getAllByRole("listitem");
    await expect(rows[0]).toHaveTextContent("A document you cannot see");
    await expect(rows[1]).toHaveTextContent("Purchase request");
  },
};

/** A link that cannot be fetched says so beside the item, with its reference. */
export const DownloadFails: Story = {
  name: "Download fails",
  args: { items: [sheet] },
  beforeEach: () =>
    mockApi([
      [
        /GET .*\/document-versions\//,
        () => json(404, failure("not_found", "Sentinel that version was not found.")),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Download Budget sheet" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Sentinel that version was not found.",
    );
  },
};

/** A signed link to another site over plain http is not followed. */
export const DownloadLinkElsewhere: Story = {
  name: "Download link to another site",
  args: { items: [sheet] },
  beforeEach: () =>
    mockApi([
      [
        /GET .*\/document-versions\//,
        () => documentVersion(sheet, "http://files.example.net/budget.pdf"),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Download Budget sheet" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "The download link is not one the app can open.",
    );
  },
};

/**
 * Each item's Check results in the engine's words, the override with them, each Check's track
 * record after them, muted, and the advice once.
 */
export const WithResults: Story = {
  name: "With results",
  args: {
    advice: "Sentinel a check is advice.",
    items: [
      { ...form, checks: [result(1, ["Sentinel Vendor named found no concern."])] },
      {
        ...newer,
        checks: [
          result(2, [
            "Sentinel Vendor on quote found a concern.",
            "Sentinel Riley Requester submitted despite this concern.",
          ]),
          result(3, ["Sentinel Quoted amount found no concern."]),
        ],
      },
      sheet,
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Sentinel a check is advice.")).toHaveLength(1);
    for (const sentence of [
      "Sentinel Vendor named found no concern.",
      "Sentinel Vendor on quote found a concern.",
      "Sentinel Riley Requester submitted despite this concern.",
      "Sentinel Quoted amount found no concern.",
    ])
      await expect(canvas.getByText(sentence)).toBeVisible();
    const record = canvas.getByText("Sentinel track record 2.");
    await expect(record).toHaveClass("text-muted-foreground");
    await expect(record.previousElementSibling).toHaveTextContent(
      "Sentinel Riley Requester submitted despite this concern.",
    );
    // An item with no result carries no list.
    await expect(canvas.getAllByRole("list", { name: "Checks" })).toHaveLength(2);
  },
};

/** A result beside the reader's own submission, which the read gives no track record. */
const own = (n: number) => ({ ...result(n, [`Sentinel reviewer ${n}.`]), track_record: null });

/**
 * To one asked to submit toward the requirement, its files' results and its own in the requester's
 * words, its own after its files; beside a replaced file, muted as the file is.
 */
export const ForTheRequester: Story = {
  name: "For the requester",
  args: {
    advice: "Sentinel a check is advice.",
    within: "documents",
    submitting: ["documents"],
    items: [
      { ...old, checks: [own(1)] },
      { ...newer, checks: [own(2)] },
    ],
    checks: [own(4)],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Sentinel a check is advice.")).toHaveLength(1);
    await expect(canvas.getByText("Sentinel requester 2.")).toBeVisible();
    await expect(canvas.queryByText("Sentinel reviewer 2.")).toBeNull();
    // The read leaves the track record out beside the reader's own submission.
    await expect(canvas.queryByText(/Sentinel track record/)).toBeNull();
    const lists = canvas.getAllByRole("list", { name: "Checks" });
    await expect(lists[0]).toHaveClass("text-muted-foreground");
    await expect(lists.at(-1)).toHaveTextContent("Sentinel requester 4.");
  },
};

/** The advice shows only above results, so a list with none has no advice. */
export const AdviceWithoutResults: Story = {
  name: "Advice without results",
  args: { advice: "Sentinel a check is advice." },
  play: async ({ canvas }) => {
    await expect(canvas.queryByText("Sentinel a check is advice.")).toBeNull();
  },
};
