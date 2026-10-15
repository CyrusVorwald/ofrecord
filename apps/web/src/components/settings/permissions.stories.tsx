import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { json } from "@/testing/fixtures";
import { administrator, mockApi, withShell } from "@/testing/stories";
import { PermissionsPage, permissionRules } from "./permissions";

type Rules = Output<"list-permission-rules">;
const rule = (n: number, fields: Partial<Rules["rules"][number]> = {}): Rules["rules"][number] => ({
  rule_id: `0190a000-0000-7000-8000-0000000000a${n}`,
  version: 2,
  layer: "organization",
  project_id: null,
  owner_actor_id: null,
  effect: "deny",
  name: `Sentinel rule ${n}`,
  operations: ["create-comment"],
  channels: ["mcp"],
  processes: [],
  fields: [],
  judge_required: false,
  examples: [{ operation: "create-comment", channel: "mcp", expect: "deny" }],
  removed: false,
  installation_id: null,
  created_at: "2026-10-14T09:00:00.000Z",
  created_by_actor_id: "0190a000-0000-7000-8000-000000000001",
  ...fields,
});
const rules: Rules = {
  rules: [rule(1)],
  modes: [
    {
      layer: "organization",
      project_id: null,
      owner_actor_id: null,
      channel_kind: "mcp",
      modes: ["draft_all", "read_only"],
    },
  ],
};
let sent: Record<string, unknown>[] = [];

const meta = {
  title: "Settings/Permissions",
  component: PermissionsPage,
  parameters: {
    layout: "fullscreen",
    queries: [
      [permissionRules.queryKey, rules],
      [keys.session(), administrator()],
    ],
  },
  beforeEach: () => {
    sent = [];
    mockApi([
      [
        /POST \/api\/v1\/permission-modes/,
        (_r, body) => {
          sent.push(body);
          return json(200, { modes: [] });
        },
      ],
      [
        /GET \/api\/v1\/permission-rules\/explain/,
        () =>
          json(200, {
            effect: "deny",
            why: [],
            rule: { kind: "rule", layer: "organization", id: "r", version: 2, effect: "deny" },
            matched: [],
            chain: [],
            sentence: "Sentinel create comment is refused.",
          }),
      ],
      [/GET \/api\/v1\/permission-rules/, () => json(200, rules)],
    ]);
  },
  decorators: [withShell],
} satisfies Meta<typeof PermissionsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The modes each channel offers, ticked, the rules with what each does at which layer and version,
 * and a check of one operation in the server's sentence.
 */
export const Rules: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel rule 1")).toBeVisible();
    await expect(
      canvas.getByText(/Refuses create-comment through mcp · Organization ·/),
    ).toBeVisible();
    const mcp = canvas.getByRole("group", { name: "MCP clients" });
    await expect(mcp).toBeVisible();
    await expect(canvas.getAllByRole("checkbox", { name: "Read only" })[1]).toBeChecked();
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent("Sentinel create comment is refused."),
    );
  },
};

/** Changing the modes a channel offers saves the set the organization offers. */
export const ChangeModes: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getAllByRole("checkbox", { name: "Read only" })[1] as HTMLElement);
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(sent).toEqual([{ layer: "organization", channel_kind: "mcp", modes: ["draft_all"] }]),
    );
  },
};
