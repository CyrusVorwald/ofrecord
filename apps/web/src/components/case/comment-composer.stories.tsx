import type { Meta, StoryObj } from "@storybook/react-vite";
import { useQuery } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { apple } from "@/lib/platform";
import { useStoredRows } from "@/lib/replica";
import { scopeOf } from "@/lib/store";
import { type Comment, type CommentSubject, commentList, readerList } from "@/lib/tables";
import { unsentList } from "@/lib/unsent";
import { failure, json } from "@/testing/fixtures";
import { expectCoarse } from "@/testing/stability";
import {
  CASE_ID,
  caseQueries,
  comment,
  commenter,
  listboxClosed,
  mockApi,
  never,
  PROJECT_ID,
  people,
  settled,
  unsentSaved,
} from "@/testing/stories";
import { CommentComposer } from "./comment-composer";

const listKey = commentList({ case_id: CASE_ID }).queryKey;
/** The story case's place, or a case of the story's own by its id. */
const place = (id = CASE_ID) => ({ subject: { case_id: id }, projectId: PROJECT_ID });
const noComments: Comment[] = [];
/** A subject's comments as the store holds them, as the feed reads them, each marked when pending. */
function Stored({ subject }: { subject: CommentSubject }) {
  const listed = useQuery(commentList(subject));
  const { rows } = useStoredRows<Comment>("comment", listed.data?.items ?? noComments, {
    scope: scopeOf("comment", subject),
  });
  return (
    <ul aria-label="Stored comments">
      {rows.map((c) => (
        <li key={c.id}>{`${c.body}${c.pending ? " (pending)" : ""}`}</li>
      ))}
    </ul>
  );
}
/** What a story posted, read by its play. */
const posted: Record<string, unknown>[] = [];
/** Who can read the case: everyone in the story's directory, the reader, Ada, included. */
const readers = {
  items: Object.values(people).map((p) => ({ actor_id: p.id, display_name: p.name })),
  next_cursor: null,
};
/** A case of the story's own, since a field keeps its draft per case. */
const ownCase = (n: number) => {
  const id = `0190a000-0000-7000-8000-0000000000e${n}`;
  return {
    args: { place: place(id) },
    parameters: {
      queries: [
        ...caseQueries(),
        [keys.session(), commenter()],
        [commentList({ case_id: id }).queryKey, { items: [], next_cursor: null }],
        [readerList(PROJECT_ID, id).queryKey, readers],
      ],
    },
  };
};
/** The mention menu, which sits outside the story in a popover. */
const menu = () =>
  within(document.body).findByRole("listbox", { name: "People who can see this case" });
const names = (listbox: HTMLElement) =>
  within(listbox)
    .getAllByRole("option")
    .map((o) => o.textContent);

/** Pastes plain text into the field, as a person pastes markdown copied from elsewhere. */
async function paste(field: HTMLElement, text: string) {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  field.focus();
  field.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
  );
}

const field = async (canvasElement: HTMLElement, name = "Comment") =>
  within(canvasElement).findByRole("textbox", { name });

/** Asserts the send sits inside its field's foot, 12 px in from the field's bottom edge. */
async function expectSendInside(textbox: HTMLElement, send: HTMLElement) {
  const frame = textbox.getBoundingClientRect();
  const button = send.getBoundingClientRect();
  await expect(Math.round(frame.bottom - button.bottom)).toBe(12);
  await expect(button.right).toBeLessThan(frame.right);
}

