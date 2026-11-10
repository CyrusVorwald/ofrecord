import type { LegalHold } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { legalHoldList, memberList, projectList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  caseRow,
  directoryQuery,
  memberRow,
  mockApi,
  PROJECT_ID,
  page,
  people,
  purchasing,
  type Route,
  recorded,
  session,
  withShell,
} from "@/testing/stories";
import { HoldsPage } from "./holds";

const at = "2026-09-20T09:00:00.000Z";
const id = (n: number) => `0190a000-0000-7000-8000-00000000d${String(n).padStart(3, "0")}`;
const caseId = "0190a000-0000-7000-8000-0000000c0035";

const members = [
  memberRow(id(101), people.ada),
  memberRow(id(102), people.rowan),
  memberRow(id(103), people.riley),
];
const named = (i: string, label: string) => ({ id: i, label, readable: true });

const hold = (n: number, fields: Partial<LegalHold> = {}): LegalHold => ({
  id: id(n),
  name: `Ferncliff claim ${n}`,
  kind: "litigation",
  reason: "A notice of claim on 3 May.",
  whole_organization: false,
  search_terms: null,
  cases: [named(caseId, "Case 35")],
  meetings: [],
  custodians: [named(people.rowan.id, "Rowan Reviewer"), named(people.riley.id, "Riley Requester")],
  starts_on: "2026-03-01",
  ends_on: "2026-06-30",
  state: "in_force",
  placed_at: at,
  placed_by_actor_id: people.ada.id,
  released_at: null,
  released_by_actor_id: null,
  protection_ended_at: null,
  deletion_resumes_at: null,
  exports: [],
  ...fields,
});
const holds = [
  hold(1, {
    exports: [
      {
        id: id(50),
        exported_at: "2026-09-22T09:00:00.000Z",
        exported_by_actor_id: people.ada.id,
        counts: { personal_notes: 2, transcript_segment: 12 },
        file_id: id(51),
      },
    ],
  }),
  hold(2, {
    kind: "records_request",
    name: "Request 2026-114",
    custodians: [],
    starts_on: null,
    ends_on: null,
  }),
  hold(3, {
    state: "released",
    released_at: "2026-10-20T10:00:00.000Z",
    released_by_actor_id: people.ada.id,
    deletion_resumes_at: "2026-11-19T10:00:00.000Z",
  }),
];

/** Ada Approver, an administrator and the Organization's records officer. */
const officer = session(people.ada, {
  organization: ["org.manage", "org.records.manage"],
  projects: { [PROJECT_ID]: ["project.read", "project.cases.read_all"] },
});

const cases = [
  caseRow(35, { id: caseId, title: "Ferncliff subaward" }),
  caseRow(36, { title: "Cedar Pike renewal" }),
];

const meetingId = "0190a000-0000-7000-8000-0000000000e1";
const meetings = [
  {
    id: meetingId,
    title: "Ferncliff site visit",
    starts_at: "2026-03-04T15:00:00.000Z",
    ends_at: null,
    source: "upload",
    platform_state: null,
    capture_state: "ended",
    attendees: 2,
    has_transcript: true,
    created_by_actor_id: members[0]?.actor_id ?? "",
  },
];

/** What the dialog offers, in its one read: the Project's cases and meetings. */
const choices = {
  cases: cases.map((c) => ({ id: c.id, project_id: PROJECT_ID, number: c.number, title: c.title })),
  meetings: meetings.map((m) => ({
    id: m.id,
    project_id: PROJECT_ID,
    title: m.title,
    starts_at: m.starts_at,
  })),
};

const queries = (rows: LegalHold[]) => [
  [legalHoldList.queryKey, { items: rows }],
  [memberList.queryKey, page(members)],
  [projectList.queryKey, page([purchasing()])],
  [keys.session(), officer],
  directoryQuery,
];
const sent: Record<string, unknown>[] = [];
const api =
  (writes: Route[] = [], after: LegalHold[] = holds) =>
  () => {
    sent.length = 0;
    mockApi([
      ...recorded(writes, sent),
      [/GET \/api\/v1\/members/, () => json(200, page(members))],
      [/GET \/api\/v1\/legal-holds\/choices/, () => json(200, choices)],
      [/GET \/api\/v1\/legal-holds/, () => json(200, { items: after, next_cursor: null })],
      [/GET \/api\/v1\/projects/, () => json(200, page([purchasing()]))],
    ]);
  };

