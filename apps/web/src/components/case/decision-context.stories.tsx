import type { Meta, StoryObj } from "@storybook/react-vite";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { act } from "react";
import { expect, waitFor } from "storybook/test";
import { replicaOf } from "@/lib/replica";
import { json } from "@/testing/fixtures";
import { caseQueries, comment, mockApi, people, storyCase } from "@/testing/stories";
import { DecisionContext } from "./decision-context";

/** The story's own query cache, which the play reaches to apply a delta to its store. */
let cache: QueryClient | undefined;

/** The panel above a decision, keeping hold of the story's query cache for the play. */
function Harness() {
  cache = useQueryClient();
  return (
    <DecisionContext
      detail={storyCase()}
      requirementId="documents"
      history={(label) => <a href="#history">{label}</a>}
    />
  );
}

const meta = {
  title: "Case/DecisionContext",
  component: DecisionContext,
  render: () => <Harness />,
  parameters: { queries: [...caseQueries()] },
} satisfies Meta<typeof DecisionContext>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The newest comments above the decision follow the store, not the read: the case's comments read
 * through the API, held in the store as that read holds them; then a delta deletes the newest (its
 * row with `deleted_at` set, as the server deletes a comment, which `latestOf` leaves out) and
 * brings a comment posted elsewhere. The panel drops the one and shows the other, with no read
 * again (quality web-9, C-2).
 */
export const LatestCommentsFollowTheStore: Story = {
  args: {
    detail: storyCase(),
    requirementId: "documents",
    history: () => null,
  },
  beforeEach: () => {
    mockApi([
      [
        /GET .*\/comments\?/,
        () => json(200, { items: [comment(1), comment(2)], next_cursor: null, read_through: null }),
      ],
    ]);
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel comment 2.")).toBeVisible();
    await expect(canvas.getByText("Sentinel comment 1.")).toBeVisible();
    const client = cache;
    if (!client) throw new Error("The story's query cache was not kept.");
    const deleted = comment(2, {
      deleted_at: "2026-09-26T16:00:00.000Z",
      deleted_by_actor_id: people.rowan.id,
    });
    const posted = comment(3);
    act(() => {
      replicaOf(client).store.apply({
        rows: [
          { model: "comment", id: deleted.id, data: deleted },
          { model: "comment", id: posted.id, data: posted },
        ],
        tombstones: [],
        sync_id: "9999999999",
      } as never);
    });
    await waitFor(() => expect(canvas.queryByText("Sentinel comment 2.")).toBeNull());
    await expect(canvas.getByText("Sentinel comment 3.")).toBeVisible();
    await expect(canvas.getByText("Sentinel comment 1.")).toBeVisible();
  },
};