const meta = {
  title: "Case/Comment composer",
  component: CommentComposer,
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), commenter()],
      [listKey, { items: [], next_cursor: null }],
      [readerList(PROJECT_ID, CASE_ID).queryKey, readers],
    ],
  },
  args: { place: place() },
  decorators: [
    (Story) => (
      <div className="max-w-3xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CommentComposer>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Empty: the field, the send that waits for words, and how to format. */
export const Empty: Story = {
  play: async ({ canvas, canvasElement }) => {
    const textbox = await field(canvasElement);
    await expect(textbox).toHaveAttribute("aria-multiline", "true");
    await expect(textbox).toHaveAccessibleDescription("Markdown for formatting, @ to mention");
    await expect(canvas.getByRole("button", { name: "Comment" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expectSendInside(textbox, canvas.getByRole("button", { name: "Comment" }));
  },
};

/** Under a coarse pointer a tablet's send is 44 px and keeps the same inset in its field's foot. */
export const SendInsideItsFieldOnATouchTablet: Story = {
  tags: ["touch"],
  globals: { viewport: { value: "tablet" } },
  play: async ({ canvas, canvasElement }) => {
    await expectCoarse(1024);
    const textbox = await field(canvasElement);
    const send = canvas.getByRole("button", { name: "Comment" });
    await expect(Math.round(send.getBoundingClientRect().height)).toBe(44);
    await expectSendInside(textbox, send);
  },
};

/**
 * Markdown's shortcuts as typed form bold, a list, and a code block; Escape leaves for the send.
 * On a case of its own, since a draft is kept per case.
 */
export const Typed: Story = {
  args: {
    place: place("0190a000-0000-7000-8000-0000000000d1"),
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "**bold** {Enter}- item{Enter}{Enter}``` x");
    await waitFor(() => expect(textbox.querySelector("strong")).toHaveTextContent("bold"));
    await expect(textbox.querySelector("li")).toHaveTextContent("item");
    await expect(textbox.querySelector("pre")).toHaveTextContent("x");
    const send = canvas.getByRole("button", { name: "Comment" });
    await expect(send).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await expect(send).toHaveFocus();
    await expect(textbox).toHaveTextContent("bold itemx");
  },
};

/** Markdown pasted is read as markdown: bold, a list, a code block, a quote, and a link. */
export const PastedMarkdown: Story = {
  name: "Pasted markdown",
  play: async ({ canvas, canvasElement }) => {
    const textbox = await field(canvasElement);
    await paste(
      textbox,
      "**Please** attach the quote.\n\n- signed\n- dated\n\n```\nPO-1234\n```\n\n> From the vendor\n\nSee [the policy](https://example.com/policy).",
    );
    await waitFor(() => expect(textbox.querySelector("strong")).toHaveTextContent("Please"));
    await expect(textbox.querySelectorAll("li")).toHaveLength(2);
    await expect(textbox.querySelector("pre")).toHaveTextContent("PO-1234");
    await expect(textbox.querySelector("blockquote")).toHaveTextContent("From the vendor");
    await expect(textbox.querySelector("a")).toHaveAttribute("href", "https://example.com/policy");
    await expect(canvas.getByRole("button", { name: "Comment" })).toBeEnabled();
  },
};

/** A problem with the body shows at the field, which is marked. */
export const ProblemAtBody: Story = {
  name: "Problem at body",
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/comments$/,
        () =>
          json(
            400,
            failure("invalid", "Sentinel the body is too long.", {
              issues: [
                { path: ["body"], message: "Sentinel the body is too long.", code: "custom" },
              ],
            }),
          ),
      ],
      [/GET .*\/comments\?/, () => json(200, { items: [], next_cursor: null, read_through: null })],
    ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "Far too long");
    await userEvent.keyboard(apple ? "{Meta>}{Enter}{/Meta}" : "{Control>}{Enter}{/Control}");
    await waitFor(() => expect(textbox).toHaveAttribute("aria-invalid", "true"));
    await expect(textbox).toHaveAccessibleDescription(
      "Markdown for formatting, @ to mention Sentinel the body is too long.",
    );
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** A reply opened from a comment: Reply and Cancel, and Escape closes it while empty. */
export const Reply: Story = {
  args: { parentId: "0190a000-0000-7000-8000-0000000c0001", onClose: fn() },
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement, "Reply");
    await waitFor(() => expect(textbox).toHaveFocus());
    await expect(canvas.getByRole("button", { name: "Reply" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.keyboard("{Escape}");
    await expect(args.onClose).toHaveBeenCalled();
  },
};

/** A thread's standing field is one line with its Reply at its end, the same size with focus. */
export const StandingReply: Story = {
  name: "Standing reply",
  args: { parentId: "0190a000-0000-7000-8000-0000000c0001", standing: true },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement, "Reply");
    // One line with its Reply at its end, which keeps its size on focus (ST-1, review S8).
    const reply = canvas.getByRole("button", { name: "Reply" });
    await expect(reply).toBeVisible();
    const before = textbox.getBoundingClientRect().height;
    await userEvent.click(textbox);
    await expect(textbox.getBoundingClientRect().height).toBe(before);
    await expect(reply).toBeVisible();
  },
};

/** "@" offers who can see the case, less the reader; focus stays in the field on the first. */
export const MentionMenuOpen: Story = {
  name: "Mention menu open",
  ...ownCase(1),
  play: async ({ canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "Over to @");
    const listbox = await menu();
    await expect(names(listbox)).toEqual(["Rowan Reviewer", "Riley Requester", "Sam Lee"]);
    await expect(textbox).toHaveFocus();
    await expect(textbox).toHaveAttribute("aria-controls", listbox.id);
    const [first] = within(listbox).getAllByRole("option");
    await expect(textbox).toHaveAttribute("aria-activedescendant", first?.id);
    await expect(canvasElement.ownerDocument.body).toHaveTextContent("3 people match");
    await userEvent.keyboard("{ArrowDown}");
    await expect(within(listbox).getByRole("option", { name: "Riley Requester" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  },
};

/** What follows the "@" keeps those with a word of their name that starts with it. */
export const MentionMenuFiltered: Story = {
  name: "Mention menu filtered",
  ...ownCase(2),
  play: async ({ canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "@le");
    await waitFor(async () => expect(names(await menu())).toEqual(["Sam Lee"]));
    await expect(canvasElement.ownerDocument.body).toHaveTextContent("1 person matches");
  },
};

/** No one matches: the menu says so, and Escape closes it, leaving focus in the field. */
export const MentionNoMatch: Story = {
  name: "Mention, no match",
  ...ownCase(3),
  play: async ({ canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "@zed");
    await waitFor(() => expect(within(document.body).getByText("No one matches.")).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByText("No one matches.")).toBeNull());
    await expect(textbox).toHaveFocus();
  },
};

/** Enter chooses: the field shows "@" and the name, and posts the stored form. */
export const MentionChosen: Story = {
  name: "Mention chosen",
  ...ownCase(4),
  beforeEach: () => {
    posted.length = 0;
    return mockApi([
      [
        /POST .*\/comments$/,
        (_request, body) => {
          posted.push(body);
          return json(201, { ...body, edited_at: null });
        },
      ],
      [/GET .*\/comments\?/, () => json(200, { items: [], next_cursor: null, read_through: null })],
    ]);
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "Thanks @row");
    await menu();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(textbox).toHaveTextContent("Thanks @Rowan Reviewer"));
    await waitFor(() =>
      expect(within(document.body).queryByRole("dialog", { name: "Mention" })).toBeNull(),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Comment" }));
    await waitFor(() =>
      expect(posted[0]?.body).toBe(`Thanks @[Rowan Reviewer](actor:${people.rowan.id})`),
    );
  },
};

/** A case whose comment the reader began elsewhere: the server kept it, and the field opens with it. */
const keptOn = (n: number, body: string) => {
  const own = ownCase(n);
  const id = own.args.place.subject.case_id;
  return {
    ...own,
    parameters: {
      queries: [
        ...own.parameters.queries,
        [
          unsentList({ case_id: id }).queryKey,
          {
            items: [
              {
                case_id: id,
                record_id: null,
                place: "comment",
                body,
                updated_at: "2026-10-11T12:00:00.000Z",
              },
            ],
          },
        ],
      ],
    },
  };
};

/** Unsent, kept on the server: what the reader typed on another device opens in the field, sendable. */
export const KeptUnsent: Story = {
  name: "Kept unsent",
  ...keptOn(5, "Started on my phone: is the quote current?"),
  play: async ({ canvas, canvasElement }) => {
    const textbox = await field(canvasElement);
    await waitFor(() =>
      expect(textbox).toHaveTextContent("Started on my phone: is the quote current?"),
    );
    await expect(canvas.getByRole("button", { name: "Comment" })).toBeEnabled();
  },
};

/** Typing is kept a second after it stops, and sending clears what was kept. */
export const KeepsWhatIsTyped: Story = {
  name: "Keeps what is typed",
  ...ownCase(6),
  beforeEach: () =>
    mockApi([
      [/POST .*\/comments$/, (_request, body) => json(201, { ...body, edited_at: null })],
      [/GET .*\/comments\?/, () => json(200, { items: [], next_cursor: null, read_through: null })],
    ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "Half a thought");
    await waitFor(() => expect(unsentSaved.at(-1)).toMatchObject({ body: "Half a thought" }), {
      timeout: 3000,
    });
    await expect(unsentSaved.at(-1)).toMatchObject({ place: "comment" });
    await userEvent.click(canvas.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(unsentSaved.at(-1)).toMatchObject({ body: "" }));
  },
};

const citable = [
  {
    target_kind: "policy_version" as const,
    target_id: "0190a000-0000-7000-8000-00000000c101",
    target_version: 3,
    target_block_id: null,
    label: "Procurement policy, version 3",
    detail: null,
    quotable: true,
    href: null,
  },
  {
    target_kind: "decision" as const,
    target_id: "0190a000-0000-7000-8000-00000000c102",
    target_version: null,
    target_block_id: null,
    label: "Sentinel approval",
    detail: "Approved",
    quotable: false,
    href: null,
  },
];

/**
 * "[[" in a comment on a case opens the cite menu with focus kept in the field, which names the
 * menu and its active option; Down moves and Enter cites the one it moved to.
 */
export const CiteWithKeys: Story = {
  name: "Cite with keys",
  ...ownCase(5),
  parameters: {
    queries: [
      ...ownCase(5).parameters.queries,
      [
        keys.referenceTargets("0190a000-0000-7000-8000-0000000000e5", { q: "" }),
        { items: citable },
      ],
    ],
  },
  play: async ({ canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    // "[[" types one "[" in userEvent's syntax.
    await userEvent.type(textbox, "See [[[[");
    const listbox = await within(document.body).findByRole("listbox", {
      name: "What you can cite",
    });
    await expect(textbox).toHaveFocus();
    await expect(textbox).toHaveAttribute("aria-controls", listbox.id);
    const [first, second] = within(listbox).getAllByRole("option");
    await waitFor(() => expect(textbox).toHaveAttribute("aria-activedescendant", first?.id));
    await expect(canvasElement.ownerDocument.body).toHaveTextContent("2 sources match.");
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(textbox).toHaveAttribute("aria-activedescendant", second?.id));
    await userEvent.keyboard("{Enter}");
    await expect(await within(textbox).findByText("Sentinel approval")).toBeVisible();
    await waitFor(() => expect(textbox).not.toHaveAttribute("aria-activedescendant"));
    await expect(textbox).not.toHaveAttribute("aria-controls");
    await listboxClosed();
  },
};

/** While whom "@" offers is still read, no menu shows, and the field names none. */
export const MentionWhileReading: Story = {
  name: "Mention while reading",
  args: { place: place("0190a000-0000-7000-8000-0000000000e6") },
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), commenter()],
      [
        commentList({ case_id: "0190a000-0000-7000-8000-0000000000e6" }).queryKey,
        { items: [], next_cursor: null },
      ],
    ],
  },
  beforeEach: () => mockApi([[/readers/, never]]),
  play: async ({ canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "Over to @");
    await settled();
    await expect(within(document.body).queryByRole("listbox")).toBeNull();
    await expect(textbox).not.toHaveAttribute("aria-controls");
    await expect(textbox).not.toHaveAttribute("aria-activedescendant");
  },
};

