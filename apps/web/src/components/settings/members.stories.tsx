import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { expect, waitFor, within } from "storybook/test";
import { GlobalKeys } from "@/components/shell/shortcut-help";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import {
  grantList,
  installationList,
  memberList,
  type Participant,
  participantList,
  projectList,
  roleList,
} from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  administrator,
  mockApi,
  offline,
  offlineInMenu,
  PROJECT_ID,
  page,
  people,
  projectAdministrator,
  purchasing,
  type Route,
  session,
  withShell,
  withToaster,
} from "@/testing/stories";
import { MembersPage } from "./members";
import { SettingsLoading } from "./settings-layout";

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
  email_state: null as Member["email_state"],
  joined_at: status === "invited" ? null : at,
  last_seen_at: status === "active" ? at : null,
  away_until: null as string | null,
  invited_at: status === "invited" ? at : (null as string | null),
});
const ada = { ...member(1, people.ada.name, "approver@example.com"), actor_id: people.ada.id };
const everyone = [
  { ...member(2, "Rowan Reviewer", "reviewer@example.com"), email_state: "bounced" as const },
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
  role(4, "Project admin", ["project.read", "project.manage"]),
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
  grant(5, ada.id, id(204), PROJECT_ID),
];
type Grant = (typeof grants)[number];

const queries = (members: Member[], reader = administrator()) => [
  [memberList.queryKey, page(members)],
  [roleList.queryKey, page(roles)],
  [grantList.queryKey, page(grants)],
  [projectList.queryKey, page(projects)],
  [installationList.queryKey, page([])],
  [keys.session(), reader],
];

/** The reads the page makes again after a write, answered as the story says, behind its writes. */
const api =
  (writes: Route[] = [], after: { members?: Member[]; grants?: Grant[] } = {}) =>
  () =>
    mockApi([
      ...writes,
      [/GET \/api\/v1\/members/, () => json(200, page(after.members ?? everyone))],
      [/GET \/api\/v1\/roles/, () => json(200, page(roles))],
      [/GET \/api\/v1\/role-grants/, () => json(200, page(after.grants ?? grants))],
      [/GET \/api\/v1\/projects/, () => json(200, page(projects))],
      [/GET \/api\/v1\/whoami/, () => json(200, administrator())],
      [/GET \/api\/v1\/installations/, () => json(200, page([]))],
    ]);

const meta = {
  title: "Settings/Members",
  component: MembersPage,
  parameters: { layout: "fullscreen", queries: queries(everyone) },
  beforeEach: api(),
  decorators: [withShell, withToaster],
} satisfies Meta<typeof MembersPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const rows = (canvas: HTMLElement) =>
  within(canvas)
    .getAllByRole("listitem")
    .filter((li) => li.id.startsWith("member-"));
const rowOf = (memberId: string) => document.getElementById(`member-${memberId}`) as HTMLElement;
/** The row's focusable line, which the keys move through. */
const lineOf = (memberId: string) => rowOf(memberId).firstElementChild as HTMLElement;
const body = within(document.body);
type Play = NonNullable<Story["play"]>;
type Context = Parameters<Play>[0];
/** Opens the invite dialog from the header (review S8: a layer over the page). */
const openInvite = async ({ canvas, userEvent }: Pick<Context, "canvas" | "userEvent">) => {
  await userEvent.click(canvas.getByRole("button", { name: "Invite", expanded: false }));
  return settled(await body.findByRole("form", { name: "Invite people" }));
};
/** A layer once its opening has settled, so what it shows is visible. */
const settled = async (layer: HTMLElement) => {
  await waitFor(() => expect(layer).toBeVisible());
  await new Promise((resolve) => setTimeout(resolve, 250));
  return within(layer);
};
/** The question a row's act asks first, over the page. */
const question = async () => settled(await body.findByRole("alertdialog"));
/** Opens a member's "..." menu and chooses `item`. */
const choose = async (userEvent: Context["userEvent"], name: string, item: string | RegExp) => {
  // A menu still closing covers the page for a moment.
  await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
  await userEvent.click(within(document.body).getByRole("button", { name: `Actions for ${name}` }));
  await userEvent.click(await body.findByRole("menuitem", { name: item }));
};

