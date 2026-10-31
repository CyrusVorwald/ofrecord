import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { type DraftDetail, draftOptions } from "@/lib/act-drafts";
import { keys } from "@/lib/keys";
import { failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  mockApi,
  PROJECT_ID,
  people,
  preview,
  session,
  withShell,
  withToaster,
} from "@/testing/stories";
import { DraftPage } from "./draft-page";

const DRAFT_ID = "0190a000-0000-7000-8000-0000000000f1";
const at = "2026-10-14T09:00:00.000Z";

/** The case a Draft is on, and the requirement a decision is on. */
const caseSubject = (requirement: string | null): DraftDetail["subject"] => ({
  kind: "case",
  id: CASE_ID,
  label: "Laptops for the field team",
  project_slug: "purchasing",
  case_number: 35,
  case_title: "Laptops for the field team",
  requirement_id: requirement ? "approval" : null,
  requirement_name: requirement,
  object_slug: null,
});

/** Every sentence the server would write is a sentinel the story finds as is. */
const draft = (fields: Partial<DraftDetail> = {}): DraftDetail => ({
  id: DRAFT_ID,
  operation: "create-comment",
  title: "New comment",
  act: "Post comment",
  status: "open",
  confirmation: "Sentinel add a comment to case 35.",
  why: ["text"],
  drafted_via: "mcp:claude-code",
  drafted_by: "Claude Code",
  edited: false,
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  url: `http://localhost/drafts/${DRAFT_ID}`,
  created_at: at,
  subject: caseSubject(null),
  changes: ["Sentinel a comment is added."],
  audience: [],
  decision: {
    effect: "draft",
    why: ["text"],
    rule: { kind: "builtin", layer: "builtin", id: "text", version: 1, effect: "draft" },
    matched: [],
  },
  base_version: 4,
  case_version: 4,
  stale_changes: null,
  input: { case_id: CASE_ID, body: "Looks right." },
  amended_input: null,
  fields: [
    {
      field: "body",
      label: "Text",
      kind: "text",
      old: null,
      proposed: "Looks right.",
      value: "Looks right.",
      included: true,
      optional: false,
    },
  ],
  provenance: [{ field: "body", spans: [{ start: 0, end: 12, by: "model" }] }],
  discard_reason: null,
  resolved_at: null,
  result: null,
  ...fields,
});

const values = draft({
  operation: "update-record",
  case_id: null,
  subject: {
    kind: "record",
    id: CASE_ID,
    label: "Northwind Traders",
    project_slug: "purchasing",
    case_number: null,
    case_title: null,
    requirement_id: null,
    requirement_name: null,
    object_slug: "vendors",
  },
  confirmation: "Sentinel change the record's values.",
  why: ["text"],
  input: { record_id: CASE_ID, values: { vendor: "Ferncliff", amount: "1250.00" } },
  fields: [
    {
      field: "values.vendor",
      label: "Vendor",
      kind: "text",
      old: "Northwind",
      proposed: "Ferncliff",
      value: "Ferncliff",
      included: true,
      optional: true,
    },
    {
      field: "values.amount",
      label: "Amount",
      kind: "value",
      old: "1,200.00 USD",
      proposed: "1250.00",
      value: "1250.00",
      included: true,
      optional: true,
    },
  ],
  provenance: [{ field: "values.vendor", spans: [{ start: 0, end: 9, by: "model" }] }],
});

const decision = draft({
  operation: "decide",
  title: "Decision on Approval",
  act: "Decide",
  confirmation: "Sentinel approve satisfies Approval.",
  why: ["judgement"],
  subject: caseSubject("Approval"),
  input: {
    case_id: CASE_ID,
    requirement_id: "approval",
    outcome: "Approve",
    reason: "Within budget.",
  },
  fields: [
    {
      field: "outcome",
      label: "Outcome",
      kind: "value",
      old: null,
      proposed: "Approve",
      value: "Approve",
      included: true,
      optional: false,
    },
    {
      field: "reason",
      label: "Reason",
      kind: "text",
      old: null,
      proposed: "Within budget.",
      value: "Within budget.",
      included: true,
      optional: true,
    },
  ],
  provenance: [{ field: "reason", spans: [{ start: 0, end: 14, by: "model" }] }],
});