const meta = {
  title: "Settings/Legal holds",
  component: HoldsPage,
  decorators: [withShell],
  beforeEach: api(),
  parameters: { layout: "fullscreen", queries: queries(holds) },
} satisfies Meta<typeof HoldsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const row = (n: number) => document.getElementById(`hold-${id(n)}`) as HTMLElement;
/** The form opens in a dialog, rendered at the end of the page, outside the story's canvas. */
type Play = Parameters<NonNullable<Story["play"]>>[0];
/** Opens Place hold and names the hold, answering the form. */
async function placing({ canvas, userEvent }: Play, name: string) {
  await userEvent.click(canvas.getByRole("button", { name: "Place hold" }));
  const form = await dialog();
  await userEvent.type(form.getByLabelText("Name"), name);
  return form;
}
const dialog = async () =>
  within(await within(document.body).findByRole("dialog", { name: "Place hold" }));

/**
 * Each hold in a row: its name and kind, what it covers in a sentence with its days and where it
 * stands, who placed it and the last export; Export and Release only while it is in force.
 */
export const List: Story = {
  play: async ({ canvas }) => {
    await expect(row(1)).toHaveTextContent(
      "Case 35 and 2 people · 1 March 2026 to 30 June 2026 · In force",
    );
    await expect(row(1)).toHaveTextContent(
      "Placed by Ada Approver on 20 September 2026. Exported by Ada Approver on 22 September 2026",
    );
    await expect(row(2)).toHaveTextContent("Request 2026-114 · Records request");
    await expect(row(3)).toHaveTextContent("Released. Deletion resumes 19 November 2026");
    await expect(within(row(3)).queryByRole("button", { name: /^Export/ })).toBeNull();
    await expect(
      within(row(3)).getByRole("button", { name: "Reactivate Ferncliff claim 3" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Export what Ferncliff claim 1 covers" }),
    ).toBeVisible();
    await expect(canvas.getByRole("heading", { level: 1, name: "Legal holds" })).toBeVisible();
  },
};

/** With none, the page says what a hold is for. */
export const Empty: Story = {
  parameters: { queries: queries([]) },
  beforeEach: api([], []),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("No legal holds. Place one to stop anything it covers from being deleted."),
    ).toBeVisible();
  },
};

/** Place hold opens the form; the hold placed is sent as typed, and its row takes focus. */
export const Place: Story = {
  beforeEach: api(
    [[/POST \/api\/v1\/legal-holds$/, () => json(201, hold(4))]],
    [hold(4), ...holds],
  ),
  play: async (context) => {
    const { userEvent } = context;
    const form = await placing(context, "Ferncliff claim 4");
    await userEvent.click(form.getByRole("radio", { name: "A records request" }));
    await userEvent.type(form.getByLabelText("Reason"), "A request under the state law.");
    await userEvent.click(form.getByRole("combobox", { name: "Cases" }));
    await userEvent.click(
      await within(document.body).findByRole("option", { name: "Case 35: Ferncliff subaward" }),
    );
    await userEvent.keyboard("{Escape}");
    // One meeting alone, without its case.
    await userEvent.click(form.getByRole("combobox", { name: "Meetings" }));
    await userEvent.click(
      await within(document.body).findByRole("option", {
        name: "Ferncliff site visit, 4 March 2026",
      }),
    );
    await userEvent.keyboard("{Escape}");
    await userEvent.type(form.getByLabelText("Material from"), "2026-03-01");
    await userEvent.click(form.getByRole("button", { name: "Place hold" }));
    await waitFor(() =>
      expect(sent).toEqual([
        {
          name: "Ferncliff claim 4",
          kind: "records_request",
          reason: "A request under the state law.",
          whole_organization: false,
          case_ids: [caseId],
          meeting_ids: [meetingId],
          custodian_actor_ids: [],
          starts_on: "2026-03-01",
          ends_on: null,
        },
      ]),
    );
    await waitFor(() => expect(row(4)).toHaveFocus());
  },
};

const SCOPE = "Choose at least one case, meeting, or person, or words, to hold.";

/** Place hold pressed with nothing filled in: the dialog, once it says what the hold must cover. */
async function placeEmpty(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (element: Element) => Promise<void> },
) {
  await userEvent.click(canvas.getByRole("button", { name: "Place hold" }));
  const form = await dialog();
  await userEvent.click(form.getByRole("button", { name: "Place hold" }));
  await expect(await form.findByText(SCOPE)).toBeVisible();
  return form;
}

/** What a hold must name is checked before it is sent, by the API's own rule: nothing is sent. */
export const Checked: Story = {
  play: async ({ canvas, userEvent }) => {
    await placeEmpty(canvas, userEvent);
    await expect(sent).toEqual([]);
  },
};

/**
 * An empty Place hold shows every problem at once, and what the hold must cover clears as a case
 * is chosen, as every field's problem clears as it changes (IN-5).
 */