/**
 * Members as a table grouped Active, Invited, and Removed, each with their roles, when they joined,
 * and when they were last seen; the reader marked; a grant in a project the reader cannot see left
 * out. j moves through the rows, and Enter opens the row's menu, never a control.
 */
export const Table: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvas.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(
      expect.arrayContaining(["Active 2", "Invited 1", "Removed 1"]),
    );
    await expect(rows(canvasElement).map((row) => row.textContent)).toEqual([
      expect.stringMatching(
        /^Ada Approver \(you\)approver@example\.com.*Admin across the organization/,
      ),
      expect.stringMatching(/^Rowan Reviewer.*Approver in Purchasing/),
      expect.stringMatching(/^Pat Planner.*Invited .*Requester in Facilities.*Not yet.*Never/),
      expect.stringMatching(/^Quinn Former.*No roles/),
    ]);
    const rowan = rowOf(id(2));
    await expect(rowan).not.toHaveTextContent(/Requester|across the organization/);
    // No control at rest on a grant line: every act is in the row's menu.
    await expect(within(rowan).queryAllByRole("button", { name: /^Revoke/ })).toEqual([]);
    lineOf(ada.id).focus();
    await userEvent.keyboard("j");
    await expect(lineOf(id(2))).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const menu = await body.findByRole("menu");
    await expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Grant a role", "Revoke Approver in Purchasing", "Remove"]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
  },
};

