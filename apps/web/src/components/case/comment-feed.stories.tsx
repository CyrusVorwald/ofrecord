import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { expect, waitFor, within } from "storybook/test";
import { AppToaster } from "@/components/toaster";
import { keys } from "@/lib/keys";
import { commentList, commentVersions } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  comment,
  commenter,
  evidence,
  historyEntry,
  mockApi,
  offline,
  PROJECT_ID,
  people,
  projectAdministrator,
  sent,
  session,
  storyCase,
} from "@/testing/stories";
import { CommentFeed } from "./comment-feed";

const DOC = "0190a000-0000-7000-8000-0000000d0c01";

const started = historyEntry({
  id: "0190a000-0000-7000-8000-000000000f01",
  sequence: 1,
  command: "start_case",
  sentence: "Sentinel Riley Requester started this case.",
  occurred_at: "2026-09-26T09:00:00.000Z",
});
const mine = comment(1, { author_actor_id: people.ada.id, body: "Sentinel my own comment." });
const history = (hasNextPage = false) => ({
  entries: [started],
  hasNextPage,
  isFetchingNextPage: false,
  fetchNextPage: () => undefined,
});
const listKey = commentList({ case_id: CASE_ID }).queryKey;
const gone = { ...mine, body: null, deleted_at: "2026-09-26T16:00:00.000Z" };

const meta = {
  title: "Case/Comments",
  component: CommentFeed,
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), commenter()],
      [listKey, { items: [], next_cursor: null }],
    ],
  },
  args: {
    place: { subject: { case_id: CASE_ID }, projectId: PROJECT_ID },
    history: history(),
    comments: [comment(2)],
    commentsError: null,
    more: null,
  },
  decorators: [
    (Story) => (
      <div className="max-w-3xl p-4">
        <Story />
        <AppToaster />
      </div>
    ),
  ],
} satisfies Meta<typeof CommentFeed>;
export default meta;
type Story = StoryObj<typeof meta>;

const row = (canvas: HTMLElement, author: string) =>
  within(canvas).getByRole("article", { name: `Comment by ${author}` });

/**
 * A reader in New York hears each comment's exact time in New York's zone, named, and reads it in
 * the permalink's tooltip (CMP-3, review S5).
 */
export const InTheReadersZone: Story = {
  parameters: { timeZone: "America/New_York" },
  play: async ({ canvasElement }) => {
    const article = row(canvasElement, "Rowan Reviewer");
    await expect(
      within(article).getByRole("link", { name: /^26 September 2026 ?, 11:02 EDT$/ }),
    ).toBeVisible();
  },
};

/** A plain comment after the entry it follows: its author, its time as a link to it, its words. */
export const Plain: Story = {
  play: async ({ canvas, canvasElement }) => {
    const article = row(canvasElement, "Rowan Reviewer");
    await expect(within(article).getByText("Sentinel comment 2.")).toBeVisible();
    // When, as an activity row says it, from a week back its date, the exact time on hover.
    const when = within(article).getByRole("link", { name: /^26 September 2026 ?, 15:02 UTC$/ });
    await expect(when).toHaveAttribute(
      "href",
      expect.stringContaining("#comment-0190a000-0000-7000-8000-0000000c0002"),
    );
    await expect(when.querySelector("time")).toHaveAttribute(
      "datetime",
      expect.stringContaining("2026-09-26T15:02"),
    );
    const items = canvasElement.querySelectorAll("ol > li");
    await expect(items[0]).toHaveTextContent("Sentinel Riley Requester started this case.");
    await expect(await canvas.findByRole("textbox", { name: "Comment" })).toBeVisible();
  },
};

