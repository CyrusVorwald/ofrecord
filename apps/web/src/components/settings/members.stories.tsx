import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { ApiError, type Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { grantList, memberList, projectList, roleList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  administrator,
  mockApi,
  never,
  offline,
  PROJECT_ID,
  page,
  people,
  projectAdministrator,
  session,
} from "@/testing/stories";
import { MembersError, MembersPage, MembersSkeleton } from "./members";

type Member = Output<"list-members">["items"][number];
const id = (n: number) => `0190a000-0000-7000-8000-00000000a${String(n).padStart(3, "0")}`;
const at = "2026-09-20T09:00:00.000Z";

const member = (n: number, name: string, email: string, status: Member["status"] = "active") => ({
  id: id(n),
  actor_id: id(100 + n),
  email,
  display_name: name,
  status,
  created_at: at,
});
const ada = { ...member(1, people.ada.name, "approver@example.com"), actor_id: people.ada.id };
const everyone = [
  member(2, "Rowan Reviewer", "reviewer@example.com"),
  ada,
  member(3, "Quinn Former", "quinn@example.com", "removed"),
  member(4, "Pat Planner", "pat@example.com", "invited"),
];

const role = (n: number, name: string, permissions: string[]) => ({
  id: id(200 + n),
  name,
  permissions,
  is_builtin: true,
  created_at: at,
});
const roles = [
  role(1, "Admin", ["org.manage", "org.members.manage"]),
  role(2, "Approver", ["project.read"]),
  role(3, "Requester", ["project.read"]),
];
const FACILITIES = id(301);
const project = (projectId: string, name: string, archived = false) => ({
  id: projectId,
  name,
  slug: name.toLowerCase(),
  archived_at: archived ? at : null,
  created_at: at,
  updated_at: at,
});
const projects = [
  project(PROJECT_ID, "Purchasing"),
  project(FACILITIES, "Facilities"),
  project(id(302), "Retired", true),
];
const grant = (n: number, memberId: string, roleId: string, projectId: string | null) => ({
  id: id(400 + n),
  member_id: memberId,
  role_id: roleId,
  project_id: projectId,
  created_at: at,
  revoked_at: null,
});
const ADMIN_GRANT = id(401);
const grants = [
  grant(1, ada.id, id(201), null),
  grant(2, id(2), id(202), PROJECT_ID),
  grant(3, id(4), id(203), FACILITIES),
  // In a project the reader cannot see.
  grant(4, id(2), id(203), id(303)),
];
type Grant = (typeof grants)[number];

const queries = (members: Member[], reader = administrator()) => [
  [memberList.queryKey, page(members)],
  [roleList.queryKey, page(roles)],
  [grantList.queryKey, page(grants)],
  [projectList.queryKey, page(projects)],
  [keys.session(), reader],
];

type Handler = Parameters<typeof mockApi>[0][number];
/** The reads the page makes again after a write, answered as the story says, behind its writes. */
const api =
  (writes: Handler[] = [], after: { members?: Member[]; grants?: Grant[] } = {}) =>
  () =>
    mockApi([
      ...writes,
      [/GET \/api\/v1\/members/, () => json(200, page(after.members ?? everyone))],
      [/GET \/api\/v1\/roles/, () => json(200, page(roles))],
      [/GET \/api\/v1\/role-grants/, () => json(200, page(after.grants ?? grants))],
      [/GET \/api\/v1\/projects/, () => json(200, page(projects))],
      [/GET \/api\/v1\/whoami/, () => json(200, administrator())],
    ]);

const meta = {
  title: "Settings/Members",
  component: MembersPage,
  parameters: { layout: "fullscreen", queries: queries(everyone) },
  beforeEach: api(),
  decorators: [
    (Story) => (
      // The shell lays the page out in a column.
      <SidebarProvider>
        <div className="flex w-full flex-col">
          <Story />
        </div>
      </SidebarProvider>
    ),
  ],
} satisfies Meta<typeof MembersPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const rows = (canvas: HTMLElement) =>
  within(canvas)
    .getAllByRole("listitem")
    .filter((li) => li.id.startsWith("member-"));
const rowOf = (memberId: string) => document.getElementById(`member-${memberId}`) as HTMLElement;
type Play = NonNullable<Story["play"]>;
type Context = Parameters<Play>[0];
/** Opens the invite form from the header and answers the form. */
const openInvite = async ({ canvas, userEvent }: Pick<Context, "canvas" | "userEvent">) => {
  await userEvent.click(canvas.getByRole("button", { name: "Invite", expanded: false }));
  return within(canvas.getByRole("form", { name: "Invite a member" }));
};

/**
 * Members by name, the reader marked, each grant on a line of its own; invited says so, and the
 * removed are left out. Only open projects are offered, after them the organization, and j and k
 * move through the rows.
 */
export const List: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(rows(canvasElement).map((row) => row.textContent)).toEqual([
      expect.stringMatching(
        /^Ada Approver \(you\)approver@example\.com.*Admin across the organization/,
      ),
      expect.stringMatching(/^Pat Planner.*Invited.*Requester in Facilities/),
      expect.stringMatching(/^Rowan Reviewer.*Approver in Purchasing/),
    ]);
    // Rowan's grant in a project the reader cannot see is left out.
    const rowan = rowOf(id(2));
    await expect(rowan).not.toHaveTextContent(/Requester|across the organization/);
    await expect(within(rowan).getAllByRole("button", { name: /^Revoke/ })).toHaveLength(1);
    const form = await openInvite({ canvas, userEvent });
    await expect(form.getByRole("textbox", { name: "Email" })).toHaveFocus();
    await expect(
      within(form.getByRole("combobox", { name: "Where" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Purchasing", "Facilities", "Across the organization"]);
    const [first, second] = rows(canvasElement);
    first?.focus();
    await userEvent.keyboard("j");
    await expect(second).toHaveFocus();
    // Enter goes to the row's first control.
    await userEvent.keyboard("{Enter}");
    await expect(
      within(second as HTMLElement).getByRole("button", { name: "Revoke Requester in Facilities" }),
    ).toHaveFocus();
  },
};

/** The reader alone, since an administrator is always a member. */
export const Alone: Story = {
  parameters: { queries: queries([ada]) },
  beforeEach: api([], { members: [ada] }),
  play: async ({ canvasElement }) => {
    await expect(rows(canvasElement)).toHaveLength(1);
  },
};

/** One who grants roles in a project but may not remove members: Invite and Grant a role, no Remove. */
export const ProjectAdministrator: Story = {
  parameters: { queries: queries(everyone, projectAdministrator()) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Invite" })).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Grant a role to Rowan Reviewer" }),
    ).toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: "Remove Rowan Reviewer" })).toBeNull();
  },
};