let revoked = 0;
/** j, Enter, Enter revokes nothing: Enter opens the menu, and nothing is chosen in it (SA-1). */
export const EnterNeverRevokes: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/role-grants\/[^/]+\/revoke$/,
      () => {
        revoked += 1;
        return json(200, { ...grant(2, id(2), id(202), PROJECT_ID), revoked_at: at });
      },
    ],
  ]),
  play: async ({ userEvent }) => {
    revoked = 0;
    lineOf(ada.id).focus();
    await userEvent.keyboard("j{Enter}{Enter}");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(revoked).toBe(0);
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

/** Search by name or email and the status filter, each in the address, with a way back from none. */
export const SearchAndFilter: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.type(canvas.getByRole("searchbox", { name: "Search members" }), "rowan");
    await waitFor(() => expect(rows(canvasElement)).toHaveLength(1));
    await userEvent.clear(canvas.getByRole("searchbox", { name: "Search members" }));
    await userEvent.type(canvas.getByRole("searchbox", { name: "Search members" }), "nobody");
    await expect(await canvas.findByText(/No members match/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear search and filters" }));
    await waitFor(() => expect(rows(canvasElement)).toHaveLength(4));
  },
};

/** One who grants roles in a project but may not remove members: Invite and Grant a role, no Remove. */
export const ProjectAdministrator: Story = {
  parameters: { queries: queries(everyone, projectAdministrator()) },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("button", { name: "Invite" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Export CSV" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Rowan Reviewer" }));
    await expect(await body.findByRole("menuitem", { name: "Grant a role" })).toBeInTheDocument();
    await expect(body.queryByRole("menuitem", { name: "Remove" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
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
    await expect(canvas.queryByRole("button", { name: "Invite" })).toBeNull();
    await expect(canvas.queryAllByRole("button", { name: /^Actions for/ })).toEqual([]);
  },
};

export const Loading: StoryObj = { render: () => <SettingsLoading section="Members" /> };

let invited: Record<string, unknown>[] = [];
/** Each problem the server names shows at its field, and focus goes to the first. */
export const InviteProblems: Story = {
  beforeEach: api([
    [
      // The browser refuses the empty address at once and sends the same request as a dry run,
      // whose problem at Where only the server finds (owner, 24 October).
      /POST \/api\/v1\/members(\?dry_run=true)?$/,
      (_request, body) => {
        invited = [body as Record<string, unknown>];
        return json(
          400,
          failure("invalid", "2 fields need changes.", {
            issues: [
              { path: ["email"], message: "Sentinel enter an email address." },
              {
                path: ["grants", 0, "project_id"],
                message: "Sentinel Approver is not granted in Purchasing.",
              },
            ],
          }),
        );
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await waitFor(() => expect(form.getByRole("textbox", { name: "Emails" })).toHaveFocus());
    await expect(
      within(form.getByRole("combobox", { name: "Where" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Purchasing", "Facilities", "Across the organization"]);
    await userEvent.type(form.getByRole("textbox", { name: "Name (optional)" }), "Sam Lee");
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Role" }), "Approver");
    await userEvent.click(form.getByRole("button", { name: "Invite" }));
    const email = form.getByRole("textbox", { name: "Emails" });
    await waitFor(() => expect(email).toHaveAttribute("aria-invalid", "true"));
    await waitFor(() => expect(email).toHaveFocus());
    await expect(email).toHaveAccessibleDescription("Enter an email address.");
    await expect(form.getByRole("combobox", { name: "Where" })).toHaveAccessibleDescription(
      "Sentinel Approver is not granted in Purchasing.",
    );
    await expect(invited).toEqual([
      {
        email: "",
        display_name: "Sam Lee",
        grants: [{ role_id: id(202), project_id: PROJECT_ID }],
      },
    ]);
  },
};

/**
 * A role with an organization permission is granted across the organization only (SA-4): choosing
 * Admin says what it allows under Role, sets Where to across the organization, fixes it, and says
 * why, so nothing is refused after the press; a project role frees it again.
 */
export const AdminLocksWhere: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/members$/,
      (_request, body) => {
        invited = [body as Record<string, unknown>];
        return json(201, { ...member(9, "Sam Lee", "sam@example.com", "invited") });
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    const role = form.getByRole("combobox", { name: "Role" });
    const where = form.getByRole("combobox", { name: "Where" });
    await userEvent.selectOptions(role, "Admin");
    await expect(role).toHaveAccessibleDescription("Administers the organization.");
    await expect(where).toBeDisabled();
    await expect(where).toHaveValue("");
    await expect(where).toHaveAccessibleDescription("Admin is granted across the organization.");
    await userEvent.selectOptions(role, "Project admin");
    await expect(where).toBeEnabled();
    await expect(where).toHaveValue(PROJECT_ID);
    await userEvent.selectOptions(role, "Admin");
    await userEvent.type(form.getByRole("textbox", { name: "Emails" }), "sam@example.com");
    await userEvent.click(form.getByRole("button", { name: "Invite" }));
    await waitFor(() =>
      expect(invited).toEqual([
        { email: "sam@example.com", grants: [{ role_id: id(201), project_id: null }] },
      ]),
    );
  },
};

/** A grant the reader may not give: the server's message by the form, with no reference. */
export const InviteNotPermitted: Story = {
  beforeEach: api([
    [
      // No role chosen is refused in the browser; the dry run beside it says what only the server
      // knows, which the form says too.
      /POST \/api\/v1\/members(\?dry_run=true)?$/,
      () => json(403, failure("not_permitted", "Sentinel you may not invite here.")),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await userEvent.type(form.getByRole("textbox", { name: "Emails" }), "sam@example.com");
    await userEvent.click(form.getByRole("button", { name: "Invite" }));
    await expect(await form.findByRole("alert")).toHaveTextContent(
      "Sentinel you may not invite here.",
    );
    await expect(form.queryByText(/Reference/)).toBeNull();
  },
};

const sam = member(5, "Sam Lee", "sam@example.com", "invited");
const lee = member(6, "Lee Park", "lee@example.com", "invited");
/** Invited without a name: none is sent, the form closes, and focus goes to the new member's row. */
export const Invited: Story = {
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/members$/,
        (_request, body) => {
          invited = [body as Record<string, unknown>];
          return json(201, sam);
        },
      ],
    ],
    { members: [...everyone, sam] },
  ),
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await userEvent.type(form.getByRole("textbox", { name: "Emails" }), "sam@example.com");
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Role" }), "Approver");
    await userEvent.click(form.getByRole("button", { name: "Invite" }));
    await waitFor(() => expect(lineOf(sam.id)).toHaveFocus(), { timeout: 4000 });
    await expect(invited[0]).not.toHaveProperty("display_name");
    await waitFor(() => expect(body.queryByRole("form", { name: "Invite people" })).toBeNull());
  },
};

/**
 * Several addresses at once, each its own invitation: one refused stays in the field with the
 * server's sentence, the other invited and said in a toast.
 */
export const InviteSeveral: Story = {
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/members$/,
        (_request, body) =>
          (body as { email: string }).email === "lee@example.com"
            ? json(201, lee)
            : json(409, failure("conflict", "Sentinel Rowan Reviewer is already a member.")),
      ],
    ],
    { members: [...everyone, lee] },
  ),
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    const emails = form.getByRole("textbox", { name: "Emails" });
    await userEvent.type(emails, "lee@example.com, reviewer@example.com");
    await expect(form.getByRole("textbox", { name: "Name (optional)" })).toBeDisabled();
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Role" }), "Approver");
    await userEvent.click(form.getByRole("button", { name: "Invite" }));
    // Each address is sent in turn, each read again after, so this waits on several round trips.
    await waitFor(() => expect(emails).toHaveValue("reviewer@example.com"), { timeout: 4000 });
    await expect(emails).toHaveAccessibleDescription(
      "reviewer@example.com: Sentinel Rowan Reviewer is already a member.",
    );
    await expect(await body.findByText("Invited 1 person")).toBeVisible();
  },
};

/** Escape closes the invite dialog, keeping what was typed, and focus returns to Invite. */
export const InviteEscape: Story = {
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await waitFor(() => expect(form.getByRole("textbox", { name: "Emails" })).toHaveFocus());
    await userEvent.type(form.getByRole("textbox", { name: "Emails" }), "kept@example.com");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("form", { name: "Invite people" })).toBeNull());
    await waitFor(() => expect(canvas.getByRole("button", { name: "Invite" })).toHaveFocus());
    const again = await openInvite({ canvas, userEvent });
    await expect(again.getByRole("textbox", { name: "Emails" })).toHaveValue("kept@example.com");
  },
};