/** Markdown drawn as the editor draws it, a long address broken to fit, and no raw HTML. */
export const Formatted: Story = {
  args: {
    comments: [
      comment(2, {
        body: "**Bold**, *italic*, ~~struck~~, `code` and <b>raw</b> <img src=x onerror=alert(1)>.\n\n- one\n- two\n\n> quoted\n\n```\nPO-1234\n```\n\nhttps://example.com/a/very/long/address/that/goes/on/and/on/without/a/single/space/to/break/it/anywhere/at/all",
      }),
    ],
  },
  play: async ({ canvasElement }) => {
    const article = row(canvasElement, "Rowan Reviewer");
    await expect(article.querySelector("strong")).toHaveTextContent("Bold");
    await expect(article.querySelector("em")).toHaveTextContent("italic");
    await expect(article.querySelector("s")).toHaveTextContent("struck");
    await expect(article.querySelectorAll("li")).toHaveLength(2);
    await expect(article.querySelector("blockquote")).toHaveTextContent("quoted");
    await expect(article.querySelector("pre")).toHaveTextContent("PO-1234");
    await expect(article.querySelector("b, img")).toBeNull();
    await expect(article).toHaveTextContent("<b>raw</b> <img src=x onerror=alert(1)>");
    const link = within(article).getByRole("link", { name: /^https:\/\/example\.com\/a\/very/ });
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(article.scrollWidth).toBeLessThanOrEqual(article.clientWidth);
  },
};

/** A mention names the person as they are named now, and one of the reader is marked. */
export const Mentions: Story = {
  args: {
    comments: [
      comment(2, {
        body: `Over to ${mentionMarkdown("Sam", people.sam.id)} and ${mentionMarkdown("Ada", people.ada.id)}.`,
      }),
    ],
  },
  play: async ({ canvasElement }) => {
    const article = row(canvasElement, "Rowan Reviewer");
    await expect(article).toHaveTextContent("Over to @Sam Lee and @Ada Approver.");
  },
};

/** Deleted: its place kept, "Deleted", or who deleted it when that was not its author. */
export const Deleted: Story = {
  args: {
    comments: [
      comment(2, {
        body: null,
        deleted_at: "2026-09-26T16:00:00.000Z",
        deleted_by_actor_id: people.rowan.id,
      }),
      comment(3, {
        author_actor_id: people.riley.id,
        body: null,
        deleted_at: "2026-09-26T16:00:00.000Z",
        deleted_by_actor_id: people.sam.id,
      }),
    ],
  },
  play: async ({ canvasElement }) => {
    await expect(row(canvasElement, "Rowan Reviewer")).toHaveTextContent(/Deleted$/);
    await expect(row(canvasElement, "Riley Requester")).toHaveTextContent("Deleted by Sam Lee");
    await expect(
      within(canvasElement).queryByRole("button", { name: /^Actions for the comment/ }),
    ).toBeNull();
  },
};

/** A thread: replies under the first comment, then a one-line field to reply. */
export const Thread: Story = {
  args: {
    comments: [
      comment(2),
      comment(3, { parent_comment_id: comment(2).id, author_actor_id: people.riley.id }),
      comment(4, { parent_comment_id: comment(2).id, author_actor_id: people.sam.id }),
    ],
  },
  play: async ({ canvas, canvasElement }) => {
    const reply = row(canvasElement, "Riley Requester");
    await expect(row(canvasElement, "Rowan Reviewer").parentElement).toContainElement(reply);
    await expect(row(canvasElement, "Sam Lee").parentElement).toBe(reply.parentElement);
    await expect(await canvas.findByRole("textbox", { name: "Reply" })).toBeVisible();
  },
};

/** What the feed marked read, newest shown first. */
const marked: unknown[] = [];

/**
 * Read up to Rowan's comment: "New" stands above the first comment by someone else after it, a
 * reply here, and stays there while the newest shown is marked read a second later.
 */
export const NewSinceRead: Story = {
  name: "New since read",
  args: {
    comments: [
      comment(2),
      comment(3, { parent_comment_id: comment(2).id, author_actor_id: people.ada.id }),
      comment(4, { parent_comment_id: comment(2).id, author_actor_id: people.riley.id }),
      comment(5, { author_actor_id: people.sam.id }),
    ],
    readThrough: comment(2).created_at,
  },
  beforeEach: () => {
    marked.length = 0;
    return mockApi([
      [
        /POST .*\/cases\/.*\/read$/,
        (_, body) => {
          marked.push(body.read_through);
          return json(200, { read_through: body.read_through, was_read_through: null });
        },
      ],
    ]);
  },
  play: async ({ canvas, canvasElement }) => {
    const rule = canvas.getByText("New");
    await expect(rule.nextElementSibling).toBe(row(canvasElement, "Riley Requester"));
    await expect(canvas.getAllByText("New")).toHaveLength(1);
    await waitFor(() => expect(marked).toEqual([comment(5).created_at]));
    await expect(canvas.getByText("New")).toBe(rule);
  },
};