const reader = session(people.ada, {
  organization: [],
  projects: { [PROJECT_ID]: ["project.read", "project.write"] },
});
const queries = (d: DraftDetail) => [
  [draftOptions(DRAFT_ID).queryKey, d],
  [keys.session(), reader],
];
let sent: { line: string; body: Record<string, unknown> }[] = [];
const api =
  (after: DraftDetail = draft({ status: "sent" })) =>
  () => {
    sent = [];
    mockApi([
      [
        /(PATCH|POST) \/api\/v1\/drafts\//,
        (request, body) => {
          sent.push({ line: `${request.method} ${new URL(request.url).pathname}`, body });
          return json(200, request.url.endsWith("/send") ? { draft: after, result: {} } : after);
        },
      ],
      [/GET \/api\/v1\/drafts\//, () => json(200, after)],
    ]);
  };

const meta = {
  title: "Drafts/Draft page",
  component: DraftPage,
  args: { draftId: DRAFT_ID },
  parameters: { layout: "fullscreen", queries: queries(draft()) },
  beforeEach: api(),
  decorators: [withShell],
} satisfies Meta<typeof DraftPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * An open Draft reads as the act: the case it is on, the act in its confirmation's words, who
 * drafted it in words beside a mark, the text editable, what sending does, and why it waits.
 */
export const Open: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "New comment" })).toBeVisible();
    // The act's confirmation under the heading, and the act on its button (CP-10).
    await expect(canvas.getByText("Sentinel add a comment to case 35.")).toBeVisible();
    await expect(canvas.getByText("Drafted in Claude Code")).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "Text" })).toHaveValue("Looks right.");
    await expect(canvas.getByText("Sentinel a comment is added.")).toBeVisible();
    await expect(canvas.getByText("It carries text the model wrote.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Post comment" })).toBeEnabled();
  },
};

/**
 * Editing the text marks the Draft edited by the reader and keeps the edit, with who wrote which
 * part, before it is sent, so the Draft sent is the one the page shows.
 */
export const EditThenSend: Story = {
  play: async ({ canvas, userEvent }) => {
    const text = canvas.getByRole("textbox", { name: "Text" });
    await userEvent.click(text);
    await userEvent.keyboard("{End} Thanks.");
    await userEvent.click(canvas.getByRole("button", { name: "Post comment" }));
    await waitFor(() => expect(sent.map((s) => s.line)).toHaveLength(2));
    await expect(sent[0]?.line).toBe(`PATCH /api/v1/drafts/${DRAFT_ID}`);
    await expect(sent[0]?.body).toMatchObject({
      input: { case_id: CASE_ID, body: "Looks right. Thanks." },
      provenance: [
        {
          field: "body",
          spans: [
            { start: 0, end: 12, by: "model" },
            { start: 12, end: 20, by: "person" },
          ],
        },
      ],
    });
    await expect(sent[1]?.body).toEqual({
      input: { case_id: CASE_ID, body: "Looks right. Thanks." },
      base_version: 4,
    });
  },
};

/** Once edited, the label says so in words until it is sent. */
export const Edited: Story = {
  parameters: {
    queries: queries(
      draft({ edited: true, amended_input: { case_id: CASE_ID, body: "Looks right to me." } }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Drafted in Claude Code, edited by you")).toBeVisible();
  },
};

/**
 * A record's values: each labelled, what the record holds now and what the Draft sets, read aloud
 * as "from … to …", each with a tick to leave it out; the send button counts the values ticked.
 */
export const Values: Story = {
  parameters: { queries: queries(values) },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("from 1,200.00 USD to 1250.00")).toBeInTheDocument();
    await expect(canvas.getByText("Now Northwind")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Update 2 values" })).toBeVisible();
    await userEvent.click(canvas.getByRole("checkbox", { name: /Amount/ }));
    await expect(canvas.getByRole("button", { name: "Update 1 value" })).toBeVisible();
    await expect(canvas.getByText("Left out")).toBeVisible();
  },
};

/** Minutes the assistant drafted: a new page, its content shown and edited as the page it makes. */
const minutesDoc = {
  type: "doc" as const,
  content: [
    {
      type: "heading" as const,
      attrs: { id: "h1", level: 2 as const },
      content: [{ type: "text" as const, text: "Decisions" }],
    },
    {
      type: "paragraph" as const,
      attrs: { id: "p1" },
      content: [{ type: "text" as const, text: "The second quote arrives on Friday." }],
    },
  ],
};
const minutes = draft({
  operation: "create-page",
  title: "New page: Minutes",
  act: "Create page",
  confirmation: "Sentinel start the minutes of case 35.",
  input: { case_id: CASE_ID, id: DRAFT_ID, kind: "minutes", title: "Minutes", content: minutesDoc },
  fields: [
    {
      field: "title",
      label: "Title",
      kind: "value",
      old: null,
      proposed: "Minutes",
      value: "Minutes",
      included: true,
      optional: false,
    },
    {
      field: "content",
      label: "Page",
      kind: "page",
      old: null,
      proposed: minutesDoc,
      value: minutesDoc,
      included: true,
      optional: false,
    },
  ],
  provenance: [],
});

/** A new page's content reads as the page, in the page editor, never as its stored form. */
export const NewPage: Story = {
  parameters: { queries: queries(minutes) },
  play: async ({ canvas }) => {
    const page = await canvas.findByRole("textbox", { name: "Page" });
    await expect(within(page).getByRole("heading", { name: "Decisions" })).toBeVisible();
    await expect(canvas.queryByText(/"type":"doc"/)).toBeNull();
  },
};

/**
 * A record's Draft names the record it changes, in the trail and above the act, and goes back to
 * it, as Attio's card heads itself with its target.
 */
export const RecordSubject: Story = {
  parameters: { queries: queries(values) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Northwind Traders" })).toHaveAttribute(
      "href",
      `/projects/purchasing/objects/vendors/records/${CASE_ID}`,
    );
    await expect(canvas.getByRole("link", { name: "Open the record" })).toBeVisible();
  },
};

