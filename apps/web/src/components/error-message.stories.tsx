import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { ApiError } from "@/lib/api";
import { ErrorMessage, LoadError, Pending } from "./error-message";

const meta = { title: "Error message", component: ErrorMessage } satisfies Meta<
  typeof ErrorMessage
>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A failure to report gives the request's reference. */
export const WithAReference: Story = {
  name: "With a reference",
  args: {
    error: new ApiError(500, {
      error: {
        code: "internal",
        message: "Sentinel something went wrong on the server.",
        request_id: "0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3e",
      },
    }),
  },
  play: async ({ canvas }) => {
    const alert = canvas.getByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel something went wrong on the server.");
    await expect(alert).toHaveTextContent("Reference 0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3e");
  },
};

/** A reader's own mistake, which the server refused, has nothing to report. */
export const ReadersMistake: Story = {
  name: "A reader's mistake",
  args: {
    error: new ApiError(422, {
      error: {
        code: "refused",
        message: "Sentinel Reject on Approval needs a reason.",
        request_id: "0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3e",
      },
    }),
  },
  play: async ({ canvas }) => {
    const alert = canvas.getByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel Reject on Approval needs a reason.");
    await expect(alert).not.toHaveTextContent("Reference");
  },
};

/** A failure that never reached the server has no reference to give. */
export const ServerNotReached: Story = {
  name: "Server not reached",
  args: {
    error: new ApiError(0, {
      error: {
        code: "network",
        message: "The server could not be reached. Check your connection and try again.",
        request_id: null,
      },
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).not.toHaveTextContent("Reference");
  },
};

/** A conflict is the reader's to act on, by reading again, so it gives no reference. */
export const Conflict: Story = {
  args: {
    error: new ApiError(409, {
      error: {
        code: "conflict",
        message: "Sentinel that changed since you opened it.",
        request_id: "0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3e",
      },
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Sentinel that changed since you opened it.",
    );
    await expect(canvas.queryByText(/Reference/)).toBeNull();
  },
};

const listFailed = new ApiError(500, {
  error: { code: "internal", message: "Sentinel the list failed.", request_id: "req-9" },
});

/** A page that could not be read says what, and why, with the request's reference. */
export const LoadFailed: StoryObj = {
  render: () => <LoadError what="The cases" error={listFailed} />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { name: "The cases could not be loaded" }),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel the list failed.")).toBeVisible();
    await expect(canvas.getByText("req-9")).toBeVisible();
  },
};

/** Under a section's own heading, as a pane's, its heading is a level below that one. */
export const UnderASectionHeading: StoryObj = {
  render: () => <LoadError what="The cases" level={3} error={listFailed} />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { level: 3, name: "The cases could not be loaded" }),
    ).toBeVisible();
  },
};

const failedOnce = new ApiError(503, {
  error: { code: "internal", message: "Sentinel the server is busy.", request_id: "req-7" },
});

/**
 * A failure trying again can help with, the server's own or the network's, offers Try again, as
 * Slack offers Resend only when a resend can work; it reads "Trying again" while the read is out.
 */
let release = () => {};
export const TryAgain: StoryObj = {
  name: "Try again",
  render: () => (
    <LoadError
      what="The cases"
      error={failedOnce}
      retry={() =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
      }
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await expect(canvas.getByRole("button", { name: "Trying again" })).toBeDisabled();
    release();
    await expect(await canvas.findByRole("button", { name: "Try again" })).toBeEnabled();
  },
};

