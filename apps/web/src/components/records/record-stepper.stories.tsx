import type { Meta, StoryObj } from "@storybook/react-vite";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { expect, waitFor } from "storybook/test";
import type { Input } from "@/lib/api";
import { records } from "@/lib/tables";
import { OBJECT_ID, recordId, recordRow } from "@/testing/stories";
import { RecordStepper } from "./record-stepper";

const input: Input<"list-records"> = { object_id: OBJECT_ID, limit: 50, q: "Sentinel" };
const listed = (total: number, rows = [1, 2, 3]) => [
  records.infiniteListOptions(input).queryKey,
  {
    pages: [{ items: rows.map((n) => recordRow(n)), next_cursor: null, total }],
    pageParams: [undefined],
  },
];

/** The record opened from a list: the list rides in the history entry, as the list puts it there. */
function FromList({ children, on = true }: { children: ReactNode; on?: boolean }) {
  const navigate = useNavigate();
  const [ready, setReady] = useState(!on);
  useEffect(() => {
    if (!on) return;
    void navigate({
      to: ".",
      state: { recordList: { input, name: "Sentinel requests" } },
      replace: true,
    }).then(() => setReady(true));
  }, [navigate, on]);
  return ready ? children : null;
}

const meta = {
  title: "Records/Record stepper",
  component: RecordStepper,
  args: { projectSlug: "purchasing", objectSlug: "purchase-request", recordId: recordId(2) },
  parameters: { queries: [listed(3)] },
  decorators: [
    (Story, { parameters }) => (
      <FromList on={parameters.fromList !== false}>
        <div className="flex h-12 items-center border-b px-3">
          <Story />
        </div>
      </FromList>
    ),
  ],
} satisfies Meta<typeof RecordStepper>;
export default meta;
type Story = StoryObj<typeof meta>;

/** In the middle of its list: Previous and Next, each with its key, then "2 of 3 in" the list. */
export const Middle: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText("2 of 3 in Sentinel requests")).toBeVisible());
    await expect(canvas.getByRole("button", { name: "Previous record" })).toHaveAttribute(
      "aria-keyshortcuts",
      "K",
    );
    await expect(canvas.getByRole("button", { name: "Next record" })).toBeEnabled();
  },
};

/** The first of a list longer than the rows read: Previous is not offered; Next reads more. */
export const FirstOfMore: Story = {
  args: { recordId: recordId(1) },
  parameters: { queries: [listed(120)] },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText("1 of 120 in Sentinel requests")).toBeVisible());
    await expect(canvas.getByRole("button", { name: "Previous record" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

/** Opened by its address, with no list behind it, nothing shows. */
export const Direct: Story = {
  parameters: { fromList: false },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: "Next record" })).toBeNull();
  },
};

/** Takes the record out of the list's read, as a change to the value its filter reads would. */
function DropsTheRecord() {
  const queryClient = useQueryClient();
  return (
    <button
      type="button"
      onClick={() =>
        queryClient.setQueryData(listed(2, [1, 3])[0] as readonly unknown[], listed(2, [1, 3])[1])
      }
    >
      Change the record
    </button>
  );
}

/**
 * The record leaves the list it came from, as setting the value a View filters on does: the
 * stepper keeps the place and the neighbours it had, so J still moves on (review S3).
 */
export const LeftTheList: Story = {
  decorators: [
    (Story) => (
      <>
        <Story />
        <DropsTheRecord />
      </>
    ),
  ],
  play: async ({ canvas, userEvent }) => {
    await waitFor(() => expect(canvas.getByText("2 of 3 in Sentinel requests")).toBeVisible());
    await userEvent.click(canvas.getByRole("button", { name: "Change the record" }));
    await expect(canvas.getByText("2 of 3 in Sentinel requests")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Next record" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Previous record" })).toBeEnabled();
  },
};
