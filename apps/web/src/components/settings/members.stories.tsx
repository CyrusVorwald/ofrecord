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
import { rowStandardStories } from "@/testing/rows";
import { settled } from "@/testing/stability";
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
  away_time_zone: null as string | null,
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

/**
 * Focus that arrived and stays: once the menu, sheet or question it came from is gone and a frame
 * has drawn, the element still has it, so no layer's own return took it after (D-1).
 */
const keepsFocus = async (element: () => HTMLElement) => {
  await waitFor(() => expect(element()).toHaveFocus());
  await waitFor(() =>
    // A layer kept mounted once closed is hidden; a toast is not one the press opened.
    expect(
      document.querySelector(
        ':is([role="menu"], [role="alertdialog"], [role="dialog"]):not([hidden], [data-slot="toast"])',
      ),
    ).toBeNull(),
  );
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await expect(element()).toHaveFocus();
};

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
/** The question a row's act asks first, over the page. */
const question = async () => settled(await body.findByRole("alertdialog"));
/** Opens a member's "..." menu and chooses `item`. */
const choose = async (userEvent: Context["userEvent"], name: string, item: string | RegExp) => {
  // A menu still closing covers the page for a moment.
  await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
  await userEvent.click(within(document.body).getByRole("button", { name: `Actions for ${name}` }));
  await userEvent.click(await body.findByRole("menuitem", { name: item }));
};

/** A grant's chip in a member's row, by the line it says. */
const chipOf = (memberId: string, line: string) =>
  within(rowOf(memberId)).getByRole("button", { name: `${line}. Change role` });
/** Opens a grant's chip and answers its menu of roles. */
const openChip = async (userEvent: Context["userEvent"], memberId: string, line: string) => {
  await userEvent.click(chipOf(memberId, line));
  return within(await body.findByRole("menu", { name: /^Roles/ }));
};

/**
 * Members as a table grouped Active, Invited, and Removed, each with their roles as chips, when
 * they joined, and when they were last seen; the reader marked; a grant in a project the reader
 * cannot see left out. j moves through the rows, and Enter opens the row's menu, never a control.
 */
export const Table: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvas.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(
      expect.arrayContaining(["Active 2", "Invited 1", "Removed 1"]),
    );
    await expect(rows(canvasElement).map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Ada Approver \(you\)approver@example\.com.*Admin · Organization/),
      expect.stringMatching(/^Rowan Reviewer.*Approver · Purchasing/),
      expect.stringMatching(/^Pat Planner.*Invited .*Requester · Facilities.*Not yet.*Never/),
      expect.stringMatching(/^Quinn Former.*No roles/),
    ]);
    const rowan = rowOf(id(2));
    await expect(rowan).not.toHaveTextContent(/Requester|Organization/);
    // A removed member's roles are no controls; another's are chips that open their roles.
    await expect(within(rowOf(id(3))).queryAllByRole("button", { name: /Change role/ })).toEqual(
      [],
    );
    await expect(chipOf(id(2), "Approver in Purchasing")).toBeVisible();
    lineOf(ada.id).focus();
    await userEvent.keyboard("j");
    await expect(lineOf(id(2))).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const menu = await body.findByRole("menu");
    await expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Open", "Change Approver in Purchasing…", "Add a role…", "Remove"]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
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

/**
 * One who grants roles in a project but may not remove members: Invite and Add a role, no Remove;
 * a grant across the organization is no control for them.
 */
