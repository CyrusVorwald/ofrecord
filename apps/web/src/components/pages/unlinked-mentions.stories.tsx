import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import { CASE_ID, caseQueries, mockApi, PROJECT_ID } from "@/testing/stories";
import { type MentionSource, UnlinkedMentions } from "./unlinked-mentions";

const linked: string[] = [];
const source: MentionSource = {
  mentionBlocks: () => [
    { id: "b1", text: "Ferncliff Housing and the procurement policy", linked: [] },
  ],
  linkMention: (m) => {
    linked.push(m.text);
    return true;
  },
};

function Harness() {
  const ref = useRef<MentionSource>(source);
  const [blocks] = useState(source.mentionBlocks);
  return (
    <UnlinkedMentions
      at={{ project_id: PROJECT_ID, case_id: CASE_ID }}
      source={ref}
      blocks={blocks}
      enabled
    />
  );
}

const target = (kind: "record" | "policy_version", id: string, label: string) => ({
  target_kind: kind,
  target_id: id,
  target_version: kind === "record" ? null : 1,
  target_block_id: null,
  label,
  detail: null,
  quotable: false,
  href: null,
});

const meta = {
  title: "Pages/Unlinked mentions",
  component: Harness,
  parameters: { queries: [...caseQueries()] },
  beforeEach: () => {
    linked.length = 0;
    mockApi([
      [
        /POST \/api\/v1\/.*\/unlinked-mentions$/,
        () =>
          json(200, {
            items: [
              {
                block_id: "b1",
                start: 0,
                end: 17,
                text: "Ferncliff Housing",
                target: target(
                  "record",
                  "0190a000-0000-7000-8000-00000000f101",
                  "Ferncliff Housing",
                ),
              },
              {
                block_id: "b1",
                start: 26,
                end: 44,
                text: "procurement policy",
                target: target(
                  "policy_version",
                  "0190a000-0000-7000-8000-00000000f102",
                  "Procurement policy, version 1",
                ),
              },
            ],
          }),
      ],
    ]);
  },
} satisfies Meta<typeof Harness>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Folded under its count, quiet until opened; nothing is linked by itself. */
export const Folded: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "2 unlinked mentions" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /^Link/ })).toBeNull();
    await expect(linked).toEqual([]);
  },
};

/** Opened: each name with what it would link to, and Link, which links that one alone. */
export const Opened: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "2 unlinked mentions" }));
    const party = await canvas.findByRole("button", {
      name: "Link Ferncliff Housing to Ferncliff Housing",
    });
    await expect(
      within(party.closest("li") as HTMLElement).getByText("Parties", { exact: false }),
    ).toBeVisible();
    await userEvent.click(party);
    await expect(linked).toEqual(["Ferncliff Housing"]);
    await expect(await canvas.findByRole("button", { name: "1 unlinked mention" })).toBeVisible();
  },
};

/** The look fails: the server's sentence and its reference where the fold would stand. */
export const ReadFailed: Story = {
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/.*\/unlinked-mentions$/,
        () => json(500, failure("internal", "Sentinel the names could not be looked for.")),
      ],
    ]),
  play: async ({ canvas }) => {
    const alert = await canvas.findByRole("alert", {}, { timeout: 3000 });
    await expect(alert).toHaveTextContent("Sentinel the names could not be looked for.");
    await expect(alert).toHaveTextContent("req-1");
  },
};