/** The grant dialog, from the row's menu, names each problem at its field; Cancel returns to the row. */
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
    await choose(userEvent, "Rowan Reviewer", "Grant a role");
    const dialog = within(
      await body.findByRole("form", { name: "Grant a role to Rowan Reviewer" }),
    );
    const role = dialog.getByRole("combobox", { name: "Role" });
    await waitFor(() => expect(role).toHaveFocus());
    await userEvent.click(dialog.getByRole("button", { name: "Grant" }));
    // Found in the browser, in the contract's words (owner, 24 October).
    await waitFor(() => expect(role).toHaveAccessibleDescription("Choose a role."));
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(lineOf(id(2))).toHaveFocus());
  },
};

/** Remove asks first in a dialog with the registry's sentence, Cancel has focus, and Escape returns to the row. */
export const ConfirmRemove: Story = {
  play: async ({ canvasElement, userEvent }) => {
    await choose(userEvent, "Rowan Reviewer", "Remove");
    const asked = await question();
    await expect(
      asked.getByText(
        "Remove this member. Their roles are revoked and they can no longer sign in.",
      ),
    ).toBeVisible();
    await waitFor(() => expect(asked.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await expect(rows(canvasElement)).toHaveLength(4);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(lineOf(id(2))).toHaveFocus());
  },
};

/** Removed: the row moves to Removed once the list is read again. */
export const Removed: Story = {
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/members\/[^/]+\/remove$/,
        () => json(200, member(2, "Rowan Reviewer", "reviewer@example.com", "removed")),
      ],
    ],
    {
      members: everyone.map((m) =>
        m.id === id(2) ? member(2, "Rowan Reviewer", "reviewer@example.com", "removed") : m,
      ),
    },
  ),
  play: async ({ canvas, userEvent }) => {
    await choose(userEvent, "Rowan Reviewer", "Remove");
    await userEvent.click((await question()).getByRole("button", { name: "Remove member" }));
    await waitFor(() => expect(canvas.getByRole("heading", { name: "Removed 2" })).toBeVisible());
  },
};

