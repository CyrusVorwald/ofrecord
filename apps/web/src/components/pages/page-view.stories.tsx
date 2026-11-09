import type { PageDoc, ReferenceAttrs } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { type PageDetail, revisionList } from "@/lib/pages";
import { caseDetail, failure, json } from "@/testing/fixtures";
import {
  assistantMeta,
  CASE_ID,
  caseQueries,
  decideDraft,
  held,
  listboxClosed,
  mockApi,
  never,
  openMenu,
  PROJECT_ID,
  page,
  people,
  type Route,
  release,
  session,
  withToaster,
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

/** Freeze waits for the server: "Sending" and no Version until it answers. */
export const Freezing: Story = {
  beforeEach: () => mockApi([[/POST \/api\/v1\/.*\/freeze$/, never]]),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Freeze" }));
    await expect(await canvas.findByRole("button", { name: "Sending" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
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

/** The writes a story's page sent, by what they were, since its mock API was set up. */
const sentHere: string[] = [];
const SAVE = /POST \/api\/v1\/.*\/pages\/[^/]+\/revisions$/;
const recording =
  (what: string, answer: Route[1]): Route[1] =>
  (request, body) => {
    sentHere.push(what);
    return answer(request, body);
  };
const saveFailed = () =>
  json(500, {
    error: { code: "internal", message: "Sentinel the server failed.", request_id: "req-save" },
  });

/** The save a newer head turns back. */
const turnedBack = () =>
  json(409, failure("conflict", "Sentinel the page changed since you read it."));

/** The reader types at the end of the page's text. */
const typeInto = async (canvas: Parameters<NonNullable<Story["play"]>>[0]["canvas"]) => {
  const editor = await canvas.findByRole("textbox", { name: "Risk determination" });
  await userEvent.type(editor, " More words");
  return editor;
};

/** A Freeze story's API: its save answered by `save`, then `more`, and a freeze recorded, never answered. */
const freezeAfter =
  (save: Route[1], ...more: Route[]) =>
  () => {
    sentHere.length = 0;
    mockApi([
      [SAVE, recording("save", save)],
      ...more,
      [/POST \/api\/v1\/.*\/freeze$/, recording("freeze", never)],
    ]);
  };

/** The reader types, then presses Freeze. */
const typeAndFreeze = async (canvas: Parameters<NonNullable<Story["play"]>>[0]["canvas"]) => {
  await typeInto(canvas);
  await userEvent.click(canvas.getByRole("button", { name: "Freeze" }));
};

/**
 * Freeze pressed while a save is out that then fails: it reads Sending from the press, nothing is
 * frozen, and the page says the save failed with its reference.
 */
export const FreezeAfterFailedSave: Story = {
  beforeEach: freezeAfter(held(saveFailed)),
  play: async ({ canvas }) => {
    await typeAndFreeze(canvas);
    await expect(await canvas.findByRole("button", { name: "Sending" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    release();
    await expect(await canvas.findByText("The page could not be saved.")).toBeVisible();
    await expect(canvas.getByText("req-save")).toBeVisible();
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Freeze" })).toHaveAttribute(
        "aria-disabled",
        "false",
      ),
    );
    await expect(sentHere).not.toContain("freeze");
  },
};

/** Freeze pressed while someone else saved first: nothing is frozen, and the newer text shows. */
export const FreezeAfterConflict: Story = {
  beforeEach: freezeAfter(turnedBack, [
    /GET \/api\/v1\/.*\/pages\/[^/?]+$/,
    () => json(200, detail({ head_number: 3 })),
  ]),
  play: async ({ canvas }) => {
    await typeAndFreeze(canvas);
    await expect(await canvas.findByText(/Someone saved this page while you wrote/)).toBeVisible();
    await expect(sentHere).not.toContain("freeze");
  },
};

const NEWER = "0190a000-0000-7000-8000-00000000a007";
const MERGED = "0190a000-0000-7000-8000-00000000a008";
const LATEST = "0190a000-0000-7000-8000-00000000a009";

/** The page with `content` as its head, revision `number`. */
function headed(id: string, number: number, text: PageDoc): PageDetail {
  const page = detail();
  if (!page.head) throw new Error("The page has no head.");
  return {
    ...page,
    head_revision_id: id,
    head_number: number,
    head: { ...page.head, id, number, content: text },
  };
}

const [heading, paragraph] = content.content;
const theirHeading = {
  type: "heading",
  attrs: { id: "h1", level: 2 },
  content: [{ type: "text", text: "Budget for 2027" }],
} as const;
const theirParagraph = {
  type: "paragraph",
  attrs: { id: "p1" },
  content: [{ type: "text", text: "Sentinel the vendor gave two quotes." }],
} as const;
const docOf = (...blocks: unknown[]) => ({ type: "doc", content: blocks }) as PageDoc;

/** The saves a story's page sent, each its body. */
const saves: Record<string, unknown>[] = [];
const blocksOf = (body: Record<string, unknown> | undefined) =>
  (body?.content as PageDoc | undefined)?.content ?? [];
const textOf = (block: unknown) => JSON.stringify(block);

/**
 * Put my change back after someone saved first: it reads Sending and goes as a merge on the
 * revision the reader wrote on; the merged page shows, so the next keystroke keeps the other
 * writer's heading.
 */
export const PutBackMerges: Story = {
  beforeEach: () => {
    saves.length = 0;
    const merging = held((_, body) =>
      json(200, headed(MERGED, 4, docOf(theirHeading, blocksOf(body)[1]))),
    );
    mockApi([
      [
        SAVE,
        (request, body) => {
          saves.push(body);
          if (saves.length === 1) return turnedBack();
          if (body.merge === true) return merging(request, body);
          return json(200, headed(LATEST, 5, body.content as PageDoc));
        },
      ],
      [
        /GET \/api\/v1\/.*\/pages\/[^/?]+$/,
        () => json(200, headed(NEWER, 3, docOf(theirHeading, paragraph))),
      ],
    ]);
  },
  play: async ({ canvas }) => {
    await typeInto(canvas);
    await userEvent.tab();
    await userEvent.click(await canvas.findByRole("button", { name: "Put my change back" }));
    await expect(await canvas.findByRole("button", { name: "Sending" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    const putBack = saves.at(-1);
    await expect(putBack?.merge).toBe(true);
    await expect(putBack?.base_revision_id).toBe(HEAD);
    // The editor reads only while the put-back is out, so nothing typed meanwhile is lost under it.
    const editor = canvas.getByRole("textbox", { name: "Risk determination" });
    await expect(editor).toHaveAttribute("contenteditable", "false");
    release();
    await waitFor(() => expect(editor).toHaveTextContent("Budget for 2027"));
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await expect(editor).toHaveTextContent("More words");
    await userEvent.type(editor, "!");
    await userEvent.tab();
    await waitFor(() => expect(saves.at(-1)?.base_revision_id).toBe(MERGED));
    const next = saves.at(-1);
    await expect(next?.merge).toBeUndefined();
    await expect(textOf(blocksOf(next)[0])).toContain("Budget for 2027");
    await expect(textOf(blocksOf(next)[1])).toContain("More words");
    await expect(textOf(blocksOf(next))).toContain("!");
  },
};

/**
 * A put-back where both changed one paragraph is refused: the revision written on is read, the
 * paragraph shows as it is now and as the reader had it, Put back the rest sends the reader's new
 * paragraph as a merge with that one as the head has it, and Use mine then takes the reader's.
 */
export const PutBackConflict: Story = {
  beforeEach: () => {
    saves.length = 0;
    sentHere.length = 0;
    const resting = held((_, body) => json(200, headed(MERGED, 4, body.content as PageDoc)));
    mockApi([
      [
        SAVE,
        (request, body) => {
          saves.push(body);
          if (saves.length === 1) return turnedBack();
          if (saves.length === 2)
            return json(
              422,
              failure("refused", "Sentinel both changed a part.", {
                refusal: { code: "page-merge-conflict", message: "Sentinel both changed a part." },
              }),
            );
          return resting(request, body);
        },
      ],
      [
        /GET \/api\/v1\/.*\/pages\/[^/?]+$/,
        () => json(200, headed(NEWER, 3, docOf(heading, theirParagraph))),
      ],
      [/GET \/api\/v1\/.*\/revisions\/[^/?]+$/, recording("base", () => json(200, detail().head))],
    ]);
  },
  play: async ({ canvas }) => {
    const editor = await canvas.findByRole("textbox", { name: "Risk determination" });
    await userEvent.type(editor, " More words{Enter}A new line");
    await userEvent.tab();
    await userEvent.click(await canvas.findByRole("button", { name: "Put my change back" }));
    await expect(await canvas.findByText("Sentinel both changed a part.")).toBeVisible();
    await waitFor(() => expect(sentHere).toContain("base"));
    const mine = await canvas.findByRole("button", { name: "Use mine" });
    const row = mine.closest("li");
    await expect(row).toHaveTextContent("Sentinel the vendor gave two quotes.");
    await expect(row).toHaveTextContent("More words");

    await userEvent.click(canvas.getByRole("button", { name: "Put back the rest" }));
    await waitFor(() => expect(saves).toHaveLength(3));
    // While the rest is out, Use mine waits: taken now, it would queue the page as it was before
    // the merge, and that would be saved over the merge once it lands.
    await expect(canvas.getByRole("button", { name: "Sending" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Use mine" })).toBeDisabled();
    release();
    const rest = saves[2];
    await expect(rest?.merge).toBe(true);
    await expect(rest?.base_revision_id).toBe(HEAD);
    await expect(textOf(blocksOf(rest)[1])).toBe(textOf(theirParagraph));
    await expect(textOf(blocksOf(rest)[2])).toContain("A new line");
    await waitFor(() => expect(editor).toHaveTextContent("A new line"));

    await userEvent.click(await canvas.findByRole("button", { name: "Use mine" }));
    await waitFor(() => expect(editor).toHaveTextContent("More words"));
    await expect(editor).not.toHaveTextContent("two quotes");
  },
};

/** Suggest chosen after a save failed: nothing is asked of the assistant about text not saved. */
export const SuggestAfterFailedSave: Story = {
  parameters: { queries: [...queriesFor(detail()), assistantMeta(true)] },
  beforeEach: () => {
    sentHere.length = 0;
    mockApi([
      [SAVE, recording("save", saveFailed)],
      [/POST \/api\/v1\/conversations\/ask/, recording("ask", never)],
    ]);
  },
  play: async ({ canvas }) => {
    await typeInto(canvas);
    await userEvent.click(canvas.getByRole("button", { name: "Suggest" }));
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Shorten this" }));
    await expect(await canvas.findByText("The page could not be saved.")).toBeVisible();
    await expect(sentHere).toContain("save");
    await expect(sentHere).not.toContain("ask");
  },
};

const frozen = () =>
  detail({
    document_id: "0190a000-0000-7000-8000-00000000a0c1",
    frozen_version_id: VERSION,
    frozen_version_number: 1,
    frozen_revision_id: HEAD,
  });
const REFUSED = "Sentinel this step takes no more evidence.";
const refusal = () =>
  json(422, failure("refused", REFUSED, { refusal: { code: "evidence-full", message: REFUSED } }));

/** Add to, refused: the server's sentence under the header's row, where the reader chose. */
export const AddToRefused: Story = {
  parameters: { queries: queriesFor(frozen()) },
  beforeEach: () => mockApi([[/POST .*\/add-evidence$/, refusal]]),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Add to" }));
    await userEvent.click(
      within(await openMenu()).getByRole("menuitem", { name: "The case, toward no step" }),
    );
    const alert = await canvas.findByRole("alert");
    await expect(within(alert).getByText(REFUSED)).toBeVisible();
  },
};

const suggestion = (n: number) => ({
  draft_id: `0190a000-0000-7000-8000-00000000a0d${n}`,
  suggested_by_actor_id: people.rowan.id,
  base_revision_id: HEAD,
  created_at: "2026-10-15T10:05:00.000Z",
  content,
  changes: [
    {
      block_id: "h1",
      change: "changed" as const,
      segments: [
        { op: "equal" as const, text: "Budget" },
        { op: "insert" as const, text: ` and risk ${n}` },
      ],
    },
  ],
});
const twoSuggestions = queriesFor(detail({ suggestions: [suggestion(1), suggestion(2)] }));
const rowOf = async (canvas: Parameters<NonNullable<Story["play"]>>[0]["canvas"], n: number) =>
  (await canvas.findByText(`and risk ${n}`)).closest("ol")?.closest("li") as HTMLElement;

/** Accept pressed twice sends once; that row waits, the other does not. */
export const AcceptTwice: Story = {
  parameters: { queries: twoSuggestions },
  beforeEach: () => {
    sentHere.length = 0;
    mockApi([[/POST .*\/drafts\/[^/]+\/send$/, recording("accept", never)]]);
  },
  play: async ({ canvas }) => {
    const first = within(await rowOf(canvas, 1));
    const second = within(await rowOf(canvas, 2));
    await userEvent.click(first.getByRole("button", { name: "Accept" }));
    await userEvent.click(first.getByRole("button", { name: "Sending" }));
    await expect(sentHere).toEqual(["accept"]);
    await expect(first.getByRole("button", { name: "Discard" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(second.getByRole("button", { name: "Accept" })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
  },
};

/** Accept refused: the server's sentence under that suggestion. */
export const AcceptRefused: Story = {
  parameters: { queries: twoSuggestions },
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/drafts\/[^/]+\/send$/,
        () => json(422, failure("refused", "Sentinel the page moved on since.")),
      ],
    ]),
  play: async ({ canvas }) => {
    const first = within(await rowOf(canvas, 1));
    await userEvent.click(first.getByRole("button", { name: "Accept" }));
    await expect(await first.findByText("Sentinel the page moved on since.")).toBeVisible();
    await expect(canvas.queryByText("That did not work.")).toBeNull();
  },
};

/** Discard on a suggestion is done at once with Undo in a toast, which restores it. */
export const DiscardSuggestionWithUndo: Story = {
  decorators: [withToaster],
  parameters: { queries: twoSuggestions },
  beforeEach: () => {
    sentHere.length = 0;
    mockApi([
      [
        /POST .*\/drafts\/[^/]+\/discard$/,
        recording("discard", () =>
          json(200, decideDraft(suggestion(1).draft_id, { status: "discarded" })),
        ),
      ],
      [
        /POST .*\/drafts\/[^/]+\/restore$/,
        recording("restore", () => json(200, decideDraft(suggestion(1).draft_id))),
      ],
    ]);
  },
  play: async ({ canvas, canvasElement }) => {
    const first = within(await rowOf(canvas, 1));
    await userEvent.click(first.getByRole("button", { name: "Discard" }));
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sentHere).toEqual(["discard", "restore"]));
  },
};

const revision = (n: number) => ({
  ...(detail().head as NonNullable<PageDetail["head"]>),
  id: n === 2 ? HEAD : `0190a000-0000-7000-8000-00000000a01${n}`,
  number: n,
});

/** Restore refused: the server's sentence under Restore revision N. */
export const RestoreRefused: Story = {
  parameters: {
    queries: [
      ...queriesFor(detail()),
      [
        revisionList(at, PAGE_ID).queryKey,
        { pages: [page([revision(2), revision(1)])], pageParams: [undefined] },
      ],
      [keys.pageRevision(CASE_ID, PAGE_ID, revision(1).id), revision(1)],
      [keys.pageRevision(CASE_ID, PAGE_ID, revision(2).id), revision(2)],
    ],
  },
  beforeEach: () =>
    mockApi([[/POST .*\/restore$/, () => json(422, failure("refused", "Sentinel not restored."))]]),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "History" }));
    await userEvent.click(await canvas.findByRole("button", { name: /^Revision 1/ }));
    const restore = await canvas.findByRole("button", { name: "Restore revision 1" });
    await userEvent.click(restore);
    await expect(await canvas.findByText("Sentinel not restored.")).toBeVisible();
    await expect(restore.closest("div")).toHaveTextContent("Sentinel not restored.");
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