/**
 * The actions: Reply and Resolve thread on the first comment of a thread, Copy link, and Delete for
 * its author.
 */
export const ActionsOpen: Story = {
  name: "Actions open",
  args: { comments: [mine] },
  play: async ({ canvasElement, userEvent }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", {
        name: "Actions for the comment by Ada Approver",
      }),
    );
    const menu = await within(document.body).findByRole("menu");
    await expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Reply", "Edit", "Resolve thread", "Copy link", "Delete"]);
  },
};

/** A browser that refuses the clipboard: the row says the link was not copied. */
export const CopyRefused: Story = {
  name: "Copy link refused",
  args: { comments: [mine] },
  beforeEach: () => {
    const writeText = navigator.clipboard.writeText;
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("Denied"));
    return () => {
      navigator.clipboard.writeText = writeText;
    };
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", {
        name: "Actions for the comment by Ada Approver",
      }),
    );
    const menu = await within(document.body).findByRole("menu");
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Copy link" }));
    await waitFor(() => expect(within(document.body).queryByRole("menu")).toBeNull());
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "The link could not be copied.",
    );
  },
};

/** Someone else's comment: no Delete, but for whoever manages the project. */
export const OthersComment: Story = {
  name: "Another's comment",
  parameters: {
    queries: [...caseQueries(), [keys.session(), projectAdministrator()]],
  },
  play: async ({ canvasElement, userEvent }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", {
        name: "Actions for the comment by Rowan Reviewer",
      }),
    );
    const menu = await within(document.body).findByRole("menu");
    await waitFor(() =>
      expect(within(menu).getByRole("menuitem", { name: "Delete" })).toBeVisible(),
    );
  },
};

/** A reader who may only read: no field, and Copy link alone. */
export const Reader: Story = {
  parameters: { queries: [...caseQueries(), [keys.session(), session()]] },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvas.queryByRole("textbox")).toBeNull();
    await userEvent.click(
      within(canvasElement).getByRole("button", {
        name: "Actions for the comment by Rowan Reviewer",
      }),
    );
    const menu = await within(document.body).findByRole("menu");
    await expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Copy link"]);
  },
};

/** The toast's region, where a delete says it is held. */
const toasts = () => within(document.body).getByRole("region", { name: "Notifications" });

const deleteMine = async (
  canvasElement: HTMLElement,
  userEvent: { click: (e: Element) => Promise<void> },
) => {
  await userEvent.click(
    within(canvasElement).getByRole("button", { name: "Actions for the comment by Ada Approver" }),
  );
  await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Delete" }));
};

/**
 * Delete at once, Gmail's Undo send: the comment shows as deleted, the toast says "Deleted your comment"
 * with Undo, and nothing is sent; Undo puts it back, still unsent.
 */
export const UndoAComment: Story = {
  name: "Undo a comment's delete",
  args: { comments: [mine] },
  beforeEach: () => {
    sent.length = 0;
    mockApi([
      [
        /POST .*\/comments\/.*\/delete$/,
        (_request, body) => {
          sent.push(body);
          return json(200, gone);
        },
      ],
    ]);
  },
  play: async ({ canvasElement, userEvent }) => {
    await deleteMine(canvasElement, userEvent);
    await waitFor(() => expect(row(canvasElement, "Ada Approver")).toHaveTextContent(/Deleted$/));
    await waitFor(() => expect(row(canvasElement, "Ada Approver")).toHaveFocus());
    const toast = await within(toasts()).findByRole("dialog", { name: "Deleted your comment" });
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await expect(await within(canvasElement).findByText("Sentinel my own comment.")).toBeVisible();
    await expect(sent).toEqual([]);
  },
};