let regranted: Record<string, unknown> | undefined;
/**
 * Revoke, from the menu, is made at once and said in a toast whose Undo grants the same role in the
 * same place again, with why (SA-1).
 */
export const RevokedWithUndo: Story = {
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/role-grants\/[^/]+\/revoke$/,
        () => json(200, { ...grant(2, id(2), id(202), PROJECT_ID), revoked_at: at }),
      ],
      [
        /POST \/api\/v1\/role-grants$/,
        (_request, body) => {
          regranted = body as Record<string, unknown>;
          return json(200, grant(5, id(2), id(202), PROJECT_ID));
        },
      ],
    ],
    { grants: grants.filter((g) => g.id !== id(402)) },
  ),
  play: async ({ userEvent }) => {
    await choose(userEvent, "Rowan Reviewer", "Revoke Approver in Purchasing");
    // The revoke asks first over the page, with an optional reason, Cancel taking focus.
    const asked = await question();
    await waitFor(() => expect(asked.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await userEvent.type(asked.getByRole("textbox", { name: "Reason (optional)" }), "Moved{Enter}");
    await expect(
      await body.findByText("Revoked Approver in Purchasing from Rowan Reviewer"),
    ).toBeVisible();
    await waitFor(() =>
      expect(within(rowOf(id(2))).queryByText("Approver in Purchasing")).toBeNull(),
    );
    await userEvent.click(body.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(regranted).toEqual({
        member_id: id(2),
        role_id: id(202),
        project_id: PROJECT_ID,
        reason: "Undo of the revoke a moment before.",
      }),
    );
    // Undone, focus is back on the member's row.
    await waitFor(() => expect(lineOf(id(2))).toHaveFocus());
  },
};

/**
 * The reader's own organization-wide administration confirms first, since once revoked they could
 * not undo it; a refusal, the last administrator, shows under the confirmation.
 */
export const OwnAdministration: Story = {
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
    await choose(userEvent, "Ada Approver", "Revoke Admin across the organization");
    const asked = await question();
    await expect(
      asked.getByText("Revoke this role. You cannot grant it back yourself once it is gone."),
    ).toBeVisible();
    await waitFor(() => expect(asked.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await userEvent.click(asked.getByRole("button", { name: "Revoke" }));
    await expect(await asked.findByRole("alert")).toHaveTextContent(
      "Sentinel this would leave no active member who can manage members.",
    );
    await expect(asked.queryByText(/Reference/)).toBeNull();
  },
};

/** An invitation is sent again with the grants it has, said in a toast; Cancel invitation confirms. */
export const Invitation: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/members$/,
      (_request, body) => {
        invited = [body as Record<string, unknown>];
        return json(201, member(4, "Pat Planner", "pat@example.com", "invited"));
      },
    ],
  ]),
  play: async ({ userEvent }) => {
    await choose(userEvent, "Pat Planner", "Resend invitation");
    await expect(await body.findByText("Invitation sent again to pat@example.com")).toBeVisible();
    await expect(invited).toEqual([
      {
        email: "pat@example.com",
        display_name: "Pat Planner",
        grants: [{ role_id: id(203), project_id: FACILITIES }],
      },
    ]);
    await choose(userEvent, "Pat Planner", "Cancel invitation");
    await expect(
      (await question()).getByRole("button", { name: "Cancel invitation" }),
    ).toBeVisible();
  },
};