export const ProjectAdministrator: Story = {
  parameters: { queries: queries(everyone, projectAdministrator()) },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("button", { name: "Invite" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Export CSV" })).toBeNull();
    await expect(
      within(rowOf(ada.id)).queryByRole("button", { name: /Admin across the organization/ }),
    ).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Rowan Reviewer" }));
    await expect(await body.findByRole("menuitem", { name: "Add a role…" })).toBeInTheDocument();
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
    await expect(canvas.queryAllByRole("button", { name: /Change role|^Add a role/ })).toEqual([]);
  },
};

export const Loading: StoryObj = { render: () => <SettingsLoading section="Members" /> };

const BATCH = /POST \/api\/v1\/members\/batch(\?dry_run=true)?$/;
let invited: { url: string; body: Record<string, unknown> }[] = [];
const sent = (request: Request, body: unknown) => {
  invited.push({ url: request.url, body: body as Record<string, unknown> });
};
/** What was sent to be done, not only checked. */
const committed = () => invited.filter((i) => !i.url.includes("dry_run"));
/** Types addresses into To, each made a chip by its comma or Enter. */
const typeTo = async (
  form: ReturnType<typeof within>,
  userEvent: Context["userEvent"],
  text: string,
) => userEvent.type(form.getByRole("textbox", { name: "Email addresses" }), text);

const sam = member(5, "Sam Lee", "sam@example.com", "invited");
const lee = member(6, "Lee Park", "lee@example.com", "invited");
/** Invites Sam Lee as Approver in Purchasing from the dialog: the form, once Send is pressed. */
const inviteSam = async ({ canvas, userEvent }: Pick<Context, "canvas" | "userEvent">) => {
  const form = await openInvite({ canvas, userEvent });
  await typeTo(form, userEvent, "sam@example.com");
  await userEvent.click(form.getByRole("radio", { name: /^Approver/ }));
  await userEvent.click(form.getByRole("radio", { name: "Purchasing" }));
  await userEvent.click(form.getByRole("button", { name: "Send invite" }));
  return form;
};
/** The server's answer that inviting Sam Lee did so, the request kept. */
const samInvited: Route = [
  BATCH,
  (request, body) => {
    sent(request, body);
    return json(201, { items: [{ email: sam.email, outcome: "invited", member: sam }] });
  },
];
/** The server's refusal of a change that leaves no one to manage members, at `path`. */
const lastAdministrator = (path: RegExp): Route => [
  path,
  () =>
    json(
      422,
      failure("refused", "Sentinel this would leave no active member who can manage members.", {
        refusal: { code: "last-administrator", message: "Sentinel refusal." },
      }),
    ),
];

/**
 * Send with nothing chosen: every problem shows at once, each at its field, in the contract's
 * words, and nothing is invited (interaction standard IN-5); no role and no project was chosen for
 * the reader (admin walkthrough 2.4).
 */
export const InviteProblems: Story = {
  beforeEach: api([
    [
      BATCH,
      (request, body) => {
        sent(request, body);
        return json(
          400,
          failure("invalid", "3 fields need changes.", {
            issues: [
              { path: ["emails"], message: "Enter an email address." },
              { path: ["grants", 0, "role_id"], message: "Choose a role." },
              {
                path: ["grants", 0, "project_id"],
                message: "Choose a project, or the whole organization.",
              },
            ],
          }),
        );
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    invited = [];
    const form = await openInvite({ canvas, userEvent });
    const to = form.getByRole("textbox", { name: "Email addresses" });
    await waitFor(() => expect(to).toHaveFocus());
    const where = within(form.getByRole("group", { name: "Where" }));
    await expect(where.getAllByRole("radio").map((r) => r.closest("label")?.textContent)).toEqual([
      "Purchasing",
      "Facilities",
      "Across the organization",
    ]);
    await expect(form.getAllByRole("radio").filter((r) => (r as HTMLInputElement).checked)).toEqual(
      [],
    );
    await userEvent.click(form.getByRole("button", { name: "Send invite" }));
    await waitFor(() => expect(to).toHaveAccessibleDescription("Enter an email address."));
    await expect(form.getByRole("group", { name: "Where" })).toHaveAccessibleDescription(
      "Choose a project, or the whole organization.",
    );
    await expect(form.getByText("Choose a role.")).toBeVisible();
    await expect(committed()).toEqual([]);
  },
};

/** To takes a pasted list as chips; Backspace takes the last one off; a name is for one address. */
export const InviteChips: Story = {
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await typeTo(form, userEvent, "kim@agency.gov,");
    await expect(form.getByRole("button", { name: "Remove kim@agency.gov" })).toBeVisible();
    await expect(form.getByRole("textbox", { name: "Name (optional)" })).toBeVisible();
    await userEvent.type(form.getByRole("textbox", { name: "Name (optional)" }), "Kim Agency");
    form.getByRole("textbox", { name: "Email addresses" }).focus();
    await userEvent.paste("lee@agency.gov; noor@agency.gov");
    await expect(form.getAllByRole("button", { name: /^Remove / })).toHaveLength(3);
    // Kept in its place and disabled, with why, so nothing under it moves (review S5).
    const name = form.getByRole("textbox", { name: "Name (optional)" });
    await expect(name).toBeDisabled();
    await expect(name).toHaveAccessibleDescription("Each is named from their address.");
    await expect(form.getByRole("button", { name: "Send invites" })).toBeVisible();
    await userEvent.keyboard("{Backspace}");
    await expect(form.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
  },
};

/**
 * A batch is one act: one address the server refuses is said on its chip in its own sentence,
 * the dialog stays, and no one is invited (admin walkthrough 2.2, 2.3).
 */
export const InviteOneRefused: Story = {
  beforeEach: api([
    [
      BATCH,
      (request, body) => {
        sent(request, body);
        return json(
          400,
          failure("invalid", "Sentinel Rowan Reviewer is already a member.", {
            issues: [
              {
                path: ["emails", 1],
                message: "Sentinel Rowan Reviewer is already a member. Grant them a role instead.",
              },
            ],
          }),
        );
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    invited = [];
    const form = await openInvite({ canvas, userEvent });
    await typeTo(form, userEvent, "lee@example.com, reviewer@example.com,");
    await userEvent.click(form.getByRole("radio", { name: /^Approver/ }));
    await userEvent.click(form.getByRole("radio", { name: "Purchasing" }));
    await userEvent.click(form.getByRole("button", { name: "Send invites" }));
    const refused = form.getByRole("button", { name: "Remove reviewer@example.com" });
    await waitFor(() =>
      expect(refused).toHaveAccessibleDescription(
        "reviewer@example.com: Sentinel Rowan Reviewer is already a member. Grant them a role instead.",
      ),
    );
    await expect(
      form.getByRole("button", { name: "Remove lee@example.com" }),
    ).not.toHaveAccessibleDescription(/./);
    await expect(body.queryByText(/ as Approver in Purchasing$/)).toBeNull();
    await expect(committed()[0]?.body).toEqual({
      emails: ["lee@example.com", "reviewer@example.com"],
      grants: [{ role_id: id(202), project_id: PROJECT_ID }],
    });
  },
};

/** Invited without a name: none is sent, the dialog closes, a toast says who as what, and focus goes to the new row. */
export const Invited: Story = {
  beforeEach: api([samInvited], { members: [...everyone, sam] }),
  play: async ({ canvas, userEvent }) => {
    invited = [];
    await inviteSam({ canvas, userEvent });
    await expect(await body.findByText("Invited Sam Lee as Approver in Purchasing")).toBeVisible();
    await waitFor(() => expect(lineOf(sam.id)).toHaveFocus(), { timeout: 4000 });
    await expect(committed()[0]?.body).toEqual({
      emails: ["sam@example.com"],
      grants: [{ role_id: id(202), project_id: PROJECT_ID }],
    });
    await waitFor(() => expect(body.queryByRole("form", { name: "Invite people" })).toBeNull());
  },
};

/** Several, one of them still invited: the toast counts both and says who was invited again. */
export const InvitedSeveral: Story = {
  beforeEach: api(
    [
      [
        BATCH,
        () =>
          json(201, {
            items: [
              { email: lee.email, outcome: "invited", member: lee },
              { email: "pat@example.com", outcome: "invited_again", member: everyone[3] },
            ],
          }),
      ],
    ],
    { members: [...everyone, lee] },
  ),
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await typeTo(form, userEvent, "lee@example.com pat@example.com ");
    await userEvent.click(form.getByRole("radio", { name: /^Requester/ }));
    await userEvent.click(form.getByRole("radio", { name: "Facilities" }));
    await userEvent.click(form.getByRole("button", { name: "Send invites" }));
    await expect(
      await body.findByText("Invited 2 people as Requester in Facilities (1 invited again)"),
    ).toBeVisible();
  },
};

/**
 * A role granted across the organization only takes no project: Where goes, with why, and the
 * grant is sent across the organization.
 */
export const AdminHidesWhere: Story = {
  beforeEach: api([samInvited]),
  play: async ({ canvas, userEvent }) => {
    invited = [];
    const form = await openInvite({ canvas, userEvent });
    await userEvent.click(form.getByRole("radio", { name: /^Admin/ }));
    await expect(form.queryByRole("group", { name: "Where" })).toBeNull();
    await expect(form.getByText("Admin is granted across the organization.")).toBeVisible();
    await typeTo(form, userEvent, "sam@example.com");
    await userEvent.click(form.getByRole("button", { name: "Send invite" }));
    await waitFor(() =>
      expect(committed()[0]?.body).toEqual({
        emails: ["sam@example.com"],
        grants: [{ role_id: id(201), project_id: null }],
      }),
    );
  },
};

/** A grant the reader may not give: the server's message by the form, with no reference. */
export const InviteNotPermitted: Story = {
  beforeEach: api([
    [BATCH, () => json(403, failure("not_permitted", "Sentinel you may not invite here."))],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await inviteSam({ canvas, userEvent });
    await expect(await form.findByRole("alert")).toHaveTextContent(
      "Sentinel you may not invite here.",
    );
    await expect(form.queryByText(/Reference/)).toBeNull();
  },
};

/** Escape closes the invite dialog, keeping what was typed, and focus returns to Invite. */
export const InviteEscape: Story = {
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await typeTo(form, userEvent, "kept@example.com,");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("form", { name: "Invite people" })).toBeNull());
    await waitFor(() => expect(canvas.getByRole("button", { name: "Invite" })).toHaveFocus());
    const again = await openInvite({ canvas, userEvent });
    await expect(again.getByRole("button", { name: "Remove kept@example.com" })).toBeVisible();
  },
};

let changed: Record<string, unknown>[] = [];
const toRequester = { ...grant(6, id(2), id(203), PROJECT_ID), id: id(406), added: true };
/**
 * A role changes in two presses (admin walkthrough 3.1): its chip, then the new role, from its
 * place's roles each with its meaning, the current one checked and no organization role in a
 * project. It waits for the server, saying Saving on the role picked, then a toast says what
 * changed, and its Undo changes it back.
 */
export const ChangeRole: Story = {
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/role-grants\/[^/]+\/change$/,
        async (request, body) => {
          changed.push({ url: request.url, ...(body as object) });
          await new Promise((resolve) => setTimeout(resolve, 200));
          return json(
            200,
            changed.length === 1 ? toRequester : grant(7, id(2), id(202), PROJECT_ID),
          );
        },
      ],
    ],
    { grants: grants.map((g) => (g.id === id(402) ? toRequester : g)) },
  ),
  play: async ({ userEvent }) => {
    changed = [];
    const menu = await openChip(userEvent, id(2), "Approver in Purchasing");
    await expect(menu.getAllByRole("menuitemradio").map((r) => r.firstChild?.textContent)).toEqual([
      "Approver",
      "Project admin",
      "Requester",
    ]);
    await expect(menu.getByRole("menuitemradio", { name: /^Approver/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await userEvent.click(menu.getByRole("menuitemradio", { name: /^Requester/ }));
    await expect(await menu.findByText("Saving…")).toBeVisible();
    await expect(
      await body.findByText("Rowan Reviewer is now Requester in Purchasing"),
    ).toBeVisible();
    await expect(changed[0]).toEqual({
      url: expect.stringContaining(`/role-grants/${id(402)}/change`),
      role_id: id(203),
    });
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
    // Changed, focus is on the chip the change made (D-1).
    await waitFor(() => expect(chipOf(id(2), "Requester in Purchasing")).toHaveFocus());
    await userEvent.click(body.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(changed[1]).toEqual({
        url: expect.stringContaining(`/role-grants/${id(406)}/change`),
        role_id: id(202),
        reason: "Undo of the role change a moment before.",
      }),
    );
  },
};

/** A change the server refuses says why in the popover, which stays open, and nothing changes. */
export const ChangeRefused: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/role-grants\/[^/]+\/change$/,
      () => json(422, failure("refused", "Sentinel that change was refused.")),
    ],
  ]),
  play: async ({ userEvent }) => {
    const menu = await openChip(userEvent, id(2), "Approver in Purchasing");
    await userEvent.click(menu.getByRole("menuitemradio", { name: /^Requester/ }));
    await expect(await body.findByText("Sentinel that change was refused.")).toBeVisible();
    await expect(body.getByRole("menu", { name: /^Roles/ })).toBeVisible();
    await expect(body.queryByText("Rowan Reviewer is now Requester in Purchasing")).toBeNull();
  },
};