/** The toast dismissed sends the delete; a refusal shows at the row, and the comment comes back. */
export const DeleteRefused: Story = {
  name: "Delete refused",
  args: { comments: [mine] },
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/comments\/.*\/delete$/,
        () => json(404, failure("not_found", "That comment was not found.")),
      ],
    ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await deleteMine(canvasElement, userEvent);
    const toast = await within(toasts()).findByRole("dialog", { name: "Deleted your comment" });
    await userEvent.click(toast.querySelector("[data-slot=toast-close]") as HTMLElement);
    await expect(await canvas.findByText("That comment was not found.")).toBeVisible();
    await expect(canvas.getByText("Sentinel my own comment.")).toBeVisible();
  },
};

/** A refused comment leaves the feed when the comments are read again, its text back in the field. */
export const Failed: Story = {
  render: function Render(args) {
    const comments = useQuery(commentList({ case_id: CASE_ID })).data?.items ?? [];
    return <CommentFeed {...args} comments={comments} />;
  },
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/comments$/,
        () => json(404, failure("not_found", "Sentinel the comment was not posted.")),
      ],
      [/GET .*\/comments\?/, () => json(200, { items: [], next_cursor: null, read_through: null })],
    ]),
  play: async ({ canvas, userEvent }) => {
    const textbox = await canvas.findByRole("textbox", { name: "Comment" });
    await userEvent.type(textbox, "Kept when refused");
    await userEvent.click(canvas.getByRole("button", { name: "Comment" }));
    // The failure itself is waited for, as long as a loaded machine takes to show it.
    const alert = await canvas.findByRole("alert", {}, { timeout: 30_000 });
    await expect(alert).toHaveTextContent("Sentinel the comment was not posted.");
    await expect(alert).toHaveTextContent("req-1");
    await waitFor(() => expect(textbox).toHaveTextContent("Kept when refused"));
    await expect(canvas.queryByRole("article", { name: "Comment by Ada Approver" })).toBeNull();
  },
};

/** Posted and not yet confirmed: muted, and saying it is sending. */
export const Sending: Story = {
  args: { comments: [{ ...mine, pending: true }] },
  play: async ({ canvasElement }) => {
    const article = row(canvasElement, "Ada Approver");
    await expect(within(article).getByText("Sending")).toBeVisible();
    await expect(within(article).queryByRole("button", { name: /^Actions for/ })).toBeNull();
  },
};

/** Offline, the field refuses a comment, says why, and keeps the text, as Slack does. */
export const Offline: Story = {
  beforeEach: () => offline(),
  play: async ({ canvas, userEvent }) => {
    const textbox = await canvas.findByRole("textbox", { name: "Comment" });
    await userEvent.type(textbox, "Kept while offline");
    const send = canvas.getByRole("button", { name: "Comment" });
    await expect(send).toHaveAttribute("aria-disabled", "true");
    await expect(canvas.getByText("You are offline. Comments need a connection.")).toBeVisible();
    await userEvent.click(send);
    await expect(textbox).toHaveTextContent("Kept while offline");
    await expect(canvas.queryByRole("article", { name: "Comment by Ada Approver" })).toBeNull();
  },
};

/** A link to a comment: it is scrolled to, takes focus, and is marked for a moment. */
export const Linked: Story = {
  parameters: { url: `/?tab=history#comment-${comment(2).id}` },
  play: async ({ canvasElement }) => {
    const article = row(canvasElement, "Rowan Reviewer");
    await waitFor(() => expect(article).toHaveFocus());
  },
};

/** A comment later than the history read so far waits until the history is read to its end. */
export const HeldBack: Story = {
  name: "Held back",
  args: { history: history(true), comments: [comment(2)] },
  play: async ({ canvas }) => {
    await expect(canvas.queryByText("Sentinel comment 2.")).toBeNull();
  },
};

