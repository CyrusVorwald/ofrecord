import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ApiError } from "@/lib/api";
import { ErrorMessage } from "./error-message";

const meta = { title: "Error message", component: ErrorMessage } satisfies Meta<
  typeof ErrorMessage
>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WithAReference: Story = {
  name: "With a reference",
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
    await expect(alert).toHaveTextContent("Reference 0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3e");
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
