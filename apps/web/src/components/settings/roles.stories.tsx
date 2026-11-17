import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { grantList, memberList, projectList, roleList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import * as rows from "@/testing/rows";
import { administrator, mockApi, PROJECT_ID, page, withShell } from "@/testing/stories";
import { RolesPage } from "./roles";

const at = "2026-10-01T09:00:00.000Z";
const id = (n: number) => `0190a000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const role = (n: number, name: string, permissions: string[]) => ({
  id: id(200 + n),
  name,
  permissions,
  is_builtin: true,
  created_at: at,
});
const member = (n: number, name: string) => ({
  id: id(n),
  actor_id: id(100 + n),
  email: `${name.split(" ")[0]?.toLowerCase()}@example.com`,
  display_name: name,
  status: "active" as const,
  created_at: at,
  email_state: null,
  joined_at: at,
  last_seen_at: at,
  away_until: null,
  away_time_zone: null,
  invited_at: null,
});
/** A grant in force: who holds which role where, null for across the organization. */
const grant = (n: number, memberId: string, roleId: string, projectId: string | null) => ({
  ...{ id: id(400 + n), created_at: at, revoked_at: null },
  ...{ member_id: memberId, role_id: roleId, project_id: projectId },
});

/** The roles as the server holds them at first. */
const roles = [
  role(1, "Admin", [
    "org.manage",
    "org.members.manage",
    "org.audit.read",
    "project.read",
    "project.export",
  ]),
  role(2, "Approver", [
    "project.read",
    "project.cases.read_all",
    "project.write",
    "project.assignments.complete",
    "project.export",
  ]),
  role(3, "Requester", ["project.read", "project.write", "project.assignments.complete"]),
];

const meta = {
  title: "Settings/Roles",
  component: RolesPage,
  parameters: {
    layout: "fullscreen",
    queries: [
      [roleList.queryKey, page(roles)],
      [memberList.queryKey, page([member(1, "Avery Admin"), member(2, "Rowan Reviewer")])],
      [
        grantList.queryKey,
        page([grant(1, id(1), id(201), null), grant(2, id(2), id(202), PROJECT_ID)]),
      ],
      [
        projectList.queryKey,
        page([
          {
            id: PROJECT_ID,
            name: "Purchasing",
            slug: "purchasing",
            archived_at: null,
            created_at: at,
            updated_at: at,
          },
        ]),
      ],
      [keys.session(), administrator()],
    ],
  },
  beforeEach: () => mockApi([]),
  decorators: [withShell],
} satisfies Meta<typeof RolesPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each role by name, one line of what it allows, and how many hold it; an organization role says so. */
export const List: Story = {
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Roles" }));
    await expect(
      list.getByText("Administers the organization. Granted across the organization only."),
    ).toBeVisible();
    await expect(list.getByText("Decides what they are asked and reads every case.")).toBeVisible();
    await expect(
      list.getByText("Decides what they are asked and reads their own cases."),
    ).toBeVisible();
  },
};

/** Enter opens a role: every permission in a sentence, and who holds it where. */
export const Opened: Story = {
  play: async ({ canvas, userEvent }) => {
    const row = canvas.getByText("Approver").closest("[aria-expanded]") as HTMLElement;
    row.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(row).toHaveAttribute("aria-expanded", "true"));
    const allows = within(canvas.getByRole("list", { name: "What Approver allows" }));
    await expect(
      allows.getByText("Reads every case of a project, not only their own."),
    ).toBeVisible();
    await expect(canvas.getByText("Held by Rowan Reviewer in Purchasing.")).toBeVisible();
  },
};

/** The roles as the server reads them again once Approver's export is taken away. */
const approverWithoutExport = role(2, "Approver", [
  "project.read",
  "project.cases.read_all",
  "project.write",
  "project.assignments.complete",
]);
let switched: Record<string, unknown> | undefined;
/** Whether the server answered the box's save, so its read again leaves export out. */
let exportTaken = false;
/** Answers the held save of the box when the story says. */
let answerExport: (response: Response) => void = () => {};
/** The box's save, held until the story answers it, and the roles read again after. */
const holdExport = () => {
  switched = undefined;
  exportTaken = false;
  mockApi([
    [
      /PATCH \/api\/v1\/roles\/[^/]+$/,
      (_request, body) => {
        switched = body;
        return new Promise<Response>((resolve) => {
          answerExport = resolve;
        });
      },
    ],
    // Read again after the answer: Approver without export once that was answered, else as it was.
    [
      /GET \/api\/v1\/roles/,
      () =>
        json(
          200,
          page(
            exportTaken
              ? roles.map((r) => (r.id === approverWithoutExport.id ? approverWithoutExport : r))
              : roles,
          ),
        ),
    ],
  ]);
};
/** Opens Approver and presses its box, held: the change being saved shows at once (D-2). */
const pressExport = async ({
  canvas,
  userEvent,
}: Pick<Parameters<NonNullable<Story["play"]>>[0], "canvas" | "userEvent">) => {
  await userEvent.click(canvas.getByText("Approver"));
  const box = await canvas.findByRole("checkbox", { name: /Export lists as CSV/ });
  await expect(box).toBeChecked();
  await userEvent.click(box);
  await waitFor(() => expect(box).toHaveAccessibleDescription("Saving…"));
  await expect(box).not.toBeChecked();
  await expect(box).toHaveAttribute("aria-disabled", "true");
  await expect(box).toHaveFocus();
  await waitFor(() => expect(switched).toEqual({ permissions: { "project.export": false } }));
  return box;
};

/**
 * An administrator takes export from a role (owner, 27 October): the box shows the change being
 * saved at once, greyed, with "Saving…" (D-2), then what the server answered.
 */
export const ExportSwitched: Story = {
  beforeEach: holdExport,
  play: async (context) => {
    const box = await pressExport(context);
    exportTaken = true;
    answerExport(json(200, approverWithoutExport));
    await waitFor(() => expect(box).not.toHaveAccessibleDescription("Saving…"));
    await expect(box).not.toBeChecked();
  },
};

/** Refused, the box shows the stored choice again, with the server's sentence. */
export const ExportRefused: Story = {
  beforeEach: holdExport,
  play: async (context) => {
    const box = await pressExport(context);
    answerExport(json(400, failure("invalid", "Sentinel the role was not changed.")));
    await expect(
      await context.canvas.findByText("Sentinel the role was not changed."),
    ).toBeVisible();
    await expect(box).toBeChecked();
    await expect(box).toHaveFocus();
  },
};

/** Admin holds every permission, so its box is held on, saying why. */
export const ExportHeldForAdmin: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Admin"));
    const box = await canvas.findByRole("checkbox", { name: /Export lists as CSV/ });
    await expect(box).toHaveAttribute("aria-disabled", "true");
    await expect(box).toHaveAccessibleDescription("Admin holds every permission.");
  },
};

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rows.rowStandardStories(
  "Roles",
  { lines: "two" },
  // Each row is its Collapsible's trigger, which names itself so.
  '[data-slot="collapsible-trigger"]',
);
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;