/**
 * Changing one's own administration away asks first and says it cannot be changed back by them;
 * sent, its toast has no Undo, which could not succeed (review B2). A refusal shows in the question.
 */
export const OwnDemotion: Story = {
  beforeEach: api([lastAdministrator(/POST \/api\/v1\/role-grants\/[^/]+\/change$/)]),
  play: async ({ userEvent }) => {
    const menu = await openChip(userEvent, ada.id, "Admin across the organization");
    await userEvent.click(menu.getByRole("menuitemradio", { name: /^Requester/ }));
    const asked = await question();
    await expect(asked.getByText(/you cannot change it back yourself/)).toBeVisible();
    await waitFor(() => expect(asked.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await userEvent.click(asked.getByRole("button", { name: "Change role" }));
    await expect(await asked.findByRole("alert")).toHaveTextContent(
      "Sentinel this would leave no active member who can manage members.",
    );
    await expect(body.queryByRole("button", { name: "Undo" })).toBeNull();
  },
};

/**
 * Project admin across the organization manages no one's grants there, so an Admin changing their
 * own Admin to it is asked first too, by the server's own rule (review R2-B1).
 */
export const OwnDemotionToProjectAdmin: Story = {
  play: async ({ userEvent }) => {
    const menu = await openChip(userEvent, ada.id, "Admin across the organization");
    await userEvent.click(menu.getByRole("menuitemradio", { name: /^Project admin/ }));
    const asked = await question();
    await expect(asked.getByText(/you cannot change it back yourself/)).toBeVisible();
    await userEvent.click(asked.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(body.queryByRole("alertdialog")).toBeNull());
  },
};

/**
 * A role the member already holds in that place is said and not offered, in a chip's popover and
 * in Add a role, so no change or grant lands on a grant they held (review B1).
 */
export const HeldRolesMarked: Story = {
  parameters: {
    queries: queries(everyone).map((q) =>
      q[0] === grantList.queryKey
        ? [grantList.queryKey, page([...grants, grant(6, id(2), id(203), PROJECT_ID)])]
        : q,
    ),
  },
  beforeEach: api([], { grants: [...grants, grant(6, id(2), id(203), PROJECT_ID)] }),
  play: async ({ userEvent }) => {
    const menu = await openChip(userEvent, id(2), "Approver in Purchasing");
    const requester = menu.getByRole("menuitemradio", { name: /^Requester/ });
    await expect(requester).toHaveTextContent("Already held");
    await expect(requester).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
    await choose(userEvent, "Rowan Reviewer", "Add a role…");
    await userEvent.click(
      within(await body.findByRole("menu", { name: "Where" })).getByRole("menuitem", {
        name: "Purchasing",
      }),
    );
    const roles = within(await body.findByRole("menu", { name: "Roles in Purchasing" }));
    await expect(roles.getByRole("menuitemradio", { name: /^Approver/ })).toHaveTextContent(
      "Already held",
    );
  },
};

/**
 * A project's administrator invites into their project alone: no organization role, and the one
 * place theirs, asked of no one (review S7).
 */
export const InviteAsProjectAdministrator: Story = {
  parameters: { queries: queries(everyone, projectAdministrator()) },
  play: async ({ canvas, userEvent }) => {
    const form = await openInvite({ canvas, userEvent });
    await expect(form.queryByRole("radio", { name: /^Admin/ })).toBeNull();
    await expect(form.queryByRole("group", { name: "Where" })).toBeNull();
    await expect(form.getByRole("group", { name: "Role in Purchasing" })).toBeVisible();
  },
};

let many: Record<string, unknown> | undefined;
/** More than 15 invitations at once ask first, each an email sent (FB-4; review S9). */
export const InviteMany: Story = {
  beforeEach: api([
    [
      BATCH,
      (request, body) => {
        if (!request.url.includes("dry_run")) many = body as Record<string, unknown>;
        return json(201, { items: [] });
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    many = undefined;
    const form = await openInvite({ canvas, userEvent });
    form.getByRole("textbox", { name: "Email addresses" }).focus();
    await userEvent.paste(Array.from({ length: 16 }, (_, n) => `person${n}@agency.gov`).join(", "));
    await userEvent.click(form.getByRole("radio", { name: /^Requester/ }));
    await userEvent.click(form.getByRole("radio", { name: "Purchasing" }));
    await userEvent.click(form.getByRole("button", { name: "Send invites" }));
    const asked = await question();
    await expect(asked.getByText("Each is emailed an invitation.")).toBeVisible();
    await expect(many).toBeUndefined();
    await userEvent.click(asked.getByRole("button", { name: "Invite 16 people" }));
    await waitFor(() => expect((many?.emails as string[] | undefined)?.length).toBe(16));
  },
};

let regranted: Record<string, unknown> | undefined;
/**
 * Remove role, the popover's last item, revokes at once with no question and a toast whose Undo
 * grants the same role in the same place again, with why (admin walkthrough 3.4).
 */
export const RemoveRoleWithUndo: Story = {
  // From 768 px, where Add role is quiet until pointed at or focused.
  globals: { viewport: { value: "wide" } },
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
          return json(200, { ...grant(9, id(2), id(202), PROJECT_ID), added: true });
        },
      ],
      // Read again after Undo, the grant made again is there.
      [
        /GET \/api\/v1\/role-grants/,
        () =>
          json(
            200,
            page([
              ...grants.filter((g) => g.id !== id(402)),
              ...(regranted ? [grant(9, id(2), id(202), PROJECT_ID)] : []),
            ]),
          ),
      ],
    ],
    { grants: grants.filter((g) => g.id !== id(402)) },
  ),
  play: async ({ userEvent }) => {
    regranted = undefined;
    const menu = await openChip(userEvent, id(2), "Approver in Purchasing");
    await userEvent.click(menu.getByRole("menuitem", { name: "Remove role" }));
    await expect(body.queryByRole("alertdialog")).toBeNull();
    await expect(
      await body.findByText("Revoked Approver in Purchasing from Rowan Reviewer"),
    ).toBeVisible();
    // Their only chip gone, focus goes on to Add role in the same row (D-1).
    await keepsFocus(() =>
      within(rowOf(id(2))).getByRole("button", { name: "Add a role to Rowan Reviewer" }),
    );
    await expect(
      within(rowOf(id(2))).getByRole("button", { name: "Add a role to Rowan Reviewer" }),
    ).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(regranted).toEqual({
        member_id: id(2),
        role_id: id(202),
        project_id: PROJECT_ID,
        reason: "Undo of the revoke a moment before.",
      }),
    );
    // Put back, focus is on the chip again (D-1).
    await keepsFocus(() => chipOf(id(2), "Approver in Purchasing"));
  },
};

