import type { PageDoc, ReferenceAttrs } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import type { PageDetail } from "@/lib/pages";
import { caseDetail, failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  listboxClosed,
  mockApi,
  never,
  PROJECT_ID,
  people,
  session,
} from "@/testing/stories";
import { PageView } from "./page-view";

const PAGE_ID = "0190a000-0000-7000-8000-00000000a001";
const HEAD = "0190a000-0000-7000-8000-00000000a002";
const POLICY = "0190a000-0000-7000-8000-00000000a003";
const REF = "0190a000-0000-7000-8000-00000000a004";
const VERSION = "0190a000-0000-7000-8000-00000000a005";

const quote: ReferenceAttrs = {
  id: REF,
  target_kind: "policy_version",
  target_id: POLICY,
  target_version: 3,
  target_block_id: null,
  target_start: 0,
  target_end: 18,
  quote: "Two written quotes",
  label: "Procurement policy, version 3",
};

const content: PageDoc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { id: "h1", level: 2 }, content: [{ type: "text", text: "Budget" }] },
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "Sentinel the vendor gave one quote, short of " },
        { type: "reference", attrs: quote },
        { type: "text", text: "." },
      ],
    },
  ],
};

function detail(fields: Partial<PageDetail> = {}): PageDetail {
  return {
    id: PAGE_ID,
    project_id: PROJECT_ID,
    case_id: CASE_ID,
    kind: "determination",
    title: "Risk determination",
    outline_id: null,
    head_revision_id: HEAD,
    head_number: 2,
    writer_actor_id: people.ada.id,
    writer_until: "2026-10-15T10:10:00.000Z",
    ready_to_freeze_at: null,
    document_id: null,
    frozen_version_id: null,
    frozen_version_number: null,
    frozen_revision_id: null,
    archived_at: null,
    created_at: "2026-10-15T09:00:00.000Z",
    updated_at: "2026-10-15T10:00:00.000Z",
    created_by_actor_id: people.ada.id,
    head: {
      id: HEAD,
      page_id: PAGE_ID,
      number: 2,
      base_revision_id: null,
      restored_from_revision_id: null,
      restored_from_number: null,
      text_hash: "a".repeat(64),
      previous_hash: "b".repeat(64),
      hash: "c".repeat(64),
      draft_id: null,
      frozen_version_number: null,
      channel: "web",
      created_at: "2026-10-15T10:00:00.000Z",
      created_by_actor_id: people.ada.id,
      content,
      spans: [],
      changes: [],
    },
    suggestions: [],
    ...fields,
  };
}

const writer = session(people.ada, {
  organization: [],
  projects: { [PROJECT_ID]: ["project.read", "project.write"] },
});

const at = { project_id: PROJECT_ID, case_id: CASE_ID, page_id: PAGE_ID };

/** The reads a page's story seeds: names, the writer, the case, and the page as given. */
const queriesFor = (page: PageDetail) => [
  ...caseQueries(),
  [keys.session(), writer],
  [keys.caseDetail(CASE_ID), caseDetail()],
  [keys.page(CASE_ID, PAGE_ID), page],
];

const meta = {
  title: "Pages/Page",
  component: PageView,
  args: { at },
  parameters: { queries: queriesFor(detail()) },
  beforeEach: () => mockApi([]),
} satisfies Meta<typeof PageView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The writer's own page: its kind and title, the editor with a heading and a reference, Freeze. */
export const Writing: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("heading", { name: "Risk determination" })).toBeVisible();
    await expect(await canvas.findByText("Procurement policy, version 3")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Freeze" })).toBeEnabled();
  },
};

/** Someone else holds the writer's place: their name shows, and Freeze is theirs to press. */
export const SomeoneEditing: Story = {
  parameters: { queries: queriesFor(detail({ writer_actor_id: people.rowan.id })) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/is editing/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Freeze" })).toBeNull();
  },
};