/** A refusal is the same however often it is asked, so no Try again is offered. */
export const NoTryAgainForARefusal: StoryObj = {
  name: "No Try again for a refusal",
  render: () => (
    <LoadError
      what="The cases"
      error={
        new ApiError(403, {
          error: {
            code: "not_permitted",
            message: "Sentinel you cannot read these.",
            request_id: null,
          },
        })
      }
      retry={() => {}}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel you cannot read these.")).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

/** A limit's 429 (quality schemas PR 7): the reader's own pace, so there is nothing to report. */
const limited = (retryAfterMs: number) =>
  new ApiError(
    429,
    {
      error: {
        code: "too_many_requests",
        message:
          "Sentinel lists are being exported faster than OfRecord builds them. Try again in a minute.",
        request_id: "0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3e",
      },
    },
    undefined,
    { retryAfterMs },
  );

/**
 * A 503 offers Try again whatever wait it names: a press is the reader's own choice, and only the
 * automatic retry waits for a short Retry-After.
 */
export const TryAgainAfterALongUnavailable: StoryObj = {
  name: "Try again after a long unavailable",
  render: () => (
    <LoadError
      what="The cases"
      error={
        new ApiError(
          503,
          {
            error: {
              code: "unavailable",
              message: "Sentinel the document source is not available.",
              request_id: null,
            },
          },
          undefined,
          { retryAfterMs: 120_000 },
        )
      }
      retry={() => {}}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Try again" })).toBeVisible();
  },
};

/** A limit that names no wait would refuse a press at once again, so it offers none. */
export const NoTryAgainForALimitWithoutAWait: StoryObj = {
  name: "No Try again for a limit without a wait",
  render: () => (
    <LoadError
      what="The answers"
      error={
        new ApiError(429, {
          error: {
            code: "too_many_requests",
            message: "Sentinel three answers are already being worked for you.",
            request_id: null,
          },
        })
      }
      retry={() => {}}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/Sentinel three answers/)).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

/** A limit whose wait is 5 s or less offers Try again, as a server's own failure does. */
export const TryAgainAfterAShortLimit: StoryObj = {
  name: "Try again after a short limit",
  render: () => <LoadError what="The cases" error={limited(2_000)} retry={() => {}} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(canvas.getByRole("alert")).not.toHaveTextContent("Reference");
  },
};

/**
 * Past 5 s, a press at once would meet the same limit, so only the server's sentence shows, which
 * says when to try again, as Linear waits out a rate limit rather than retrying into it.
 */
export const NoTryAgainForALongLimit: StoryObj = {
  name: "No Try again for a long limit",
  render: () => <LoadError what="The cases" error={limited(48_000)} retry={() => {}} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/Try again in a minute\./)).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
    await expect(canvas.getByRole("alert")).not.toHaveTextContent("Reference");
  },
};

/** The placeholder in `canvas`, once its height is checked to be `height`. */
async function placeholderOf(canvas: HTMLElement, height: number) {
  const box = canvas.querySelector<HTMLElement>("[aria-busy=true]");
  if (!box) throw new Error("No placeholder");
  await expect(Math.round(box.getBoundingClientRect().height)).toBe(height);
  return box;
}

/**
 * A part still loading holds the box of what replaces it from the first instant, shows nothing for
 * 350 ms, then quiet static blocks that never pulse (interaction standard ST-5, review S5).
 */
export const Placeholder: StoryObj = {
  name: "A part's placeholder",
  render: () => (
    <div style={{ width: 320 }}>
      <Pending error={undefined} what="imports" lines={3} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    // Three rows the size of the 44 px rows that replace them, held before anything shows.
    const box = await placeholderOf(canvasElement, 3 * 44);
    const blocks = [...box.querySelectorAll<HTMLElement>("[data-slot=skeleton]")];
    await expect(blocks.map((b) => getComputedStyle(b).visibility)).toEqual([
      "hidden",
      "hidden",
      "hidden",
    ]);
    await waitFor(() =>
      expect(blocks.map((b) => getComputedStyle(b).visibility)).toEqual([
        "visible",
        "visible",
        "visible",
      ]),
    );
    await expect(Math.round(box.getBoundingClientRect().height)).toBe(3 * 44);
    await expect(blocks.flatMap((b) => b.getAnimations())).toEqual([]);
  },
};

/** A two-line list's placeholder holds the 56 px rows that replace it (VS-1a). */
export const TwoLinePlaceholder: StoryObj = {
  name: "A two-line list's placeholder",
  render: () => (
    <div style={{ width: 320 }}>
      <Pending error={undefined} what="imports" lines={3} rows="two" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await placeholderOf(canvasElement, 3 * 56);
  },
};