/** One who manages definitions alone reads the members and changes nothing. */
export const DefinitionsOnly: Story = {
  parameters: {
    queries: queries(
      everyone,
      session(people.ada, { organization: ["org.definitions.manage"], projects: {} }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(
      canvas
        .queryAllByRole("button")
        .filter((b) => /^(Invite|Revoke|Grant a role|Remove)/.test(b.textContent ?? "")),
    ).toEqual([]);
  },
};

export const Loading: StoryObj = { render: () => <MembersSkeleton /> };

/** The lists could not be read: why, with the request's reference. */
export const ReadFailed: StoryObj = {
  render: () => (
    <MembersError
      error={
        new ApiError(500, {
          error: { code: "internal", message: "Sentinel the list failed.", request_id: "req-9" },
        })
      }
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel the list failed.")).toBeVisible();
    await expect(canvas.getByText("req-9")).toBeVisible();
  },
};

let invited: Record<string, unknown> | undefined;
/** Each problem the server names shows at its field, and focus goes to the first. */
export const InviteProblems: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/members$/,
      (_request, body) => {
        invited = body;
        return json(
          400,
          failure("invalid", "2 fields need changes.", {
            issues: [
              { path: ["email"], message: "Sentinel enter an email address." },
              {
                path: ["grants", 0, "project_id"],
                message: "Sentinel Admin is granted across the organization.",
              },
            ],
          }),
        );
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await userEvent.type(form.getByRole("textbox", { name: "Name" }), "Sam Lee");
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Role" }), "Admin");
    await userEvent.click(form.getByRole("button", { name: "Invite" }));
    const email = form.getByRole("textbox", { name: "Email" });
    await waitFor(() => expect(email).toHaveAttribute("aria-invalid", "true"));
    await expect(email).toHaveFocus();
    await expect(email).toHaveAccessibleDescription("Sentinel enter an email address.");
    await expect(form.getByRole("combobox", { name: "Where" })).toHaveAccessibleDescription(
      "Sentinel Admin is granted across the organization.",
    );
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(invited).toEqual({
      email: "",
      display_name: "Sam Lee",
      grants: [{ role_id: id(201), project_id: PROJECT_ID }],
    });
  },
};

/** A grant the reader may not give: the server's message by the form, with no reference. */
export const InviteNotPermitted: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/members$/,
      () => json(403, failure("not_permitted", "Sentinel you may not invite here.")),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await userEvent.type(form.getByRole("textbox", { name: "Email" }), "sam@example.com");
    await userEvent.click(form.getByRole("button", { name: "Invite" }));
    await expect(await form.findByRole("alert")).toHaveTextContent(
      "Sentinel you may not invite here.",
    );
    await expect(form.queryByText(/Reference/)).toBeNull();
  },
};

