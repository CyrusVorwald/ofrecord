import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { delegationList, grantList, memberList, projectList, roleList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  directoryQuery,
  grants,
  mockApi,
  PROJECT_ID,
  page,
  people,
  purchasing,
  session,
  withToaster,
} from "@/testing/stories";
import { AwayDialog } from "./away-dialog";

// Away (wave 7, daily walkthrough D-16): until when, and who decides, everything else by default.

const when = "2026-09-01T09:00:00.000Z";
const uuid = (n: number) => `0190a000-0000-7000-8000-0000000a${String(n).padStart(4, "0")}`;
const person = (n: number, who: { id: string; name: string }) => ({
  id: uuid(n),
  actor_id: who.id,
  email: `person${n}@example.com`,
  display_name: who.name,
  status: "active" as const,
  created_at: when,
  email_state: null,
  joined_at: when,
  last_seen_at: when,
  away_until: null,
  away_time_zone: null,
});
const DECIDES = uuid(90);
/** Rowan decides in Purchasing alone; Sam nowhere, so Sam is not offered. */
const directory = [
  [
    memberList.queryKey,
    page([person(1, people.ada), person(2, people.rowan), person(3, people.sam)]),
  ],
  [
    roleList.queryKey,
    page([
      {
        id: DECIDES,
        name: "Approver",
        permissions: ["project.cases.read_all", "project.assignments.complete"],
        is_builtin: true,
        created_at: when,
      },
    ]),
  ],
  [
    grantList.queryKey,
    page([
      {
        id: uuid(80),
        member_id: uuid(2),
        role_id: DECIDES,
        project_id: PROJECT_ID,
        created_at: when,
        revoked_at: null,
      },
    ]),
  ],
];
const reader = session(people.ada, {
  organization: [],
  projects: {
    [PROJECT_ID]: ["project.read", "project.assignments.complete"],
    [grants.id]: ["project.read", "project.assignments.complete"],
  },
});
/** Ada delegated to Rowan once before. */
const earlier = {
  id: uuid(70),
  project_id: PROJECT_ID,
  from_actor_id: people.ada.id,
  to_actor_id: people.rowan.id,
  requirement_kinds: ["approval"],
  starts_at: when,
  ends_at: "2026-09-05T00:00:00.000Z",
  revoked_at: null,
  standing: "ended",
  text: "Ada Approver's delegation of approvals to Rowan Reviewer ended on 4 September 2026.",
  may_revoke: false,
  group_id: null,
  time_zone: null,
};
let sent: Record<string, unknown>[] = [];

const meta = {
  title: "Shell/Away",
  component: AwayDialog,
  args: { open: true, onOpenChange: fn(), finalFocus: () => null },
  decorators: [withToaster],
  parameters: {
    queries: [
      ...directory,
      [projectList.queryKey, page([purchasing(), grants])],
      [delegationList.queryKey, page([earlier])],
      [keys.session(), reader],
      directoryQuery,
    ],
  },
  beforeEach: () => {
    sent = [];
    mockApi([
      [
        /^POST .*\/delegations$/,
        (_request, body) => {
          sent.push(body);
          return json(201, {
            ...earlier,
            id: uuid(71),
            standing: "in_force",
            ends_at: body.ends_at,
          });
        },
      ],
    ]);
  },
} satisfies Meta<typeof AwayDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

const dialog = () => within(screen.getByRole("dialog", { name: "Away" }));

/**
 * Opens on Until; Rowan, the last delegate, is suggested, never chosen for Ada (EF-3, review S7).
 * Use chooses Rowan, and the line says what Rowan decides and where, and that Grants stays with
 * Ada. A preset, then Delegate: every kind, Purchasing alone, through Friday where the reader is.
 */
export const Delegates: Story = {
  play: async ({ args, userEvent }) => {
    const shown = await waitFor(dialog);
    await waitFor(() => expect(shown.getByRole("combobox", { name: "Until" })).toHaveFocus());
    const who = shown.getByRole("combobox", { name: "Who decides for you" });
    await expect(who).toHaveValue("");
    // Waited for: the layer fades in from transparent, which a check at once can catch.
    await waitFor(() => expect(shown.getByText(/^Last time: Rowan Reviewer/)).toBeVisible());
    await userEvent.click(shown.getByRole("button", { name: "Use Rowan Reviewer" }));
    await expect(who).toHaveValue(people.rowan.id);
    await expect(shown.queryByText(/^Last time:/)).toBeNull();
    // Sam decides nowhere Ada does, so is not offered.
    await expect(within(who).queryByRole("option", { name: people.sam.name })).toBeNull();
    await expect(
      shown.getByText(
        /Rowan Reviewer decides your reviews, approvals,? and submissions in Purchasing\./,
      ),
    ).toBeVisible();
    await expect(shown.getByText(/cannot decide in .+, which stays with you/)).toBeVisible();
    await userEvent.click(
      shown.getAllByRole("option", { name: /^End of (this|next) week/ })[0] as HTMLElement,
    );
    await expect(shown.getByText(/^Back on /)).toBeVisible();
    await userEvent.click(shown.getByRole("button", { name: "Delegate" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      to_actor_id: people.rowan.id,
      requirement_kinds: ["review", "approval", "submission"],
    });
    await waitFor(() => expect(args.onOpenChange).toHaveBeenCalledWith(false));
    await expect(
      await screen.findByText(/^Away until .+\. Rowan Reviewer decides for you\.$/),
    ).toBeVisible();
  },
};

/** Delegate with no day chosen: the problem shows at Until, nothing sent. */
export const NoDay: Story = {
  name: "No day chosen",
  beforeEach: () => {
    sent = [];
    mockApi([
      [
        /^POST .*\/delegations$/,
        () =>
          json(
            400,
            failure("invalid", "Choose a later end.", {
              issues: [{ path: ["ends_at"], message: "Choose a later end." }],
            }),
          ),
      ],
    ]);
  },
  play: async ({ userEvent }) => {
    const shown = await waitFor(dialog);
    await userEvent.click(shown.getByRole("button", { name: "Delegate" }));
    // The contract's check in the browser refuses it at once, and nothing is sent (IN-5).
    await expect(await shown.findByText("Choose when it ends.")).toBeVisible();
    expect(sent).toEqual([]);
  },
};

/** On a phone, the dialog is the whole screen's sheet. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async () => {
    const sheet = await waitFor(() => screen.getByRole("dialog", { name: "Away" }));
    await waitFor(() =>
      expect(Math.round(sheet.getBoundingClientRect().bottom)).toBe(window.innerHeight),
    );
  },
};