/** A removed member is invited again from their row: the form opens with their address and name. */
export const InviteAgain: Story = {
  play: async ({ userEvent }) => {
    await choose(userEvent, "Quinn Former", "Invite again");
    const form = within(await body.findByRole("form", { name: "Invite people" }));
    await expect(form.getByRole("textbox", { name: "Emails" })).toHaveValue("quinn@example.com");
    await expect(form.getByRole("textbox", { name: "Name (optional)" })).toHaveValue(
      "Quinn Former",
    );
  },
};

/** Away: the member's row says until when, from their delegation in force (SA-6). */
export const Away: Story = {
  parameters: {
    queries: queries(
      everyone.map((m) => (m.id === id(2) ? { ...m, away_until: "2026-10-25T00:00:00.000Z" } : m)),
    ),
  },
  play: async () => {
    await expect(rowOf(id(2))).toHaveTextContent("Away until 24 October 2026");
  },
};

let exported: Record<string, unknown> | undefined;
/** Export CSV sends the table's search and filter, and says how many it exported. */
export const Export: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/members\/export$/,
      (_request, body) => {
        exported = body as Record<string, unknown>;
        return json(200, { filename: "members-2026-10-21.csv", csv: "Name\r\n", count: 2 });
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Export CSV" }));
    await expect(await body.findByText("Exported 2 members")).toBeVisible();
    await expect(exported).toEqual({});
  },
};

/** Offline, the page says so; the menu's writes are disabled with why, and Invite names it. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas, userEvent }) => {
    const why = await offlineInMenu(
      canvas,
      userEvent,
      "Actions for Rowan Reviewer",
      /Revoke Approver in Purchasing/,
    );
    const form = await openInvite({ canvas, userEvent });
    await expect(form.getByRole("button", { name: "Invite" })).toHaveAccessibleDescription(why);
  },
};

/** At 390 px each member is one block with its menu button, the form stacks at touch size, and nothing scrolls sideways. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByRole("button", { name: "Actions for Rowan Reviewer" }).getBoundingClientRect()
        .height,
    ).toBe(44);
    const form = await openInvite({ canvas, userEvent });
    await expect(form.getByRole("button", { name: "Invite" }).getBoundingClientRect().height).toBe(
      44,
    );
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

/**
 * The page's action is in the registry (SET-X1): "?" lists Invite people with C, C opens the invite
 * form, and Shift with F10 opens the current row's menu, as a right press does.
 */
export const Keys: Story = {
  decorators: [
    (Story: () => ReactNode) => (
      <>
        <GlobalKeys project={purchasing()} projects={[purchasing()]} session={administrator()} />
        <Story />
      </>
    ),
  ],
  play: async ({ userEvent }) => {
    lineOf(id(2)).focus();
    await userEvent.keyboard("?");
    const help = within(await body.findByRole("dialog", { name: "Keyboard shortcuts" }));
    await expect(await help.findByText("Invite people")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("dialog")).toBeNull());
    lineOf(id(2)).focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await expect(await body.findByRole("menuitem", { name: "Grant a role" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
    lineOf(id(2)).focus();
    await userEvent.keyboard("c");
    const opened = await body.findByRole("form", { name: "Invite people" });
    await waitFor(() => expect(opened).toBeVisible());
  },
};

const ownProjectAdmin = grants[4] as Grant;
/**
 * A project administrator revoking their own Project admin is asked first too, and its toast has
 * no Undo, which could not succeed, saying how it comes back; they read when members joined, not
 * when they were last seen (wave 7 review, S2 and S3).
 */
export const OwnProjectAdministration: Story = {
  parameters: { queries: queries(everyone, projectAdministrator()) },
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/role-grants\/[^/]+\/revoke$/,
        () => json(200, { ...ownProjectAdmin, revoked_at: at }),
      ],
    ],
    { grants: grants.filter((g) => g.id !== ownProjectAdmin.id) },
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByText("Last seen")).toBeNull();
    await choose(userEvent, "Ada Approver", "Revoke Project admin in Purchasing");
    const asked = await question();
    await expect(
      asked.getByText("Revoke this role. You cannot grant it back yourself once it is gone."),
    ).toBeVisible();
    await userEvent.click(asked.getByRole("button", { name: "Revoke" }));
    await expect(
      await body.findByText(
        "Revoked Project admin in Purchasing from you. Someone who manages members can grant it again.",
      ),
    ).toBeVisible();
    await expect(body.queryByRole("button", { name: "Undo" })).toBeNull();
  },
};

