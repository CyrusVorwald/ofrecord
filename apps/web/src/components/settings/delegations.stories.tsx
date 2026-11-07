import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { zonedMidnight } from "@/lib/delegations";
import { keys } from "@/lib/keys";
import { delegationList, grantList, memberList, projectList, roleList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import { rowStandardStories } from "@/testing/rows";
import { openSheet } from "@/testing/stability";
import {
  directoryQuery,
  grants,
  mockApi,
  offline,
  offlineInMenu,
  PROJECT_ID,
  page,
  people,
  purchasing,
  type Route,
  session,
  withShell,
  withToaster,
} from "@/testing/stories";
import { DelegationsPage } from "./delegations";
import { SettingsLoading } from "./settings-layout";

type Delegation = Output<"list-delegations">["items"][number];
const at = "2026-09-20T09:00:00.000Z";
const id = (n: number) => `0190a000-0000-7000-8000-00000000d${String(n).padStart(3, "0")}`;

const member = (n: number, who: { id: string; name: string }) => ({
  id: id(100 + n),
  actor_id: who.id,
  email: `${who.name.split(" ")[0]?.toLowerCase()}@example.com`,
  display_name: who.name,
  status: "active" as const,
  created_at: at,
  email_state: null,
  joined_at: at,
  last_seen_at: at,
  away_until: null,
  away_time_zone: null,
});
const members = [member(1, people.ada), member(2, people.rowan), member(3, people.sam)];

/** Every sentence a sentinel the server would write. */
const delegation = (n: number, fields: Partial<Delegation> = {}): Delegation => ({
  id: id(n),
  project_id: PROJECT_ID,
  from_actor_id: people.ada.id,
  to_actor_id: people.rowan.id,
  requirement_kinds: ["approval"],
  starts_at: at,
  ends_at: "2026-10-20T00:00:00.000Z",
  revoked_at: null,
  standing: "in_force",
  text: `Sentinel delegation ${n}.`,
  may_revoke: true,
  group_id: null,
  time_zone: null,
  ...fields,
});
const delegations = [
  delegation(1),
  delegation(2, { standing: "revoked", may_revoke: false, revoked_at: at }),
  delegation(3, { from_actor_id: people.sam.id, to_actor_id: people.ada.id, may_revoke: false }),
];

/** Ada Approver, who decides approvals in Purchasing and may so delegate them. */
const decider = session(people.ada, {
  organization: [],
  projects: { [PROJECT_ID]: ["project.read", "project.assignments.complete"] },
});
const manager = session(people.ada, {
  organization: [],
  projects: {
    [PROJECT_ID]: ["project.read", "project.assignments.complete", "project.assignments.manage"],
  },
});

const FINANCE = id(301);
const roles = [
  {
    id: FINANCE,
    name: "Finance",
    permissions: ["project.cases.read_all", "project.assignments.complete"],
    is_builtin: true,
    created_at: at,
  },
];
/** Rowan decides in Purchasing and in Grants; Sam in neither, so a delegation to Sam says why. */
const roleGrants = [PROJECT_ID, grants.id].map((projectId, n) => ({
  id: id(400 + n),
  member_id: id(102),
  role_id: FINANCE,
  project_id: projectId,
  created_at: at,
  revoked_at: null,
}));
const both = session(people.ada, {
  organization: [],
  projects: {
    [PROJECT_ID]: ["project.read", "project.assignments.complete"],
    [grants.id]: ["project.read", "project.assignments.complete"],
  },
});
const queries = (rows: Delegation[], reader = decider, projects = [purchasing()]) => [
  [grantList.queryKey, page(roleGrants)],
  [roleList.queryKey, page(roles)],
  [delegationList.queryKey, page(rows)],
  [memberList.queryKey, page(members)],
  [projectList.queryKey, page(projects)],
  [keys.session(), reader],
  directoryQuery,
];
let sent: Record<string, unknown>[] = [];
/** The writes as the story answers them, then the reads the page makes again. */
const api =
  (writes: Route[] = [], after: Delegation[] = delegations) =>
  () => {
    sent = [];
    mockApi([
      ...writes.map(
        ([pattern, answer]): Route => [
          pattern,
          (request, body) => {
            sent.push(body);
            return answer(request, body);
          },
        ],
      ),
      [/GET \/api\/v1\/delegations/, () => json(200, page(after))],
      [/GET \/api\/v1\/members/, () => json(200, page(members))],
      [/GET \/api\/v1\/projects/, () => json(200, page([purchasing()]))],
      [/GET \/api\/v1\/role-grants/, () => json(200, page(roleGrants))],
      [/GET \/api\/v1\/roles/, () => json(200, page(roles))],
    ]);
  };

const meta = {
  title: "Settings/Delegations",
  component: DelegationsPage,
  parameters: { layout: "fullscreen", queries: queries(delegations) },
  beforeEach: api(),
  decorators: [withShell, withToaster],
} satisfies Meta<typeof DelegationsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens the Delegate form and chooses whom to. */
async function delegateTo(
  canvas: ReturnType<typeof within>,
  userEvent: {
    click: (e: Element) => Promise<void>;
    selectOptions: (e: Element, v: string) => Promise<void>;
  },
  actorId: string,
) {
  await userEvent.click(canvas.getByRole("button", { name: "Delegate", expanded: false }));
  const form = within(await body.findByRole("form", { name: "Delegate decisions" }));
  await userEvent.selectOptions(form.getByRole("combobox", { name: "To" }), actorId);
  return form;
}

const rows = (canvas: HTMLElement) =>
  within(canvas)
    .getAllByRole("listitem")
    .filter((li) => li.id.startsWith("delegation-"));
const body = within(document.body);
const lineOf = (rowKey: string) => document.getElementById(`delegation-${rowKey}-row`);

/**
 * Each delegation in the server's sentence, composing nothing, with Revoke, named for it, in the
 * menu of the ones the reader may revoke, which Enter opens; Delegations is under "Your account"
 * with Notifications, the reader's own settings, once.
 */
export const List: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(rows(canvasElement).map((row) => row.textContent)).toEqual([
      "Sentinel delegation 1.",
      "Sentinel delegation 2.",
      "Sentinel delegation 3.",
    ]);
    await expect(canvas.getAllByRole("button", { name: /^Actions for/ })).toHaveLength(1);
    lineOf(id(1))?.focus();
    await userEvent.keyboard("{Enter}");
    await expect(
      await body.findByRole("menuitem", { name: "End your delegation to Rowan Reviewer" }),
    ).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
    await expect(canvas.getByRole("heading", { level: 1, name: "Delegations" })).toBeVisible();
  },
};