export const AScopeProblemClearsAsTheScopeChanges: Story = {
  play: async ({ canvas, userEvent }) => {
    const form = await placeEmpty(canvas, userEvent);
    await expect(form.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    await expect(form.getByLabelText("Reason")).toHaveAttribute("aria-invalid", "true");
    await userEvent.click(form.getByRole("combobox", { name: "Cases" }));
    await userEvent.click((await within(document.body).findAllByRole("option"))[0] as HTMLElement);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(form.queryByText(SCOPE)).toBeNull());
    await expect(sent).toEqual([]);
  },
};

/** The server's problem at a field shows at that field. */
export const Refused: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/legal-holds$/,
      () =>
        json(
          400,
          failure("invalid", "Name a hold no other hold has.", {
            issues: [{ path: ["name"], message: "Name a hold no other hold has." }],
          }),
        ),
    ],
  ]),
  play: async (context) => {
    const { userEvent } = context;
    const form = await placing(context, "Ferncliff claim");
    await userEvent.type(form.getByLabelText("Reason"), "A notice of claim.");
    await userEvent.click(form.getByRole("combobox", { name: "People" }));
    await userEvent.click((await within(document.body).findAllByRole("option"))[0] as HTMLElement);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(form.getByRole("button", { name: "Place hold" }));
    await expect(await form.findByText("Name a hold no other hold has.")).toBeVisible();
  },
};

/** Words alone are a hold: a standing query over everything written now or later. */
export const ByWords: Story = {
  name: "By words",
  beforeEach: api(
    [[/POST \/api\/v1\/legal-holds$/, () => json(201, hold(5, { search_terms: "zebra" }))]],
    [hold(5, { search_terms: "zebra" }), ...holds],
  ),
  play: async (context) => {
    const { userEvent } = context;
    const form = await placing(context, "Zebra request");
    await userEvent.type(form.getByLabelText("Reason"), "A records request naming words.");
    await userEvent.type(form.getByLabelText("Words"), "zebra");
    await userEvent.click(form.getByRole("button", { name: "Place hold" }));
    await waitFor(() =>
      expect(sent).toEqual([expect.objectContaining({ search_terms: "zebra", case_ids: [] })]),
    );
  },
};

/** Release asks first, naming the 30 days; the list read again shows it released. */
export const Release: Story = {
  beforeEach: api(
    [[/POST \/api\/v1\/legal-holds\/[^/]+\/release$/, () => json(200, holds[2])]],
    [hold(1, { state: "released", deletion_resumes_at: "2026-11-19T10:00:00.000Z" })],
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Release Ferncliff claim 1" }));
    const asked = await screen.findByRole("alertdialog", { name: "Release Ferncliff claim 1?" });
    await expect(asked).toHaveAccessibleDescription(
      "What it covers can be deleted again 30 days from now.",
    );
    await waitFor(() =>
      expect(within(asked).getByRole("button", { name: "Cancel" })).toHaveFocus(),
    );
    await userEvent.click(within(asked).getByRole("button", { name: "Release" }));
    await expect(
      await canvas.findByText(/Released\. Deletion resumes 19 November 2026/),
    ).toBeVisible();
  },
};

/** Export answers a link to the ZIP, valid five minutes, with how many items it holds. */
export const Export: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/legal-holds\/[^/]+\/export$/,
      () =>
        json(201, {
          export: {
            id: id(60),
            exported_at: at,
            exported_by_actor_id: people.ada.id,
            counts: {},
            file_id: id(61),
          },
          counts: {
            transcript_segment: 12,
            personal_notes: 2,
            unsent_text: 0,
            context_item: 0,
            page_revision: 0,
            held_copy: 1,
          },
          download_url: "https://storage.example/export.zip",
          download_url_expires_at: at,
        }),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Export what Ferncliff claim 1 covers" }),
    );
    const link = await canvas.findByRole("link", { name: "Download the export" });
    await expect(link).toHaveAttribute("href", "https://storage.example/export.zip");
    await expect(row(1)).toHaveTextContent("15 items. The link works for five minutes.");
  },
};

/**
 * Holding the whole organization names no cases or people, and asks first, naming what it holds,
 * every person's private notes among it; only then is it sent.
 */