/** A suggestion waits for the writer, with what it changes word by word, and Accept or Discard. */
export const WithSuggestion: Story = {
  parameters: {
    queries: queriesFor(
      detail({
        suggestions: [
          {
            draft_id: "0190a000-0000-7000-8000-00000000a0d1",
            suggested_by_actor_id: people.rowan.id,
            base_revision_id: HEAD,
            created_at: "2026-10-15T10:05:00.000Z",
            content,
            changes: [
              {
                block_id: "h1",
                change: "changed",
                segments: [
                  { op: "equal", text: "Budget" },
                  { op: "insert", text: " and risk" },
                ],
              },
            ],
          },
        ],
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/suggested a change/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Accept" })).toBeVisible();
  },
};

/** Frozen at the head: the Version it became and Add to a requirement; nothing more to freeze. */
export const Frozen: Story = {
  parameters: {
    queries: queriesFor(
      detail({
        document_id: "0190a000-0000-7000-8000-00000000a0c1",
        frozen_version_id: VERSION,
        frozen_version_number: 1,
        frozen_revision_id: HEAD,
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Frozen as version 1")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Add to" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Freeze" })).toBeNull();
  },
};

/** Freeze waits for the server: "Freezing" and no Version until it answers. */
export const Freezing: Story = {
  beforeEach: () => mockApi([[/POST \/api\/v1\/.*\/freeze$/, never]]),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Freeze" }));
    await expect(await canvas.findByRole("button", { name: "Freezing…" })).toBeDisabled();
    await expect(canvas.queryByText(/Frozen as version/)).toBeNull();
  },
};

/** A refused Freeze names each reference it found wrong, and marks it in the text. */
export const FreezeRefused: Story = {
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/.*\/freeze$/,
        () =>
          json(
            422,
            failure("refused", "Sentinel the quote from Procurement policy no longer matches.", {
              refusal: {
                code: "references-unresolved",
                message: "Sentinel the quote from Procurement policy no longer matches.",
              },
              report: {
                blocking: true,
                findings: [
                  {
                    code: "quote-changed",
                    level: "blocking",
                    message: "Sentinel the quote from Procurement policy no longer matches.",
                    referenceIds: [REF],
                    blockIds: ["p1"],
                  },
                ],
              },
            }),
          ),
      ],
    ]),
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Freeze" }));
    const alert = await canvas.findByRole("alert");
    await expect(
      within(alert).getByText("Sentinel the quote from Procurement policy no longer matches."),
    ).toBeVisible();
    await waitFor(() =>
      expect(canvasElement.querySelector('[data-flagged="true"]')).not.toBeNull(),
    );
  },
};

const citable = [
  {
    target_kind: "policy_version" as const,
    target_id: POLICY,
    target_version: 3,
    target_block_id: null,
    label: "Procurement policy, version 3",
    detail: null,
    quotable: true,
    href: null,
  },
  {
    target_kind: "decision" as const,
    target_id: "0190a000-0000-7000-8000-00000000a006",
    target_version: null,
    target_block_id: null,
    label: "Sentinel approval",
    detail: "Approved",
    quotable: false,
    href: null,
  },
];

/**
 * "[[" opens the cite menu with focus kept in the editor, which names the menu and its active
 * option, and a status says how many match; Down moves and Enter cites the one it moved to.
 */
export const CiteWithKeys: Story = {
  parameters: {
    queries: [
      ...queriesFor(detail()),
      [keys.referenceTargets(CASE_ID, { q: "" }), { items: citable }],
    ],
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const editor = await canvas.findByRole("textbox", { name: "Risk determination" });
    // "[[" types one "[" in userEvent's syntax.
    await userEvent.type(editor, " [[[[");
    const body = within(canvasElement.ownerDocument.body);
    const listbox = await body.findByRole("listbox", { name: "What you can cite" });
    await expect(editor).toHaveFocus();
    await expect(editor).toHaveAttribute("aria-controls", listbox.id);
    const [first, second] = within(listbox).getAllByRole("option");
    await waitFor(() => expect(editor).toHaveAttribute("aria-activedescendant", first?.id));
    await expect(body.getByRole("status")).toHaveTextContent("2 sources match.");
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(editor).toHaveAttribute("aria-activedescendant", second?.id));
    await userEvent.keyboard("{Enter}");
    await expect(await within(editor).findByText("Sentinel approval")).toBeVisible();
    await waitFor(() => expect(editor).not.toHaveAttribute("aria-activedescendant"));
    await expect(editor).not.toHaveAttribute("aria-controls");
    await listboxClosed();
  },
};
