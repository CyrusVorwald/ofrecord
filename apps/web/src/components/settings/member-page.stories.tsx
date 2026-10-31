import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { grantList, memberList, projectList, roleList } from "@/lib/tables";
import { json } from "@/testing/fixtures";
import {
  administrator,
  mockApi,
  PROJECT_ID,
  page,
  withShell,
  withToaster,
} from "@/testing/stories";
import { MemberPage } from "./member-page";

const at = "2026-09-20T09:00:00.000Z";
const id = (n: number) => `0190a000-0000-7000-8000-00000000c${String(n).padStart(3, "0")}`;
const riley = {
  id: id(1),
  actor_id: id(101),
  email: "requester@example.com",
  display_name: "Riley Requester",
  status: "active" as const,
  created_at: at,
  email_state: null,
  joined_at: at,
  last_seen_at: at,
  away_until: null,
  away_time_zone: null,
  invited_at: null,
};
const roles = [
  {
    id: id(201),
    name: "Approver",
    permissions: ["project.read"],
    is_builtin: true,
    created_at: at,
  },
  {
    id: id(202),
    name: "Requester",
    permissions: ["project.read"],
    is_builtin: true,
    created_at: at,
  },
];
const purchasing = {
  id: PROJECT_ID,
  name: "Purchasing",
  slug: "purchasing",
  archived_at: null,
  created_at: at,
  updated_at: at,
};
const grant = {
  id: id(401),
  member_id: riley.id,
  role_id: id(202),
  project_id: PROJECT_ID,
  created_at: at,
  revoked_at: null,
};
const reader = () => {
  const s = administrator();
  return {
    ...s,
    permissions: {
      ...s.permissions,
      organization: [...s.permissions.organization, "org.audit.read"],
    },
  };
};
const event = {
  id: id(501),
  kind: "role.granted",
  actor_id: id(102),
  channel: "web",
  subject_kind: "role_grant",
  subject_id: grant.id,
  affected_actor_id: riley.actor_id,
  detail: {},
  project_id: null,
  subject_name: null,
  text: "Sentinel granted Requester in Purchasing to Riley Requester.",
  occurred_at: at,
};

const meta = {
  title: "Settings/Member page",
  component: MemberPage,
  args: { memberId: riley.id },
  parameters: {
    layout: "fullscreen",
    queries: [
      [memberList.queryKey, page([riley])],
      [roleList.queryKey, page(roles)],
      [grantList.queryKey, page([grant])],
      [projectList.queryKey, page([purchasing])],
      [keys.session(), reader()],
    ],
  },
  beforeEach: () =>
    mockApi([
      [/GET \/api\/v1\/audit-events/, () => json(200, page([event]))],
      [
        new RegExp(`GET /api/v1/members/${riley.id}$`),
        () =>
          json(200, {
            member: riley,
            removing: {
              open_cases: 0,
              unasked_cases: 0,
              webhooks: 0,
              chat_accounts: 0,
              confirmation: "Sentinel remove Riley Requester.",
            },
          }),
      ],
    ]),
  decorators: [withShell, withToaster],
} satisfies Meta<typeof MemberPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * One member's page (admin walkthrough 3.7): who they are and where they stand, their roles as the
 * row's chips, what was done to them from the audit log, and Remove, which says first what it
 * changes.
 */
export const Member: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "Riley Requester" })).toBeVisible();
    await expect(canvas.getByText("requester@example.com")).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Requester in Purchasing. Change role" }),
    ).toBeVisible();
    await expect(
      await canvas.findByText("Sentinel granted Requester in Purchasing to Riley Requester."),
    ).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Open in the audit log" })).toHaveAttribute(
      "href",
      expect.stringContaining("/settings/audit-log?q=Riley"),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    const asked = within(await within(document.body).findByRole("alertdialog"));
    // The question fades in (its opening transition starts it at no opacity), and its sentence can
    // arrive before that ends under load, so visibility is awaited, not read once (the flaky run).
    const sentence = await asked.findByText("Sentinel remove Riley Requester.");
    await waitFor(() => expect(sentence).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("alertdialog")).toBeNull());
  },
};

/** A member not in the organization: the page says so. */
export const NotFound: Story = {
  args: { memberId: id(9) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("This member was not found")).toBeVisible();
  },
};

/** At 390 px nothing scrolls sideways, and the chips wrap. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async () => {
    const root = document.documentElement;
    await expect(root.scrollWidth).toBe(root.clientWidth);
  },
};