/** A reader who sees several projects reads each delegation's project after it. */
export const SeveralProjects: Story = {
  parameters: { queries: queries([delegation(1)], decider, [purchasing(), grants]) },
  play: async ({ canvasElement }) => {
    await expect(rows(canvasElement).map((row) => row.textContent)).toEqual([
      "Sentinel delegation 1. · Purchasing",
    ]);
  },
};

/** Made together across projects, the delegations are one row naming each project. */
export const AcrossProjects: Story = {
  parameters: {
    queries: queries(
      [
        delegation(1, { group_id: id(90) }),
        delegation(2, { group_id: id(90), project_id: grants.id }),
      ],
      decider,
      [purchasing(), grants],
    ),
  },
  play: async ({ canvasElement }) => {
    await expect(rows(canvasElement).map((row) => row.textContent)).toEqual([
      "Sentinel delegation 1. · Purchasing, Sentinel grants",
    ]);
  },
};

/** With none, the page says what a delegation is for. */
export const Empty: Story = {
  parameters: { queries: queries([]) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("No delegations. Delegate your decisions while you are away."),
    ).toBeVisible();
  },
};

/**
 * Delegate opens the form: to whom, which kinds, and the last day it holds, sent as the next day's
 * start; after the write the new row takes focus.
 */
export const DelegateApprovals: Story = {
  beforeEach: api(
    [[/POST \/api\/v1\/projects\/[^/]+\/delegations$/, () => json(201, delegation(4))]],
    [delegation(4), ...delegations],
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Delegate", expanded: false }));
    const form = within(await body.findByRole("form", { name: "Delegate decisions" }));
    await expect(form.queryByRole("combobox", { name: "Whose decisions" })).toBeNull();
    const to = form.getByRole("combobox", { name: "To" });
    await expect(
      within(to)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Choose a member", "Rowan Reviewer", "Sam Lee"]);
    await userEvent.selectOptions(to, people.rowan.id);
    await userEvent.click(form.getByRole("checkbox", { name: "Approvals" }));
    await userEvent.type(form.getByLabelText("Starting"), "2026-10-14");
    await userEvent.type(form.getByLabelText("Until"), "2026-10-20");
    await userEvent.type(form.getByRole("textbox", { name: "Reason (optional)" }), "Leave");
    await userEvent.click(form.getByRole("button", { name: "Delegate" }));
    // Each day at local midnight in the reader's own zone, sent with it.
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    await waitFor(() =>
      expect(sent).toEqual([
        {
          to_actor_id: people.rowan.id,
          requirement_kinds: ["approval"],
          starts_at: zonedMidnight("2026-10-14", zone),
          ends_at: zonedMidnight("2026-10-21", zone),
          time_zone: zone,
          reason: "Leave",
        },
      ]),
    );
    await waitFor(() => expect(lineOf(id(4))).toHaveFocus());
  },
};

/** Whoever manages the project's assignments chooses whom it is from as well. */
export const ForSomeoneElse: Story = {
  parameters: { queries: queries(delegations, manager) },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Delegate", expanded: false }));
    const form = within(await body.findByRole("form", { name: "Delegate decisions" }));
    await userEvent.selectOptions(
      form.getByRole("combobox", { name: "Whose decisions" }),
      people.sam.id,
    );
    await expect(
      within(form.getByRole("combobox", { name: "To" }))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Choose a member", "Ada Approver", "Rowan Reviewer"]);
  },
};

/** The server's refusal of a delegate who cannot read every case shows under the form. */
export const Refused: Story = {
  beforeEach: api([
    [
      // The dry run beside the browser's own problems says the refusal only the server knows.
      /POST \/api\/v1\/projects\/[^/]+\/delegations(\?dry_run=true)?$/,
      () =>
        json(
          422,
          failure("refused", "Sentinel cannot decide for others.", {
            refusal: {
              code: "delegate-not-permitted",
              message: "Sentinel cannot decide for others.",
            },
          }),
        ),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await delegateTo(canvas, userEvent, people.sam.id);
    await userEvent.click(form.getByRole("button", { name: "Delegate" }));
    await expect(await form.findByText("Sentinel cannot decide for others.")).toBeVisible();
  },
};

/**
 * Revoke, from the row's menu, sends the delegation's revoke and says so in a toast, whose Undo
 * delegates the rest of its time again, with why (SA-6).
 */
export const Revoke: Story = {
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/projects\/[^/]+\/delegations\/[^/]+\/revoke$/,
        () => json(200, delegations[1]),
      ],
      [/POST \/api\/v1\/projects\/[^/]+\/delegations$/, () => json(201, delegation(5))],
    ],
    [delegation(1, { standing: "revoked", may_revoke: false, text: "Sentinel revoked." })],
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Actions for your delegation" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "End" }));
    await expect(await canvas.findByText("Sentinel revoked.")).toBeVisible();
    await expect(await body.findByText("Ended your delegation to Rowan Reviewer")).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(sent.at(-1)).toEqual({
        from_actor_id: people.ada.id,
        to_actor_id: people.rowan.id,
        requirement_kinds: ["approval"],
        starts_at: at,
        ends_at: "2026-10-20T00:00:00.000Z",
        reason: "Undo of the revoke a moment before.",
      }),
    );
  },
};

