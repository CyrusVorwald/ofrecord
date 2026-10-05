import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ApiError } from "@/lib/api";
import { ErrorMessage, LoadError } from "./error-message";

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

/** A page that could not be read says what, and why, with the request's reference. */
export const LoadFailed: StoryObj = {
  render: () => (
    <LoadError
      what="The cases"
      error={
        new ApiError(500, {
          error: { code: "internal", message: "Sentinel the list failed.", request_id: "req-9" },
        })
      }
    />
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { name: "The cases could not be loaded" }),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel the list failed.")).toBeVisible();
    await expect(canvas.getByText("req-9")).toBeVisible();
  },
};