/** Each comment sent, its id and its idempotency key, read by a story's play. */
const sends: { id: unknown; key: string | null; body: unknown }[] = [];
/**
 * The story's comments: none read, and each one sent heard in `sends`, then, once `before` lets it,
 * answered as posted.
 */
function commentsApi(before: (body: Record<string, unknown>) => Promise<void>) {
  const none = { items: [], next_cursor: null, read_through: null };
  const answer = async (request: Request, body: Record<string, unknown>) => {
    sends.push({ id: body.id, key: request.headers.get("idempotency-key"), body: body.body });
    await before(body);
    return json(201, { ...body, edited_at: null });
  };
  mockApi([
    [/GET .*\/comments\?/, () => json(200, none)],
    [/POST .*\/comments$/, answer],
  ]);
}

/**
 * The connection drops before the answer (the send and its one retry): the text comes back, and a
 * second press sends the same comment again, the same id under the same key, which the server
 * replays rather than posting twice (f-6).
 */
export const SendsTheSameCommentAfterADroppedAnswer: Story = {
  ...ownCase(7),
  beforeEach: () => {
    sends.length = 0;
    let calls = 0;
    commentsApi(async () => {
      if (calls++ < 2) throw new TypeError("Failed to fetch");
    });
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await field(canvasElement);
    await userEvent.type(textbox, "Sentinel the quote is attached.");
    await userEvent.click(canvas.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(sends).toHaveLength(2), { timeout: 4000 });
    await waitFor(() => expect(textbox).toHaveTextContent("Sentinel the quote is attached."));
    const send = canvas.getByRole("button", { name: "Comment" });
    await waitFor(() => expect(send).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(send);
    await waitFor(() => expect(sends).toHaveLength(3));
    await expect(new Set(sends.map((s) => s.id)).size).toBe(1);
    await expect(new Set(sends.map((s) => s.key)).size).toBe(1);
  },
};

/** The texts of the comments the store holds, in order. */
const storedTexts = (canvas: ReturnType<typeof within>) =>
  within(canvas.getByRole("list", { name: "Stored comments" }))
    .getAllByRole("listitem")
    .map((li) => li.textContent);

/** The field, and under it the comments the store holds. */
const withStored = (args: ComponentProps<typeof CommentComposer>) => (
  <>
    <CommentComposer {...args} />
    <Stored subject={args.place.subject} />
  </>
);

/** What a story's play is given to type and press with. */
type Typist = {
  type: (to: Element, text: string) => Promise<void>;
  click: (on: Element) => Promise<void>;
};

/** Types and sends a first comment, once the server has it: the field. */
async function sendFirst(
  canvas: ReturnType<typeof within>,
  canvasElement: HTMLElement,
  userEvent: Typist,
) {
  const textbox = await field(canvasElement);
  await userEvent.type(textbox, "Sentinel first.");
  await userEvent.click(canvas.getByRole("button", { name: "Comment" }));
  await waitFor(() => expect(sends).toHaveLength(1));
  return textbox;
}

/** Types and sends a first comment, then a second while the first is out: the field. */
async function sendTwo(
  canvas: ReturnType<typeof within>,
  canvasElement: HTMLElement,
  userEvent: Typist,
) {
  const textbox = await sendFirst(canvas, canvasElement, userEvent);
  await userEvent.type(textbox, "Sentinel second.");
  await userEvent.click(canvas.getByRole("button", { name: "Comment" }));
  await waitFor(() => expect(sends).toHaveLength(2));
  return textbox;
}

/** Lets the first comment `firstHeld` held answer. */
let answerBoth = () => {};

/**
 * A second comment typed and sent while the first is still out is its own comment: its own id
 * under its own key, never the first's, and both are drawn at once while both are out (f-6).
 */
export const TwoCommentsQuickly: Story = {
  ...ownCase(8),
  render: withStored,
  beforeEach: () => {
    sends.length = 0;
    const gate = new Promise<void>((resolve) => {
      answerBoth = resolve;
    });
    commentsApi(() => gate);
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await sendTwo(canvas, canvasElement, userEvent);
    // Both are drawn at once, before either is answered.
    const stored = canvas.getByRole("list", { name: "Stored comments" });
    await waitFor(() =>
      expect(
        within(stored)
          .getAllByRole("listitem")
          .map((li) => li.textContent),
      ).toEqual(["Sentinel first. (pending)", "Sentinel second. (pending)"]),
    );
    answerBoth();
    await settled();
    await expect(sends.map((s) => s.body)).toEqual(["Sentinel first.", "Sentinel second."]);
    await expect(sends[1]?.id).not.toBe(sends[0]?.id);
    await expect(sends[1]?.key).not.toBe(sends[0]?.key);
  },
};

/** What a send that never reached the server says. */
const NETWORK = "The server could not be reached. Check your connection and try again.";

/** Lets the first comment `loseFirstComment` holds have its answer lost. */
let loseFirst = () => {};

/**
 * The comments API where the first comment's answer is lost, the send and its one retry, though
 * the server posts it; every later send is answered.
 */
function loseFirstComment() {
  sends.length = 0;
  const caseId = "0190a000-0000-7000-8000-0000000000e9";
  // What the server holds, by id: a send again of the same id is the first one, replayed.
  const server = new Map<string, Comment>();
  const gate = new Promise<void>((resolve) => {
    loseFirst = resolve;
  });
  let calls = 0;
  mockApi([
    [
      /GET .*\/comments\?/,
      () => json(200, { items: [...server.values()], next_cursor: null, read_through: null }),
    ],
    [
      /POST .*\/comments$/,
      async (request, body) => {
        const n = calls++;
        sends.push({ id: body.id, key: request.headers.get("idempotency-key"), body: body.body });
        const id = String(body.id);
        if (!server.has(id))
          server.set(
            id,
            comment(server.size + 1, {
              id,
              case_id: caseId,
              body: String(body.body),
              author_actor_id: people.ada.id,
            }),
          );
        if (n === 0) await gate;
        // The first send and its retry landed, but their answers are lost.
        if (n === 0 || n === 2) throw new TypeError("Failed to fetch");
        return json(201, server.get(id));
      },
    ],
  ]);
}

/**
 * The first comment's answer is lost (the send and its one retry) after a second was sent and
 * posted, though the server did post the first: its text comes back, and Comment sends it again as
 * the same comment, its first id under its first key, which the server replays. The feed shows it
 * once (web-8c, bug b).
 */
export const FirstCommentLostAfterASecond: Story = {
  ...ownCase(9),
  render: withStored,
  beforeEach: loseFirstComment,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await sendTwo(canvas, canvasElement, userEvent);
    loseFirst();
    await waitFor(() => expect(sends).toHaveLength(3), { timeout: 4000 });
    await waitFor(() => expect(textbox).toHaveTextContent("Sentinel first."));
    // That send's own failure, not the second's success (quality web-9b, A).
    await expect(await canvas.findByText(NETWORK)).toBeVisible();
    const send = canvas.getByRole("button", { name: "Comment" });
    await waitFor(() => expect(send).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(send);
    await waitFor(() => expect(sends).toHaveLength(4));
    await settled();
    await expect(sends[3]?.id).toBe(sends[0]?.id);
    await expect(sends[3]?.key).toBe(sends[0]?.key);
    await expect(storedTexts(canvas)).toEqual(["Sentinel first.", "Sentinel second."]);
  },
};

/**
 * The first comment's answer is lost while a third is typed: the field keeps the third, and under
 * it the first is said not posted, with why and Send again, which sends it again as the same
 * comment, its first id under its first key; then the line goes (quality web-9b, A).
 */
export const FirstCommentFailsWhileAThirdIsTyped: Story = {
  ...ownCase(9),
  render: withStored,
  beforeEach: loseFirstComment,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await sendTwo(canvas, canvasElement, userEvent);
    await userEvent.type(textbox, "Sentinel third.");
    loseFirst();
    await waitFor(() => expect(sends).toHaveLength(3), { timeout: 4000 });
    const line = await canvas.findByText("Not posted: Sentinel first.");
    await expect(line).toBeVisible();
    await expect(textbox).toHaveTextContent("Sentinel third.");
    const failed = canvas.getByRole("list", { name: "Not posted" });
    await expect(within(failed).getByRole("alert")).toHaveTextContent(NETWORK);
    await userEvent.click(within(failed).getByRole("button", { name: "Send again" }));
    // The line goes at the press, and focus with it to the field, not the page's body.
    await waitFor(() => expect(textbox).toHaveFocus());
    await waitFor(() => expect(sends).toHaveLength(4));
    await expect(sends[3]?.id).toBe(sends[0]?.id);
    await expect(sends[3]?.key).toBe(sends[0]?.key);
    await expect(textbox).toHaveTextContent("Sentinel third.");
    await settled();
    // Posted once, and no line comes back.
    await expect(storedTexts(canvas)).toEqual(["Sentinel first.", "Sentinel second."]);
    await expect(canvas.queryByRole("list", { name: "Not posted" })).toBeNull();
  },
};