/** Set yourself away opens the form on All my projects with every kind ticked. */
export const SetAway: Story = {
  parameters: {
    url: "/?open=true&away=true",
    queries: queries(delegations, both, [purchasing(), grants]),
  },
  play: async ({ userEvent }) => {
    const form = within(await body.findByRole("form", { name: "Delegate decisions" }));
    const projects = within(form.getByRole("group", { name: "Projects" }));
    await expect(projects.getByRole("checkbox", { name: /Purchasing/ })).toBeChecked();
    await expect(projects.getByRole("checkbox", { name: /Sentinel grants/ })).toBeChecked();
    await expect(form.getByRole("checkbox", { name: "Approvals" })).toBeChecked();
    // Sam decides in neither project: each is shown unticked, saying why.
    await userEvent.selectOptions(form.getByRole("combobox", { name: "To" }), people.sam.id);
    const grantsBox = projects.getByRole("checkbox", { name: /Sentinel grants/ });
    await expect(grantsBox).not.toBeChecked();
    await expect(grantsBox).toHaveAttribute("aria-disabled", "true");
    await expect(grantsBox).toHaveAccessibleDescription(
      "Sam Lee cannot read every case or decide in Sentinel grants.",
    );
  },
};

/** Each problem the contract names shows at its field at once, and focus goes to the first. */
export const Problems: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/projects\/[^/]+\/delegations$/,
      () =>
        json(
          400,
          failure("invalid", "2 fields need changes.", {
            issues: [
              { path: ["requirement_kinds"], message: "Sentinel choose a kind." },
              { path: ["ends_at"], message: "Sentinel choose an end." },
            ],
          }),
        ),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Delegate", expanded: false }));
    const form = within(await body.findByRole("form", { name: "Delegate decisions" }));
    await userEvent.click(form.getByRole("button", { name: "Delegate" }));
    // The first problem is the member not chosen, which takes focus.
    const to = form.getByRole("combobox", { name: "To" });
    await waitFor(() => expect(to).toHaveFocus());
    await expect(to).toHaveAccessibleDescription(expect.stringContaining("Choose a member."));
    const kinds = form.getByRole("group", { name: "Decisions on" });
    // Found in the browser, in the contract's words, nothing sent (owner, 24 October).
    await expect(kinds).toHaveAccessibleDescription("Choose at least one kind of step.");
    const until = form.getByLabelText("Until");
    await expect(until).toHaveAttribute("aria-invalid", "true");
    await expect(until).toHaveAccessibleDescription("Choose when it ends.");
    await expect(sent).toEqual([]);
  },
};