/** An act someone outside would see names them before sending (DECISIONS.md, "Visible to …"). */
export const Audience: Story = {
  parameters: {
    queries: queries(draft({ why: ["text"], audience: ["Ferncliff Housing Alliance"] })),
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Visible to Ferncliff Housing Alliance, outside the organization."),
    ).toBeVisible();
  },
};

/** Cmd or Ctrl with Enter sends from the page, as Claude's approval card takes it. */
export const SendKey: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("textbox", { name: "Text" }));
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(sent.at(-1)?.line).toBe(`POST /api/v1/drafts/${DRAFT_ID}/send`));
  },
};

/** A decision drafted for the reader reads as the decision: the requirement, the outcome, the reason. */
export const Decision: Story = {
  parameters: { queries: queries(decision) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Laptops for the field team · Approval")).toBeVisible();
    await expect(canvas.getByText("Only a person decides a review or an approval.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Decide" })).toBeVisible();
  },
};

/**
 * Stale: the case changed since the draft was made, said first with what changed; Send waits until
 * the reader reviews it again, which sends the case's version now as the base.
 */
export const Stale: Story = {
  parameters: {
    queries: queries(
      draft({ status: "stale", case_version: 6, stale_changes: ["Sentinel the vendor changed."] }),
    ),
  },
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByText("This case changed since the draft was made. Review it again."),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel the vendor changed.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Post comment" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Review again" }));
    await sendsAtNow(canvas, userEvent);
  },
};

/** Send, once reviewed again, names the case's version now as the base. */
async function sendsAtNow(
  canvas: { getByRole: (role: "button", options: { name: string }) => HTMLElement },
  userEvent: { click: (element: HTMLElement) => Promise<void> },
  /** The act's button: a comment's, unless said. */
  name = "Post comment",
) {
  await userEvent.click(canvas.getByRole("button", { name }));
  await waitFor(() => expect(sent.at(-1)?.body).toMatchObject({ base_version: 6 }));
}

const closing = draft({
  operation: "close-case",
  title: "Draft",
  act: "Send",
  confirmation: "Sentinel close case 35.",
  why: ["command"],
  status: "stale",
  case_version: 6,
  stale_changes: ["Sentinel the quote was replaced."],
  input: { project_id: PROJECT_ID, case_id: CASE_ID, reason: "Bought elsewhere." },
  fields: [],
  provenance: [],
  changes: ["Sentinel closing it as drafted."],
});

/**
 * A stale command, reviewed again, is rehearsed on the case as it now stands: the confirmation and
 * what sending does are today's, and the send names the case's version now (GitHub's stale review).
 */