/** Lets the first comment `refuseFirstComment` holds be refused. */
let refuseFirst = () => {};

/** What the server says refusing the first comment. */
const REFUSED = "Sentinel comments are closed on this case.";

/** The comments API where the first comment is held, then refused; every later send is answered. */
function refuseFirstComment() {
  sends.length = 0;
  const gate = new Promise<void>((resolve) => {
    refuseFirst = resolve;
  });
  let calls = 0;
  mockApi([
    [/GET .*\/comments\?/, () => json(200, { items: [], next_cursor: null, read_through: null })],
    [
      /POST .*\/comments$/,
      async (request, body) => {
        sends.push({ id: body.id, key: request.headers.get("idempotency-key"), body: body.body });
        if (calls++ > 0) return json(201, { ...body, edited_at: null });
        await gate;
        return json(422, failure("refused", REFUSED));
      },
    ],
  ]);
}

/**
 * The first comment is refused while a second is typed: under the field it is said not posted,
 * with why and Edit, not Send again, since sending it again would be refused again. Edit waits
 * for the field to be empty, so the words typed there are not lost, then puts the first back in
 * the field, with focus (quality web-9b, A, the review's Edit).
 */
export const FirstCommentRefusedWhileASecondIsTyped: Story = {
  ...ownCase(0),
  beforeEach: refuseFirstComment,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const textbox = await sendFirst(canvas, canvasElement, userEvent);
    await userEvent.type(textbox, "Sentinel second.");
    refuseFirst();
    const failed = await canvas.findByRole("list", { name: "Not posted" });
    await expect(within(failed).getByText("Not posted: Sentinel first.")).toBeVisible();
    await expect(within(failed).getByRole("alert")).toHaveTextContent(REFUSED);
    await expect(within(failed).queryByRole("button", { name: "Send again" })).toBeNull();
    const edit = within(failed).getByRole("button", { name: "Edit" });
    await expect(edit).toHaveAttribute("aria-disabled", "true");
    await expect(edit).toHaveAccessibleDescription(
      "Not posted: Sentinel first. Edit puts it back in the field once the field is empty.",
    );
    await userEvent.click(textbox);
    await userEvent.keyboard(
      apple ? "{Meta>}a{/Meta}{Backspace}" : "{Control>}a{/Control}{Backspace}",
    );
    await waitFor(() => expect(edit).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(edit);
    await waitFor(() => expect(textbox).toHaveTextContent("Sentinel first."));
    await expect(textbox).toHaveFocus();
    await expect(canvas.queryByRole("list", { name: "Not posted" })).toBeNull();
    await expect(sends).toHaveLength(1);
  },
};