/** Offline, the page says so and each write's button is disabled and names why. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas, userEvent }) => {
    const why = await offlineInMenu(canvas, userEvent, "Actions for your delegation", /End/);
    await userEvent.click(canvas.getByRole("button", { name: "Delegate", expanded: false }));
    const form = within(await body.findByRole("form", { name: "Delegate decisions" }));
    await expect(form.getByRole("button", { name: "Delegate" })).toHaveAccessibleDescription(why);
  },
};

/** At 390 px the form stacks at touch size and nothing scrolls sideways. */
export const Phone: Story = {
  tags: ["touch"],
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const form = within(
      await openSheet(
        canvas.getByRole("button", { name: "Delegate", expanded: false }),
        "dialog",
        "Delegate decisions",
      ),
    );
    await expect(
      form.getByRole("button", { name: "Delegate" }).getBoundingClientRect().height,
    ).toBe(44);
    await expect(form.getByLabelText("Until").getBoundingClientRect().height).toBe(44);
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

export const Loading: StoryObj = {
  render: () => <SettingsLoading section="Delegations" />,
};

/** Two projects ticked are one group, sent together with the projects chosen (wave 7, SA-6). */
export const AcrossChosenProjects: Story = {
  parameters: { queries: queries(delegations, both, [purchasing(), grants]) },
  beforeEach: api([
    [
      /POST \/api\/v1\/delegations$/,
      () =>
        json(201, {
          items: [delegation(6, { group_id: id(91) }), delegation(7, { group_id: id(91) })],
        }),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await delegateTo(canvas, userEvent, people.rowan.id);
    await userEvent.click(form.getByRole("checkbox", { name: /Sentinel grants/ }));
    await userEvent.click(form.getByRole("checkbox", { name: "Approvals" }));
    await userEvent.type(form.getByLabelText("Until"), "2026-10-20");
    await userEvent.click(form.getByRole("button", { name: "Delegate" }));
    await waitFor(() =>
      expect(sent[0]).toMatchObject({
        project_ids: [PROJECT_ID, grants.id],
        to_actor_id: people.rowan.id,
      }),
    );
  },
};

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rowStandardStories("Delegations", { titleWeight: 400 });
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;