const edited = comment(2, {
  body: "Sentinel the body as changed.",
  edited_at: "2026-09-26T16:30:00.000Z",
});
const versions = {
  items: [
    {
      id: "0190a000-0000-7000-8000-0000000cv002",
      comment_id: edited.id,
      body: "Sentinel the body as changed.",
      created_at: "2026-09-26T16:30:00.000Z",
    },
    {
      id: edited.id,
      comment_id: edited.id,
      body: "Sentinel the body **as first written**.",
      created_at: edited.created_at,
    },
  ],
  next_cursor: null,
};
const withVersions = {
  queries: [
    ...caseQueries(),
    [keys.session(), commenter()],
    [commentVersions({ case_id: CASE_ID }, edited.id).queryKey, versions],
  ],
};

/** Edited: a quiet "Edited" beside the time, titled when, its earlier bodies folded. */
export const EditedClosed: Story = {
  name: "Edited, history closed",
  args: { comments: [edited] },
  parameters: withVersions,
  play: async ({ canvasElement }) => {
    const article = row(canvasElement, "Rowan Reviewer");
    const trigger = within(article).getByRole("button", { name: "Edited" });
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).toHaveAttribute("title", "26 September 2026, 16:30 UTC");
    await expect(within(article).queryByText(/as first written/)).toBeNull();
  },
};

/** Opened, the earlier bodies show, rendered, each with its time; the current one is not repeated. */
export const EditedOpen: Story = {
  name: "Edited, history open",
  args: { comments: [edited] },
  parameters: withVersions,
  play: async ({ canvasElement, userEvent }) => {
    const article = row(canvasElement, "Rowan Reviewer");
    await userEvent.click(within(article).getByRole("button", { name: "Edited" }));
    const earlier = await within(article).findByRole("list", { name: "Earlier versions" });
    await expect(within(earlier).getAllByRole("listitem")).toHaveLength(1);
    await expect(earlier.querySelector("strong")).toHaveTextContent("as first written");
    await expect(earlier).toHaveTextContent("26 September 2026, 15:02 UTC");
  },
};

/** Edit opens the body as a field with Save, which waits for a change, and Cancel. */
export const Editing: Story = {
  args: { comments: [mine] },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", {
        name: "Actions for the comment by Ada Approver",
      }),
    );
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Edit" }));
    const textbox = await canvas.findByRole("textbox", { name: "Edit comment" });
    await waitFor(() => expect(textbox).toHaveFocus());
    await expect(textbox).toHaveTextContent("Sentinel my own comment.");
    await expect(canvas.getByRole("button", { name: "Save" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(row(canvasElement, "Ada Approver")).toHaveFocus());
    await expect(canvas.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
  },
};

/**
 * A refused save opens the field again with what was sent and the server's reason; deleted
 * meanwhile, the comment keeps them above its note.
 */
export const EditFailed: Story = {
  name: "Edit failed",
  args: { comments: [mine] },
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), commenter()],
      [listKey, { items: [mine], next_cursor: null }],
    ],
  },
  render: function Render(args) {
    const comments = useQuery(commentList({ case_id: CASE_ID })).data?.items ?? [];
    return <CommentFeed {...args} comments={comments} />;
  },
  beforeEach: () =>
    mockApi([
      [
        /PATCH .*\/comments\/[^/]+$/,
        () => json(404, failure("not_found", "Sentinel the comment was not saved.")),
      ],
      [
        /GET .*\/comments\?/,
        () => json(200, { items: [gone], next_cursor: null, read_through: null }),
      ],
    ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", {
        name: "Actions for the comment by Ada Approver",
      }),
    );
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Edit" }));
    const textbox = await canvas.findByRole("textbox", { name: "Edit comment" });
    await userEvent.type(textbox, " Changed");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(await canvas.findByText("Sentinel the comment was not saved.")).toBeVisible();
    await waitFor(async () =>
      expect(await canvas.findByRole("textbox", { name: "Edit comment" })).toHaveTextContent(
        "Sentinel my own comment. Changed",
      ),
    );
    await expect(await canvas.findByText("Deleted")).toBeVisible();
  },
};

/** The story's query client, so its play can stand in for a refetch. */
let client: QueryClient | undefined;

