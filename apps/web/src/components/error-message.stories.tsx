import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ApiError } from "@/lib/api";
import { ErrorMessage } from "./error-message";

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

/** A taken id is the app's to explain, so it gives the reference too. */
export const AppsFailure: Story = {
  name: "The app's failure",
  args: {
    error: new ApiError(409, {
      error: {
        code: "conflict",
        message: "Sentinel that id is taken.",
        request_id: "0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3e",
      },
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Reference 0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3e",
    );
  },
};