export const StaleReviewed: Story = {
  parameters: { queries: queries(closing) },
  beforeEach: () => {
    sent = [];
    mockApi([
      [
        /POST \/api\/v1\/projects\/.*\/close-case\?dry_run=true$/,
        () => json(200, preview("Sentinel close case 35 now.", ["Sentinel closing it today."])),
      ],
      [
        /POST \/api\/v1\/drafts\//,
        (request, body) => {
          sent.push({ line: `${request.method} ${new URL(request.url).pathname}`, body });
          return json(200, { draft: draft({ status: "sent" }), result: {} });
        },
      ],
      [/GET \/api\/v1\/drafts\//, () => json(200, closing)],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Sentinel closing it as drafted.")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Review again" }));
    await expect(
      await canvas.findByText("Sending it now: Sentinel close case 35 now."),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel closing it today.")).toBeVisible();
    await expect(canvas.queryByText("Sentinel closing it as drafted.")).toBeNull();
    await sendsAtNow(canvas, userEvent, "Send");
  },
};

/** A stale command the case refuses now can no longer be sent: the reason, and Discard alone. */
export const StaleRefused: Story = {
  parameters: { queries: queries(closing) },
  beforeEach: () =>
    mockApi([
      [
        /\?dry_run=true$/,
        () =>
          json(
            422,
            failure("refused", "Sentinel this case ended.", {
              refusal: { code: "case-ended", message: "Sentinel this case ended." },
            }),
          ),
      ],
      [/GET \/api\/v1\/drafts\//, () => json(200, closing)],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review again" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Sentinel this case ended. This draft can no longer be sent.",
    );
    await expect(canvas.queryByRole("button", { name: "Send" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Discard" })).toBeVisible();
  },
};

/**
 * A Draft the case moved past for good, its requirement settled or the case ended, says what
 * changed and offers Discard alone.
 */
export const Unsendable: Story = {
  parameters: {
    queries: queries(
      draft({
        ...decision,
        status: "superseded",
        stale_changes: ["Sentinel Avery Admin chose Approve."],
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("This draft can no longer be sent. The case moved on since it was made."),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel Avery Admin chose Approve.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Decide" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Discard" })).toBeVisible();
  },
};

/** The toast's region, where a discard says it is held. */
const toasts = () => within(document.body).getByRole("region", { name: "Notifications" });

/**
 * Discard acts at once (review S7): the page reads as discarded, focus on its heading, and the
 * write waits under a toast with Undo, so the drafter is told only once the toast closes; closed,
 * the discard is sent, with no reason asked.
 */
/**
 * The Draft's discard and restore on a server that remembers which it holds (eow-c C8): GET
 * answers the Draft as the last POST left it.
 */
const lifecycle = () => () => {
  sent = [];
  let now = draft();
  mockApi([
    [
      /POST \/api\/v1\/drafts\/[^/]+\/(discard|restore)/,
      (request, body) => {
        const path = new URL(request.url).pathname;
        sent.push({ line: `POST ${path}`, body });
        now = path.endsWith("/discard")
          ? draft({ status: "discarded", resolved_at: new Date().toISOString() })
          : draft();
        return json(200, now);
      },
    ],
    [/GET \/api\/v1\/drafts\//, () => json(200, now)],
  ]);
};

/**
 * Discard is sent at once and the page reads discarded, its Undo in a toast (FB-1): the server
 * holds the discard for its window, so nothing is lost should the tab close (eow-c C8).
 */
export const Discard: Story = {
  decorators: [withToaster],
  beforeEach: lifecycle(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Discard" }));
    await expect(screen.queryByRole("alertdialog")).toBeNull();
    await expect(canvas.getByRole("status")).toHaveTextContent("You discarded this draft.");
    await expect(document.getElementById("draft-heading")).toHaveFocus();
    await within(toasts()).findByRole("dialog", { name: "Discarded the draft" });
    await waitFor(() =>
      expect(sent.map((s) => s.line)).toEqual([`POST /api/v1/drafts/${DRAFT_ID}/discard`]),
    );
  },
};

/** Undo restores the draft on the server, as it was, and the page shows it open again. */
export const DiscardUndone: Story = {
  decorators: [withToaster],
  beforeEach: lifecycle(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Discard" }));
    const toast = await within(toasts()).findByRole("dialog", { name: "Discarded the draft" });
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await expect(await canvas.findByRole("button", { name: "Discard" })).toBeVisible();
    await expect(sent.map((s) => s.line)).toEqual([
      `POST /api/v1/drafts/${DRAFT_ID}/discard`,
      `POST /api/v1/drafts/${DRAFT_ID}/restore`,
    ]);
  },
};

/** Restore, the opposite act, while the server holds the discard, should the toast be gone. */
export const DiscardRestored: Story = {
  decorators: [withToaster],
  beforeEach: lifecycle(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Discard" }));
    // Painted with the discard, never arriving after it (eow-c review 6).
    const restore = canvas.getByRole("button", { name: "Restore" });
    await userEvent.click(restore);
    const discard = await canvas.findByRole("button", { name: "Discard" });
    await waitFor(() => expect(discard).toHaveFocus());
    await expect(sent.map((s) => s.line).at(-1)).toBe(`POST /api/v1/drafts/${DRAFT_ID}/restore`);
  },
};

/** A sent Draft says so, with no label: the act is the reader's now. */
export const Sent: Story = {
  parameters: { queries: queries(draft({ status: "sent", resolved_at: at })) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("You sent this draft.");
    await expect(canvas.queryByText("Drafted in Claude Code")).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Post comment" })).toBeNull();
  },
};

/** A discarded Draft keeps its reason. */
export const Discarded: Story = {
  parameters: {
    queries: queries(draft({ status: "discarded", discard_reason: "The vendor is wrong." })),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "You discarded this draft: The vendor is wrong.",
    );
  },
};