/** Deleted elsewhere while its author edits it: the field stays, with what was typed and focus, above the note. */
export const DeletedWhileEditing: Story = {
  name: "Deleted while editing",
  args: { comments: [mine] },
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), commenter()],
      [listKey, { items: [mine], next_cursor: null }],
    ],
  },
  render: function Render(args) {
    client = useQueryClient();
    const comments = useQuery(commentList({ case_id: CASE_ID })).data?.items ?? [];
    return <CommentFeed {...args} comments={comments} />;
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", {
        name: "Actions for the comment by Ada Approver",
      }),
    );
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Edit" }));
    const textbox = await canvas.findByRole("textbox", { name: "Edit comment" });
    await userEvent.type(textbox, " Unsaved");
    client?.setQueryData(listKey, { items: [gone], next_cursor: null, read_through: null });
    await expect(await canvas.findByText("Deleted")).toBeVisible();
    const field = canvas.getByRole("textbox", { name: "Edit comment" });
    await expect(field).toHaveTextContent("Sentinel my own comment. Unsaved");
    await expect(field.contains(document.activeElement)).toBe(true);
  },
};

/** Saved and not yet read again: the new body, muted, and saying it is saving. */
export const Saving: Story = {
  args: { comments: [{ ...mine, body: "Sentinel the new body.", saving: true }] },
  play: async ({ canvasElement }) => {
    const article = row(canvasElement, "Ada Approver");
    await expect(within(article).getByText("Saving")).toBeVisible();
    // The feed's status says it too.
    await expect(
      within(canvasElement)
        .getAllByRole("status")
        .map((s) => s.textContent),
    ).toContain("Saving");
    await expect(article).toHaveTextContent("Sentinel the new body.");
    await expect(within(article).queryByRole("button", { name: /^Actions for/ })).toBeNull();
  },
};

/** The menu of Rowan Reviewer's comment, by its name. */
const rowansActions = "Actions for the comment by Rowan Reviewer";

const resolvedRoot = comment(3, {
  body: "Sentinel is this the only quote?",
  resolved_at: "2026-09-27T09:00:00.000Z",
  resolved_by_actor_id: people.ada.id,
});
const resolvedReply = comment(4, {
  author_actor_id: people.ada.id,
  parent_comment_id: resolvedRoot.id,
  body: "Sentinel yes, the lowest of three.",
});

/**
 * A resolved thread folds to one line, who resolved it and how many comments it holds, as Linear's
 * does; it opens in place and folds again with Collapse, and its menu offers Reopen thread (CMP-6).
 */
export const ResolvedThread: Story = {
  name: "Resolved thread",
  args: { comments: [resolvedRoot, resolvedReply] },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvas.queryByText("Sentinel is this the only quote?")).toBeNull();
    const line = canvas.getByRole("button", { name: /^Resolved by Ada Approver · 2 comments$/ });
    await expect(line).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(line);
    await expect(canvas.getByText("Sentinel is this the only quote?")).toBeVisible();
    await expect(canvas.getByText("Sentinel yes, the lowest of three.")).toBeVisible();
    await userEvent.click(within(canvasElement).getByRole("button", { name: rowansActions }));
    const menu = await within(document.body).findByRole("menu");
    await expect(
      await within(menu).findByRole("menuitem", { name: "Reopen thread" }),
    ).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(canvas.getByRole("button", { name: "Resolved · Collapse" }));
    await expect(canvas.queryByText("Sentinel is this the only quote?")).toBeNull();
  },
};

const resolves: unknown[] = [];

/** The resolve route, answering the comment as resolved or open, each request kept in `resolves`. */
const resolveRoute = (status = 200) =>
  mockApi([
    [
      /POST \/api\/v1\/comments\/.*\/resolve$/,
      (request, body) => {
        resolves.push({ path: new URL(request.url).pathname, body });
        return status === 200
          ? json(200, {
              ...comment(5),
              resolved_at: body.resolved ? "2026-09-27T09:00:00.000Z" : null,
              resolved_by_actor_id: people.ada.id,
            })
          : json(status, failure("refused", "Sentinel this project is archived."));
      },
    ],
  ]);

/** Resolve the thread of Rowan's comment from its menu. */
async function resolveRowans(
  canvasElement: HTMLElement,
  userEvent: { click: (element: Element) => Promise<void> },
) {
  await userEvent.click(within(canvasElement).getByRole("button", { name: rowansActions }));
  const menu = await within(document.body).findByRole("menu");
  await userEvent.click(within(menu).getByRole("menuitem", { name: "Resolve thread" }));
}