/** Rowan's second chip, one the reader may change too. */
const rowanFacilities = grant(7, id(2), id(203), FACILITIES);
/** Remove role on a chip hands focus to the next chip in the row (D-1, as a list's rows do). */
export const RemoveRoleNextChip: Story = {
  parameters: {
    queries: [...queries(everyone)].map((q) =>
      q[0] === grantList.queryKey ? [grantList.queryKey, page([...grants, rowanFacilities])] : q,
    ),
  },
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/role-grants\/[^/]+\/revoke$/,
        () => json(200, { ...grant(2, id(2), id(202), PROJECT_ID), revoked_at: at }),
      ],
    ],
    { grants: [...grants.filter((g) => g.id !== id(402)), rowanFacilities] },
  ),
  play: async ({ userEvent }) => {
    const menu = await openChip(userEvent, id(2), "Approver in Purchasing");
    await userEvent.click(menu.getByRole("menuitem", { name: "Remove role" }));
    await keepsFocus(() => chipOf(id(2), "Requester in Facilities"));
  },
};

/** Remove role on the reader's own administration, which asks first: answers the question. */
const askRevokeOwnAdmin = async (userEvent: Context["userEvent"]) => {
  const menu = await openChip(userEvent, ada.id, "Admin across the organization");
  await userEvent.click(menu.getByRole("menuitem", { name: "Remove role" }));
  return question();
};