/** An active member's email: the server's message in place, by the form, with no reference. */
export const AlreadyAMember: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/members$/,
      () => json(409, failure("conflict", "Sentinel Rowan Reviewer is already a member.")),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await userEvent.type(form.getByRole("textbox", { name: "Email" }), "reviewer@example.com");
    await userEvent.type(form.getByRole("textbox", { name: "Name" }), "Rowan");
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Role" }), "Approver");
    await userEvent.click(form.getByRole("button", { name: "Invite" }));
    await expect(await form.findByRole("alert")).toHaveTextContent(
      "Sentinel Rowan Reviewer is already a member.",
    );
    await expect(form.queryByText(/Reference/)).toBeNull();
  },
};

const sam = member(5, "Sam Lee", "sam@example.com", "invited");
/** Invited: the form closes, and focus goes to the new member's row once it is read. */
export const Invited: Story = {
  beforeEach: api([[/POST \/api\/v1\/members$/, () => json(201, sam)]], {
    members: [...everyone, sam],
  }),
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await userEvent.type(form.getByRole("textbox", { name: "Email" }), "sam@example.com");
    await userEvent.type(form.getByRole("textbox", { name: "Name" }), "Sam Lee");
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Role" }), "Approver");
    await userEvent.click(form.getByRole("button", { name: "Invite" }));
    await waitFor(() => expect(rowOf(sam.id)).toHaveFocus());
    await expect(canvas.queryByRole("form", { name: "Invite a member" })).toBeNull();
  },
};

/** Escape closes the invite form, and focus returns to Invite. */
export const InviteEscape: Story = {
  play: async ({ canvas, userEvent }) => {
    await openInvite({ canvas, userEvent });
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByRole("form", { name: "Invite a member" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Invite" })).toHaveFocus();
  },
};

/** The grant form names each problem at its field; Cancel returns focus to the row. */
export const GrantProblems: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/role-grants$/,
      () =>
        json(
          400,
          failure("invalid", "Sentinel choose a role.", {
            issues: [{ path: ["role_id"], message: "Sentinel choose a role." }],
          }),
        ),
    ],
  ]),
  play: async ({ userEvent }) => {
    const rowan = within(rowOf(id(2)));
    await userEvent.click(rowan.getByRole("button", { name: "Grant a role to Rowan Reviewer" }));
    const role = rowan.getByRole("combobox", { name: "Role" });
    await expect(role).toHaveFocus();
    await userEvent.click(rowan.getByRole("button", { name: "Grant" }));
    await waitFor(() => expect(role).toHaveAccessibleDescription("Sentinel choose a role."));
    await expect(role).toHaveAttribute("aria-invalid", "true");
    await userEvent.click(rowan.getByRole("button", { name: "Cancel" }));
    await expect(rowOf(id(2))).toHaveFocus();
  },
};

/** Remove confirms in place with the registry's sentence, Cancel has focus, and Escape returns to the row. */
export const ConfirmRemove: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const rowan = within(rowOf(id(2)));
    await userEvent.click(rowan.getByRole("button", { name: "Remove Rowan Reviewer" }));
    await expect(
      rowan.getByText(
        "Remove this member. Their roles are revoked and they can no longer sign in.",
      ),
    ).toBeVisible();
    await expect(rowan.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await expect(rows(canvasElement)).toHaveLength(3);
    await userEvent.keyboard("{Escape}");
    await expect(rowan.queryByRole("button", { name: "Cancel" })).toBeNull();
    await expect(rowOf(id(2))).toHaveFocus();
  },
};

