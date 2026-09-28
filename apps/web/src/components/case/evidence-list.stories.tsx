import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import { caseQueries, evidence, mockApi } from "@/testing/stories";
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
    // Only a document the reader can see downloads.
    await expect(canvas.getAllByRole("button", { name: /^Download/ })).toHaveLength(3);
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
    const alert = await canvas.findByRole("alert");
    await waitFor(() =>
      expect(within(alert).getByText("Sentinel that version was not found.")).toBeVisible(),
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
        () =>
          json(200, {
            version: {
              id: sheet.document_version_id,
              document_id: sheet.document_id,
              version_number: 1,
              file_id: "0190a000-0000-7000-8000-000000009100",
              status: "ready",
              failure_reason: null,
              source: "upload",
              source_item_id: null,
              source_version: null,
              source_account: null,
              source_changed_at: null,
              ready_at: "2026-09-26T09:30:00.000Z",
              channel: "web",
              note: null,
              created_at: "2026-09-26T09:30:00.000Z",
              created_by_actor_id: sheet.created_by_actor_id,
            },
            file: {
              id: "0190a000-0000-7000-8000-000000009100",
              sha256: "0".repeat(64),
              size_bytes: 3_250_000,
              content_type: "application/pdf",
              original_name: "budget.pdf",
            },
            download_url: "http://files.example.net/budget.pdf",
            download_url_expires_at: "2026-09-26T10:30:00.000Z",
          }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Download Budget sheet" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "The download link is not one the app can open.",
    );
  },
};
