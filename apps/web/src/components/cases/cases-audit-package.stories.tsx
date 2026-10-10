import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { keys } from "@/lib/keys";
import { failure, json } from "@/testing/fixtures";
import { caseQueries, generator, mockApi, offline, PROJECT_ID, pack } from "@/testing/stories";
import { CasesAuditPackage } from "./cases-audit-package";

const several = (fields: Parameters<typeof pack>[1] = {}) => pack(7, { case_id: null, ...fields });
const queued = several({ status: "queued", file_id: null, package_hash: null, generated_at: null });
const asked = /POST .*\/projects\/[^/]+\/audit-packages$/;
const read = /GET .*\/audit-packages\/[^/?]+$/;

const meta = {
  title: "Cases/Audit package for these cases",
  component: CasesAuditPackage,
  args: { projectId: PROJECT_ID, filter: { final_state: "active" } },
  parameters: { queries: [...caseQueries(), [keys.session(), generator()]] },
  decorators: [
    (Story) => (
      <div className="max-w-3xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CasesAuditPackage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A reader who may not generate a package sees nothing. */
export const NotPermitted: Story = {
  name: "Not permitted",
  parameters: { queries: caseQueries() },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

/** Pressed: the filter is sent, and the package shows here, generating, until it is ready. */
export const Generating: Story = {
  beforeEach: () =>
    mockApi([
      [
        asked,
        (_, body) =>
          (body.filter as { final_state?: string } | undefined)?.final_state === "active"
            ? json(202, queued)
            : json(400, failure("invalid", "Sentinel no filter.")),
      ],
      [
        read,
        () =>
          json(200, { ...queued, file: null, download_url: null, download_url_expires_at: null }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Audit package for these cases" }));
    await expect(await canvas.findByText("Generating")).toBeVisible();
    await expect(
      canvas.getByText("Stay on this page to download it when it is ready."),
    ).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent("Generating the audit package.");
  },
};

/** Ready: its download and hash, announced. */
export const Ready: Story = {
  beforeEach: () =>
    mockApi([
      [asked, () => json(202, queued)],
      [
        read,
        () =>
          json(200, {
            ...several(),
            file: null,
            download_url: null,
            download_url_expires_at: null,
          }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Audit package for these cases" }));
    await expect(
      await canvas.findByRole("button", { name: /^Download the package as of/ }),
    ).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "The audit package is ready to download.",
    );
  },
};

/** Refused: the server's reason, where it was asked. */
export const Refused: Story = {
  beforeEach: () =>
    mockApi([[asked, () => json(400, failure("invalid", "No cases match this filter."))]]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Audit package for these cases" }));
    await expect(await canvas.findByText("No cases match this filter.")).toBeVisible();
  },
};

/** Failed: the queued package read back failed, with the server's reason, announced. */
export const Failed: Story = {
  beforeEach: () =>
    mockApi([
      [asked, () => json(202, queued)],
      [
        read,
        () =>
          json(200, {
            ...queued,
            status: "failed",
            failure_reason: "Sentinel the package could not be generated.",
            file: null,
            download_url: null,
            download_url_expires_at: null,
          }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Audit package for these cases" }));
    await expect(await canvas.findByText("Failed")).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Sentinel the package could not be generated.",
    );
  },
};

/** Offline, the button is disabled and says why. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    const button = canvas.getByRole("button", { name: "Audit package for these cases" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(
      "You are offline. Generating a package needs a connection.",
    );
  },
};