/** A removal on its way: the button says so, and cannot be pressed again. */
export const Removing: Story = {
  beforeEach: api([[/POST \/api\/v1\/members\/[^/]+\/remove$/, never]]),
  play: async ({ userEvent }) => {
    const rowan = within(rowOf(id(2)));
    await userEvent.click(rowan.getByRole("button", { name: "Remove Rowan Reviewer" }));
    await userEvent.click(rowan.getByRole("button", { name: "Remove member" }));
    const sending = rowan.getByRole("button", { name: "Sending" });
    await expect(sending).toHaveAttribute("aria-busy", "true");
    await expect(sending).toHaveAttribute("aria-disabled", "true");
  },
};

/** Removed: the row is gone, and focus goes to its neighbour. */
export const Removed: Story = {
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/members\/[^/]+\/remove$/,
        () => json(200, member(2, "Rowan Reviewer", "reviewer@example.com", "removed")),
      ],
    ],
    { members: everyone.filter((m) => m.id !== id(2)) },
  ),
  play: async ({ canvasElement, userEvent }) => {
    const rowan = within(rowOf(id(2)));
    await userEvent.click(rowan.getByRole("button", { name: "Remove Rowan Reviewer" }));
    await userEvent.click(rowan.getByRole("button", { name: "Remove member" }));
    await waitFor(() => expect(rows(canvasElement)).toHaveLength(2));
    await expect(rowOf(id(4))).toHaveFocus();
  },
};

/** Revoked in one press: the line is gone, and focus returns to the row. */
export const Revoked: Story = {
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/role-grants\/[^/]+\/revoke$/,
        () => json(200, { ...grant(2, id(2), id(202), PROJECT_ID), revoked_at: at }),
      ],
    ],
    { grants: grants.filter((g) => g.id !== id(402)) },
  ),
  play: async ({ userEvent }) => {
    const rowan = within(rowOf(id(2)));
    await userEvent.click(rowan.getByRole("button", { name: "Revoke Approver in Purchasing" }));
    await waitFor(() => expect(rowan.queryByText("Approver in Purchasing")).toBeNull());
    await expect(rowOf(id(2))).toHaveFocus();
  },
};

/** Revoking the last administrator: the refusal shows under the line that asked. */
export const LastAdministrator: Story = {
  beforeEach: api([
    [
      new RegExp(`POST /api/v1/role-grants/${ADMIN_GRANT}/revoke$`),
      () =>
        json(
          422,
          failure("refused", "Sentinel this would leave no active member who can manage members.", {
            refusal: { code: "last-administrator", message: "Sentinel refusal." },
          }),
        ),
    ],
  ]),
  play: async ({ userEvent }) => {
    const row = within(rowOf(ada.id));
    await userEvent.click(
      row.getByRole("button", { name: "Revoke Admin across the organization" }),
    );
    await expect(await row.findByRole("alert")).toHaveTextContent(
      "Sentinel this would leave no active member who can manage members.",
    );
    // The reader's own answer to act on, so no reference.
    await expect(row.queryByText(/Reference/)).toBeNull();
  },
};

/** Offline, the page says so and each write's button is disabled and names why. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas, userEvent }) => {
    const why = "You are offline. Changes to members need a connection.";
    await expect(canvas.getByText(why)).toBeVisible();
    const revoke = canvas.getByRole("button", { name: "Revoke Approver in Purchasing" });
    await expect(revoke).toHaveAttribute("aria-disabled", "true");
    await expect(revoke).toHaveAccessibleDescription(why);
    const form = await openInvite({ canvas, userEvent });
    await expect(form.getByRole("button", { name: "Invite" })).toHaveAccessibleDescription(why);
  },
};

/** At 390 px the form stacks at touch size, the rows wrap their grant lines, and nothing scrolls sideways. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await expect(form.getByRole("button", { name: "Invite" }).getBoundingClientRect().height).toBe(
      44,
    );
    await expect(form.getByRole("textbox", { name: "Email" }).getBoundingClientRect().height).toBe(
      44,
    );
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};