/**
 * The reader's own administration revoked, from its question: focus goes on to the next chip they
 * still change, here their Project admin in Purchasing.
 */
export const OwnAdministrationRevoked: Story = {
  beforeEach: api(
    [
      [
        new RegExp(`POST /api/v1/role-grants/${ADMIN_GRANT}/revoke$`),
        () => json(200, { ...grants[0], revoked_at: at }),
      ],
    ],
    { grants: grants.filter((g) => g.id !== ADMIN_GRANT) },
  ),
  play: async ({ userEvent }) => {
    const asked = await askRevokeOwnAdmin(userEvent);
    await userEvent.click(asked.getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(body.queryByRole("alertdialog")).toBeNull());
    await keepsFocus(() => chipOf(ada.id, "Project admin in Purchasing"));
  },
};

/**
 * The reader's own organization-wide administration asks first, since once revoked they could not
 * undo it; a refusal, the last administrator, shows under the question.
 */
export const OwnAdministration: Story = {
  beforeEach: api([
    lastAdministrator(new RegExp(`POST /api/v1/role-grants/${ADMIN_GRANT}/revoke$`)),
  ]),
  play: async ({ userEvent }) => {
    const asked = await askRevokeOwnAdmin(userEvent);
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

const ownProjectAdmin = grants[4] as Grant;
/**
 * A project administrator removing their own Project admin is asked first too, and its toast has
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
      // Read again after the revoke, the reader manages no place any more.
      [/GET \/api\/v1\/whoami/, () => json(200, session(people.ada))],
    ],
    { grants: grants.filter((g) => g.id !== ownProjectAdmin.id) },
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByText("Last seen")).toBeNull();
    const menu = await openChip(userEvent, ada.id, "Project admin in Purchasing");
    await userEvent.click(menu.getByRole("menuitem", { name: "Remove role" }));
    const asked = await question();
    await userEvent.click(asked.getByRole("button", { name: "Revoke" }));
    await expect(
      await body.findByText(
        "Revoked Project admin in Purchasing from you. Someone who manages members can grant it again.",
      ),
    ).toBeVisible();
    await expect(body.queryByRole("button", { name: "Undo" })).toBeNull();
    // No chip and no Add role left for them to change here: focus is on their row.
    await keepsFocus(() => lineOf(ada.id));
  },
};

let added: Record<string, unknown> | undefined;
/**
 * Add a role: the place first, none chosen for the reader, then its roles; picking one grants it,
 * said in a toast (admin walkthrough 3.2, 4.3). The row's menu opens the same picker.
 */
export const AddRole: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/role-grants$/,
      (_request, body) => {
        added = body as Record<string, unknown>;
        return json(200, { ...grant(8, id(2), id(203), FACILITIES), added: true });
      },
    ],
  ]),
  play: async ({ userEvent }) => {
    await choose(userEvent, "Rowan Reviewer", "Add a role…");
    const where = within(await body.findByRole("menu", { name: "Where" }));
    await expect(where.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
      "Purchasing",
      "Facilities",
      "Across the organization",
    ]);
    await userEvent.click(where.getByRole("menuitem", { name: "Facilities" }));
    const roles = within(await body.findByRole("menu", { name: "Roles in Facilities" }));
    await expect(roles.queryByRole("menuitemradio", { name: /^Admin/ })).toBeNull();
    await userEvent.click(roles.getByRole("menuitemradio", { name: /^Requester/ }));
    await expect(
      await body.findByText("Granted Requester in Facilities to Rowan Reviewer"),
    ).toBeVisible();
    await expect(added).toEqual({ member_id: id(2), role_id: id(203), project_id: FACILITIES });
  },
};