export const WholeOrganization: Story = {
  beforeEach: api(
    [[/POST \/api\/v1\/legal-holds$/, () => json(201, hold(5, { whole_organization: true }))]],
    [hold(5, { whole_organization: true, cases: [], custodians: [] }), ...holds],
  ),
  play: async (context) => {
    const { userEvent } = context;
    const form = await placing(context, "Agency-wide claim");
    await userEvent.type(form.getByLabelText("Reason"), "A notice of claim.");
    await userEvent.click(form.getByRole("checkbox", { name: "The whole organization" }));
    await expect(form.queryByRole("combobox", { name: "Cases" })).toBeNull();
    await userEvent.click(form.getByRole("button", { name: "Place hold" }));
    await expect(sent).toEqual([]);
    // Asked over the Place hold dialog, which stays under it.
    const asked = await screen.findByRole("alertdialog", {
      name: "Hold everything in the organization?",
    });
    await expect(asked).toHaveAccessibleDescription(
      "This holds every case, meeting, transcript, page, and linked item, and every person's private notes and what they have typed but not sent.",
    );
    await userEvent.click(within(asked).getByRole("button", { name: "Hold everything" }));
    await waitFor(() =>
      expect(sent).toEqual([
        {
          name: "Agency-wide claim",
          kind: "litigation",
          reason: "A notice of claim.",
          whole_organization: true,
          case_ids: [],
          meeting_ids: [],
          custodian_actor_ids: [],
          starts_on: null,
          ends_on: null,
        },
      ]),
    );
    await waitFor(() => expect(row(5)).toHaveTextContent("The whole organization"));
  },
};

/**
 * A case chosen before The whole organization is ticked never skips the question: what is sent
 * holds no case, so it is asked, and nothing is sent until it is answered.
 */
export const WholeOrganizationAfterACaseIsAsked: Story = {
  ...WholeOrganization,
  play: async (context) => {
    const { userEvent } = context;
    const form = await placing(context, "Agency-wide claim");
    await userEvent.click(form.getByRole("combobox", { name: "Cases" }));
    await userEvent.click((await within(document.body).findAllByRole("option"))[0] as HTMLElement);
    await userEvent.keyboard("{Escape}");
    await userEvent.type(form.getByLabelText("Reason"), "A notice of claim.");
    await userEvent.click(form.getByRole("checkbox", { name: "The whole organization" }));
    await userEvent.click(form.getByRole("button", { name: "Place hold" }));
    const asked = await screen.findByRole("alertdialog", {
      name: "Hold everything in the organization?",
    });
    await waitFor(() => expect(asked).toBeVisible());
    await expect(sent).toEqual([]);
  },
};

/** Escape on "Hold everything", asked over Place hold, closes the question alone. */
export const WholeOrganizationEscape: Story = {
  play: async (context) => {
    const { userEvent } = context;
    const form = await placing(context, "Agency-wide claim");
    await userEvent.type(form.getByLabelText("Reason"), "A notice of claim.");
    await userEvent.click(form.getByRole("checkbox", { name: "The whole organization" }));
    await userEvent.click(form.getByRole("button", { name: "Place hold" }));
    await screen.findByRole("alertdialog", { name: "Hold everything in the organization?" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await expect(screen.getByRole("dialog", { name: "Place hold" })).toBeInTheDocument();
    await expect(sent).toEqual([]);
  },
};

/** A released hold is reactivated at once; the list read again shows it in force. */
export const Reactivate: Story = {
  beforeEach: api(
    [[/POST \/api\/v1\/legal-holds\/[^/]+\/reactivate$/, () => json(200, hold(3))]],
    [hold(1), hold(2), hold(3)],
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Reactivate Ferncliff claim 3" }));
    await waitFor(() => expect(sent).toEqual([{}]));
    await waitFor(() => expect(row(3)).toHaveTextContent("In force"));
  },
};

/** A hold released today, still protecting what it covered. */
const releasedToday = hold(6, {
  state: "released",
  released_at: at,
  released_by_actor_id: people.ada.id,
  deletion_resumes_at: "2099-01-01T00:00:00.000Z",
});

/** Ending a released hold's protection asks first; the list read again says when it ended. */
export const EndProtection: Story = {
  parameters: { queries: queries([releasedToday]) },
  beforeEach: api(
    [[/POST \/api\/v1\/legal-holds\/[^/]+\/end-protection$/, () => json(200, releasedToday)]],
    [
      {
        ...releasedToday,
        protection_ended_at: "2026-10-21T10:00:00.000Z",
        deletion_resumes_at: "2026-10-21T10:00:00.000Z",
      },
    ],
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "End the protection of Ferncliff claim 6 now" }),
    );
    const asked = await screen.findByRole("alertdialog", {
      name: "End the protection of Ferncliff claim 6 now?",
    });
    await expect(asked).toHaveAccessibleDescription(
      "What it covered can be deleted at once, by schedule or by a person.",
    );
    await userEvent.click(within(asked).getByRole("button", { name: "End protection" }));
    await expect(
      await canvas.findByText(/Released\. Protection ended 21 October 2026/),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "End the protection of Ferncliff claim 6 now" }),
    ).toBeNull();
  },
};
