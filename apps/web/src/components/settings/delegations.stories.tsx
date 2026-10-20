import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { delegationList, memberList, projectList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  directoryQuery,
  grants,
  mockApi,
  offline,
  PROJECT_ID,
  page,
  people,
  purchasing,
  type Route,
  session,
  withShell,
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

const queries = (rows: Delegation[], reader = decider, projects = [purchasing()]) => [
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
    ]);
  };

const meta = {
  title: "Settings/Delegations",
  component: DelegationsPage,
  parameters: { layout: "fullscreen", queries: queries(delegations) },
  beforeEach: api(),
  decorators: [withShell],
} satisfies Meta<typeof DelegationsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const rows = (canvas: HTMLElement) =>
  within(canvas)
    .getAllByRole("listitem")
    .filter((li) => li.id.startsWith("delegation-"));

/**
 * Each delegation in the server's sentence, composing nothing, with Revoke, named for it, on the
 * ones the reader may revoke; Delegations is under "Your account" with Notifications, the reader's
 * own settings, once.
 */
export const List: Story = {
  play: async ({ canvas, canvasElement }) => {
    await expect(rows(canvasElement).map((row) => row.textContent)).toEqual([
      "Sentinel delegation 1.Revoke",
      "Sentinel delegation 2.",
      "Sentinel delegation 3.",
    ]);
    await expect(
      canvas.getByRole("button", { name: "Revoke your delegation to Rowan Reviewer" }),
    ).toBeVisible();
    const nav = within(canvas.getByRole("navigation", { name: "Settings" }));
    await expect(nav.getAllByRole("link").map((l) => l.textContent)).toEqual([
      "Notifications",
      "Delegations",
      "Webhooks",
      "Connected accounts",
      "Connected clients",
    ]);
    await expect(nav.getByText("Your account")).toBeVisible();
  },
};

/** A reader who sees several projects reads each delegation's project after it. */
export const SeveralProjects: Story = {
  parameters: { queries: queries([delegation(1)], decider, [purchasing(), grants]) },
  play: async ({ canvasElement }) => {
    await expect(rows(canvasElement).map((row) => row.textContent)).toEqual([
      "Sentinel delegation 1. · PurchasingRevoke",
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
    const form = within(canvas.getByRole("form", { name: "Delegate decisions" }));
    await expect(form.queryByRole("combobox", { name: "From" })).toBeNull();
    const to = form.getByRole("combobox", { name: "To" });
    await expect(
      within(to)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Choose a member", "Rowan Reviewer", "Sam Lee"]);
    await userEvent.selectOptions(to, people.rowan.id);
    await userEvent.click(form.getByRole("checkbox", { name: "Approvals" }));
    await userEvent.type(form.getByLabelText("Until"), "2026-10-20");
    await userEvent.click(form.getByRole("button", { name: "Delegate" }));
    await waitFor(() =>
      expect(sent).toEqual([
        {
          to_actor_id: people.rowan.id,
          requirement_kinds: ["approval"],
          ends_at: "2026-10-21T00:00:00.000Z",
        },
      ]),
    );
    await waitFor(() => expect(document.getElementById(`delegation-${id(4)}`)).toHaveFocus());
  },
};

/** Whoever manages the project's assignments chooses whom it is from as well. */
export const ForSomeoneElse: Story = {
  parameters: { queries: queries(delegations, manager) },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Delegate", expanded: false }));
    const form = within(canvas.getByRole("form", { name: "Delegate decisions" }));
    await userEvent.selectOptions(form.getByRole("combobox", { name: "From" }), people.sam.id);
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
      /POST \/api\/v1\/projects\/[^/]+\/delegations$/,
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
    await userEvent.click(canvas.getByRole("button", { name: "Delegate", expanded: false }));
    const form = within(canvas.getByRole("form", { name: "Delegate decisions" }));
    await userEvent.selectOptions(form.getByRole("combobox", { name: "To" }), people.sam.id);
    await userEvent.click(form.getByRole("button", { name: "Delegate" }));
    await expect(await form.findByText("Sentinel cannot decide for others.")).toBeVisible();
  },
};

/** Revoke sends the delegation's revoke, the list read again shows it revoked, and the row keeps focus. */
export const Revoke: Story = {
  beforeEach: api(
    [
      [
        /POST \/api\/v1\/projects\/[^/]+\/delegations\/[^/]+\/revoke$/,
        () => json(200, delegations[1]),
      ],
    ],
    [delegation(1, { standing: "revoked", may_revoke: false, text: "Sentinel revoked." })],
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Revoke your delegation to Rowan Reviewer" }),
    );
    await expect(await canvas.findByText("Sentinel revoked.")).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Revoke your delegation to Rowan Reviewer" }),
    ).toBeNull();
    await waitFor(() => expect(document.getElementById(`delegation-${id(1)}`)).toHaveFocus());
  },
};

/** Each problem the server names shows at its field, and focus goes to the first. */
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
    const form = within(canvas.getByRole("form", { name: "Delegate decisions" }));
    await userEvent.click(form.getByRole("button", { name: "Delegate" }));
    const kinds = form.getByRole("group", { name: "Decisions on" });
    await waitFor(() => expect(kinds).toHaveFocus());
    await expect(kinds).toHaveAccessibleDescription("Sentinel choose a kind.");
    const until = form.getByLabelText("Until");
    await expect(until).toHaveAttribute("aria-invalid", "true");
    await expect(until).toHaveAccessibleDescription("Sentinel choose an end.");
  },
};

/** Offline, the page says so and each write's button is disabled and names why. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas, userEvent }) => {
    const why = "You are offline. Changes need a connection.";
    await expect(canvas.getByText(why)).toBeVisible();
    const revoke = canvas.getByRole("button", { name: "Revoke your delegation to Rowan Reviewer" });
    await expect(revoke).toHaveAttribute("aria-disabled", "true");
    await expect(revoke).toHaveAccessibleDescription(why);
    await userEvent.click(canvas.getByRole("button", { name: "Delegate", expanded: false }));
    const form = within(canvas.getByRole("form", { name: "Delegate decisions" }));
    await expect(form.getByRole("button", { name: "Delegate" })).toHaveAccessibleDescription(why);
  },
};

/** At 390 px the form stacks at touch size and nothing scrolls sideways. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Delegate", expanded: false }));
    const form = within(canvas.getByRole("form", { name: "Delegate decisions" }));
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