const removing = (sentence: string) =>
  [
    new RegExp(`GET /api/v1/members/${id(2)}$`),
    () =>
      json(200, {
        member: everyone[0],
        removing: {
          open_cases: 3,
          unasked_cases: 1,
          webhooks: 0,
          chat_accounts: 0,
          confirmation: sentence,
        },
      }),
  ] as Route;
const PREVIEW =
  "Sentinel Rowan Reviewer can no longer sign in, and 1 of the 3 open cases waiting on them waits on no one until someone else holds the role.";

/**
 * Remove asks first with what it changes, read as it opens (admin walkthrough 3.5); Cancel has
 * focus, and Escape returns to the row.
 */
export const ConfirmRemove: Story = {
  beforeEach: api([removing(PREVIEW)]),
  play: async ({ canvasElement, userEvent }) => {
    await choose(userEvent, "Rowan Reviewer", "Remove");
    const asked = await question();
    await expect(await asked.findByText(PREVIEW)).toBeVisible();
    await waitFor(() => expect(asked.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await expect(canvasElement.querySelectorAll('li[id^="member-"]')).toHaveLength(4);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(lineOf(id(2))).toHaveFocus());
  },
};

/** Until what it changes is read, the act waits, so it is never pressed on a sentence not shown. */
export const RemoveWaitsForWhatItChanges: Story = {
  beforeEach: api([
    [new RegExp(`GET /api/v1/members/${id(2)}$`), () => new Promise<Response>(() => {})],
  ]),
  play: async ({ userEvent }) => {
    await choose(userEvent, "Rowan Reviewer", "Remove");
    const asked = await question();
    await expect(asked.getByText("Checking what this changes…")).toBeVisible();
    await expect(asked.getByRole("button", { name: "Remove member" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

/** Removed: a toast says so, the row moves to Removed, and focus goes to that group. */
export const Removed: Story = {
  beforeEach: api(
    [
      removing(PREVIEW),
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
    const asked = await question();
    await asked.findByText(PREVIEW);
    await userEvent.click(asked.getByRole("button", { name: "Remove member" }));
    await expect(await body.findByText("Removed Rowan Reviewer")).toBeVisible();
    // Their row, drawn anew under Removed, where they went (D-1).
    await keepsFocus(() => lineOf(id(2)));
    await expect(canvas.getByRole("list", { name: "Removed members" })).toContainElement(
      lineOf(id(2)),
    );
  },
};

const samRemoved = { ...sam, status: "removed" as const };
/**
 * Filtered to Invited, a cancelled invitation leaves the list shown: focus goes to the next invited
 * row, and clearing the filter afterwards sends no focus to the removed row.
 */
export const RemovedWhileFiltered: Story = {
  parameters: { queries: queries([...everyone, sam]), url: "/?status=invited" },
  beforeEach: api([[/POST \/api\/v1\/members\/[^/]+\/remove$/, () => json(200, samRemoved)]], {
    members: [...everyone, samRemoved],
  }),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await waitFor(() => expect(rows(canvasElement)).toHaveLength(2));
    await choose(userEvent, "Sam Lee", "Cancel invitation");
    await userEvent.click((await question()).getByRole("button", { name: "Cancel invitation" }));
    await waitFor(() => expect(rows(canvasElement)).toHaveLength(1));
    await keepsFocus(() => lineOf(id(4)));
    await userEvent.click(canvas.getByRole("button", { name: "Clear status" }));
    await waitFor(() => expect(rows(canvasElement)).toHaveLength(5));
    await settled(canvasElement);
    // Sam's row, now shown under Removed, takes no focus: the removal's focus was spent.
    await expect(lineOf(sam.id)).not.toHaveFocus();
  },
};

let resent: Record<string, unknown>[] = [];
/** An invitation is sent again with the grants it has, said in a toast; Cancel invitation asks first. */
export const Invitation: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/members$/,
      (_request, body) => {
        resent = [body as Record<string, unknown>];
        return json(201, member(4, "Pat Planner", "pat@example.com", "invited"));
      },
    ],
  ]),
  play: async ({ userEvent }) => {
    await choose(userEvent, "Pat Planner", "Resend invitation");
    await expect(await body.findByText("Invitation sent again to pat@example.com")).toBeVisible();
    await expect(resent).toEqual([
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

/** A removed member is invited again from their row: the dialog opens with their address and name. */
export const InviteAgain: Story = {
  play: async ({ userEvent }) => {
    await choose(userEvent, "Quinn Former", "Invite again");
    const form = await settled(await body.findByRole("form", { name: "Invite people" }));
    await expect(form.getByRole("button", { name: "Remove quinn@example.com" })).toBeVisible();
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

/** Offline, the page says so; the menu's writes are disabled with why, and Send names it. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas, userEvent }) => {
    const why = await offlineInMenu(
      canvas,
      userEvent,
      "Actions for Pat Planner",
      /Resend invitation/,
    );
    const form = await openInvite({ canvas, userEvent });
    await expect(form.getByRole("button", { name: "Send invite" })).toHaveAccessibleDescription(
      why,
    );
  },
};

/** At 390 px each member is one block with its menu button, the dialog's act at touch size, and nothing scrolls sideways. */
export const Phone: Story = {
  tags: ["touch"],
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByRole("button", { name: "Actions for Rowan Reviewer" }).getBoundingClientRect()
        .height,
    ).toBe(44);
    const form = await openInvite({ canvas, userEvent });
    await expect(
      form.getByRole("button", { name: "Send invite" }).getBoundingClientRect().height,
    ).toBe(44);
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

/**
 * The page's action is in the registry (SET-X1): "?" lists Invite people with C, C opens the invite
 * dialog, and Shift with F10 opens the current row's menu, as a right press does.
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
    await expect(await body.findByRole("menuitem", { name: "Add a role…" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
    lineOf(id(2)).focus();
    await userEvent.keyboard("c");
    const opened = await body.findByRole("form", { name: "Invite people" });
    await waitFor(() => expect(opened).toBeVisible());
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

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rowStandardStories("Active members", { lines: "two", controls: true });
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;

/** The people outside keep the row standard too (VS-1a). */
const outsideRows = rowStandardStories("Outside participants", { lines: "two" });
export const OutsideRowStandardWide: Story = {
  ...outsideRows.wide,
  name: "Outside participants, row standard, wide",
  parameters: OutsideParticipants.parameters ?? {},
  beforeEach: OutsideParticipants.beforeEach ?? [],
};
export const OutsideRowStandardPhone: Story = {
  ...outsideRows.phone,
  name: "Outside participants, row standard, phone",
  parameters: OutsideParticipants.parameters ?? {},
  beforeEach: OutsideParticipants.beforeEach ?? [],
};