/**
 * Resolve thread folds the thread at once and holds the write under its toast, as a delete is held:
 * Undo opens it again and nothing was sent, so no webhook hears of it (review S2).
 */
export const ResolveAThread: Story = {
  name: "Resolve a thread",
  args: { comments: [comment(5)] },
  beforeEach: () => {
    resolves.length = 0;
    resolveRoute();
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await resolveRowans(canvasElement, userEvent);
    await expect(
      await canvas.findByRole("button", { name: /^Resolved by Ada Approver · 1 comment$/ }),
    ).toBeVisible();
    const toast = await within(toasts()).findByRole("dialog", { name: "Resolved the thread" });
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await expect(await canvas.findByText("Sentinel comment 5.")).toBeVisible();
    await expect(resolves).toEqual([]);
  },
};

/**
 * The toast closed sends the resolve; refused, the server's sentence shows by the comment and the
 * thread stands open as the server keeps it, never painted resolved over it (review B3).
 */
export const ResolveRefused: Story = {
  name: "Resolve refused",
  args: { comments: [comment(5)] },
  beforeEach: () => {
    resolves.length = 0;
    resolveRoute(422);
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await resolveRowans(canvasElement, userEvent);
    const toast = await within(toasts()).findByRole("dialog", { name: "Resolved the thread" });
    await userEvent.click(toast.querySelector("[data-slot=toast-close]") as HTMLElement);
    await expect(await canvas.findByText("Sentinel this project is archived.")).toBeVisible();
    await expect(canvas.getByText("Sentinel comment 5.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /^Resolved by/ })).toBeNull();
    await expect(resolves).toHaveLength(1);
  },
};

/**
 * A reply inside a folded thread is not drawn, so the "New" rule never lands on it and it is not
 * counted as read (review B1); the server reopens a thread on a reply, so this holds only until then.
 */
export const UnreadInAFoldedThread: Story = {
  name: "Unread in a folded thread",
  args: {
    comments: [resolvedRoot, { ...resolvedReply, created_at: "2026-09-28T09:00:00.000Z" }],
    readThrough: "2026-09-27T00:00:00.000Z",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /^Resolved by Ada Approver/ })).toBeVisible();
    await expect(canvas.queryByText("New")).toBeNull();
  },
};

/** A link to a reply in a resolved thread opens the thread, the reply in view (review S5). */
export const LinkIntoAResolvedThread: Story = {
  name: "Link into a resolved thread",
  parameters: { url: `/#comment-${resolvedReply.id}` },
  args: { comments: [resolvedRoot, resolvedReply] },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel yes, the lowest of three.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Resolved · Collapse" })).toBeVisible();
  },
};

/**
 * A comment citing a version the case has moved past says "On an earlier version", as GitHub's
 * "Outdated", why in its tooltip (CMP-6).
 */
export const OnAnEarlierVersion: Story = {
  name: "On an earlier version",
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), commenter()],
      [listKey, { items: [], next_cursor: null }],
      [
        keys.caseDetail(CASE_ID),
        storyCase({
          evidence: [
            evidence(7, {
              document_version_id: DOC,
              document_name: "Quote",
              superseded_by_evidence_id: "0190a000-0000-7000-8000-0000000e0008",
              superseded_sentence: "Sentinel the quote was replaced by a newer version.",
            }),
          ],
        }),
      ],
    ],
  },
  args: {
    comments: [
      comment(6, { body: `See [the quote, version 1](cite:document_version/${DOC}).` }),
      comment(7, { author_actor_id: people.ada.id }),
    ],
  },
  play: async ({ canvasElement }) => {
    const cited = row(canvasElement, "Rowan Reviewer");
    await expect(await within(cited).findByText("On an earlier version")).toBeVisible();
    await expect(
      within(cited).getByText(/Sentinel the quote was replaced by a newer version\./),
    ).toBeInTheDocument();
    await expect(within(canvasElement).getAllByText("On an earlier version")).toHaveLength(1);
  },
};