const participant = (n: number, name: string, party: string, extra: Partial<Participant> = {}) =>
  ({
    actor_id: id(600 + n),
    display_name: name,
    email: `${name.split(" ")[0]?.toLowerCase()}@${party.split(" ")[0]?.toLowerCase()}.example`,
    party_record_id: id(700 + n),
    party_name: party,
    invited_by_actor_id: people.ada.id,
    invited_at: at,
    last_acted_at: null,
    last_asked_at: "2026-10-19T09:00:00.000Z",
    disabled_at: null,
    disabled_by_actor_id: null,
    email_state: null,
    disabling: {
      open_cases: 1,
      unasked_cases: 1,
      confirmation: `Sentinel disable confirmation for ${name}.`,
    },
    ...extra,
  }) satisfies Participant;
const outside = [
  participant(1, "Nora Vance", "Ferncliff Housing Alliance"),
  participant(2, "Owen Pruitt", "Marrow Hill Senior Services", {
    disabled_at: at,
    disabling: null,
    last_asked_at: null,
  }),
];

/**
 * The people outside the organization after the members (SET-X4), as Slack's admin lists its
 * guests: each with their party and when a case last asked them, the disabled muted; Disable, in
 * the row's menu, asks first with the server's sentence and is sent once confirmed, with no Undo.
 */
export const OutsideParticipants: Story = {
  parameters: {
    queries: [...queries(everyone), [participantList.queryKey, page(outside)]],
  },
  beforeEach: api([
    [
      /POST \/api\/v1\/participants\/[^/]+\/disable$/,
      () => json(200, { ...outside[0], disabled_at: at, disabling: undefined }),
    ],
    [/GET \/api\/v1\/participants/, () => json(200, page(outside))],
  ]),
  play: async ({ canvas, userEvent }) => {
    const group = within(canvas.getByRole("list", { name: "Outside participants" }));
    await expect(group.getByText("Ferncliff Housing Alliance")).toBeVisible();
    await expect(group.getByText(/^Last asked/)).toBeVisible();
    await expect(group.getByText("Disabled")).toBeVisible();
    await userEvent.click(group.getByRole("button", { name: "Actions for Nora Vance" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Disable" }));
    const confirm = await question();
    await expect(confirm.getByText("Sentinel disable confirmation for Nora Vance.")).toBeVisible();
    await userEvent.click(confirm.getByRole("button", { name: "Disable" }));
    await expect(
      await body.findByText("Disabled Nora Vance. Their links no longer work."),
    ).toBeVisible();
    await expect(body.queryByRole("button", { name: "Undo" })).toBeNull();
  },
};

/** Searching the members searches the people outside too, by name, address, or party. */
export const OutsideParticipantsSearched: Story = {
  parameters: {
    url: "/settings/members?q=Marrow",
    queries: [...queries(everyone), [participantList.queryKey, page(outside)]],
  },
  play: async ({ canvas }) => {
    const group = within(canvas.getByRole("list", { name: "Outside participants" }));
    await expect(group.getAllByRole("listitem")).toHaveLength(1);
    await expect(group.getByText("Owen Pruitt")).toBeVisible();
  },
};
