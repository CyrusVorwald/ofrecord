import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import type { ContextItem } from "@/lib/context";
import { keys } from "@/lib/keys";
import { failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  held,
  mockApi,
  never,
  PROJECT_ID,
  people,
  phone,
  release,
  session,
} from "@/testing/stories";
import { ContextList } from "./context-list";

const item = (n: number, fields: Partial<ContextItem> = {}): ContextItem => ({
  id: `0190a000-0000-7000-8000-00000000d00${n}`,
  origin: "context_item",
  case_id: CASE_ID,
  source: "teams",
  kind: "chat_thread",
  external_id: `19:thread-${n}`,
  url: `https://teams.example/${n}`,
  title: `Sentinel thread ${n}`,
  excerpt: "Can we get a second quote before Friday?",
  author: { actor_id: people.rowan.id, name: "Rowan Reviewer", address: null, party_id: null },
  occurred_at: "2026-10-14T15:20:00.000Z",
  outside: false,
  visibility: "case",
  gone_at: null,
  linked: {
    by: "person",
    rule: null,
    actor_id: people.rowan.id,
    at: "2026-10-15T09:00:00.000Z",
    confirmed_at: null,
  },
  cite: { target_kind: "context_item", target_id: `0190a000-0000-7000-8000-00000000d00${n}` },
  ...fields,
});

const listKey = keys.context(CASE_ID);
const writer = session(people.ada, {
  organization: [],
  projects: { [PROJECT_ID]: ["project.read", "project.write"] },
});
const listed = (items: ContextItem[], suggestions: ContextItem[] = []) => ({ items, suggestions });

const meta = {
  title: "Case/Context",
  component: ContextList,
  args: { at: { project_id: PROJECT_ID, case_id: CASE_ID }, caseNumber: 35 },
  parameters: {
    queries: [...caseQueries(), [keys.session(), writer], [listKey, listed([])]],
  },
} satisfies Meta<typeof ContextList>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens the "+" in the tab's head and chooses one of what it adds. */
async function choose(canvas: ReturnType<typeof within>, name: string) {
  await userEvent.click(await canvas.findByRole("button", { name: "Add to the case's context" }));
  await userEvent.click(await within(document.body).findByRole("menuitem", { name }));
}

/** Opens Search apps and OfRecord from the "+", and answers its dialog, once it shows. */
async function openSearch(canvas: ReturnType<typeof within>) {
  await choose(canvas, "Search apps and OfRecord");
  // A dialog over the page, the palette's shape: the field, then what it found.
  const dialog = await screen.findByRole("dialog", { name: "Search apps and OfRecord" });
  await waitFor(() => expect(dialog).toBeVisible());
  return within(dialog);
}

/**
 * Nothing connected yet: what the tab is for, and one "+" in its head, as Linear's Resources has,
 * which opens every way to add context; nothing else waits at rest.
 */
export const Empty: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/Nothing is connected yet/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Link" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Add to the case's context" }));
    const menu = within(await within(document.body).findByRole("menu"));
    for (const name of ["Paste a link", "Search apps and OfRecord", "Add meeting", "Link meeting"])
      await waitFor(() => expect(menu.getByRole("menuitem", { name })).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("menu")).toBeNull());
  },
};

/** While the context is read, a placeholder stands in, never a blank tab (clarity critique). */
export const Reading: Story = {
  parameters: { queries: [...caseQueries(), [keys.session(), writer]] },
  beforeEach: () => mockApi([[/context/, never]]),
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector('[aria-busy="true"] .sr-only')).toHaveTextContent(
        "Loading the context",
      ),
    );
  },
};

/** A meeting is a row among the others, a link to its page in OfRecord rather than to an app. */
export const WithMeeting: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), writer],
      [
        listKey,
        listed([
          item(7, {
            origin: "meeting",
            source: "teams",
            kind: "meeting",
            url: null,
            title: "Sentinel kickoff",
            cite: null,
          }),
        ]),
      ],
    ],
  },
  play: async ({ canvas }) => {
    // A meeting opens its page in OfRecord, never an app: no row opens a new tab.
    await expect(await canvas.findByText("Sentinel kickoff")).toBeVisible();
    await expect(
      canvas.queryByRole("link", { name: /Sentinel kickoff/ })?.getAttribute("target"),
    ).not.toBe("_blank");
  },
};

const grouped = listed([
  item(1),
  item(2, {
    source: "outlook",
    kind: "mail_thread",
    title: "RE: Statement of work",
    author: {
      actor_id: null,
      name: "Dana Pike",
      address: "dana@cedarpike.example",
      party_id: null,
    },
    outside: true,
    occurred_at: "2026-10-15T18:42:00.000Z",
  }),
  item(3, {
    origin: "meeting",
    source: "teams",
    kind: "meeting",
    title: "Quote review",
    url: null,
    cite: null,
  }),
  item(4, {
    origin: "evidence",
    source: "sharepoint",
    kind: "document",
    title: "Statement of work",
    url: null,
    cite: { target_kind: "evidence", target_id: "e4" },
  }),
]);

/** Grouped by app, newest first, a link back on each, and who wrote it outside the organization. */
export const Grouped: Story = {
  parameters: { queries: [...caseQueries(), [keys.session(), writer], [listKey, grouped]] },
  play: async ({ canvas }) => {
    const teams = await canvas.findByRole("region", { name: "Microsoft Teams" });
    await expect(teams).toHaveTextContent("Sentinel thread 1");
    await expect(teams).toHaveTextContent("Quote review");
    await expect(canvas.getByRole("region", { name: "Outlook" })).toHaveTextContent(
      /Dana Pike\s*· outside/,
    );
    await expect(canvas.getByRole("link", { name: /Sentinel thread 1/ })).toHaveAttribute(
      "href",
      "https://teams.example/1",
    );
    await expect(canvas.getByRole("region", { name: "SharePoint" })).toBeVisible();
  },
};

/** The same on a phone: the author folds away, the time stays. */
export const GroupedOnPhone: Story = {
  ...Grouped,
  globals: phone,
};

const suggested = item(5, {
  title: "Harbor Records quote",
  source: "outlook",
  kind: "mail_thread",
  linked: {
    by: "suggestion",
    rule: "The case number is in its subject.",
    actor_id: people.rowan.id,
    at: "2026-10-17T13:10:00.000Z",
    confirmed_at: null,
  },
});

/** A suggestion waits apart, with why it was suggested, Link, and Dismiss. */
export const Suggested: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), writer],
      [listKey, listed([item(1)], [suggested])],
    ],
  },
  play: async ({ canvas }) => {
    const region = await canvas.findByRole("region", { name: "Suggested" });
    await expect(region).toHaveTextContent("Harbor Records quote");
    await expect(region).toHaveTextContent("The case number is in its subject.");
    await expect(canvas.getByRole("button", { name: "Link Harbor Records quote" })).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Dismiss Harbor Records quote" }),
    ).toBeVisible();
  },
};

/** A second suggestion, under the same rule as the first. */
const alsoSuggested = item(6, {
  title: "Harbor Records invoice",
  source: "outlook",
  kind: "mail_thread",
  linked: suggested.linked,
});

/** The server's refusal of a context write, its sentence a sentinel. */
const refusal = (code: string, message: string) =>
  json(422, failure("refused", message, { refusal: { code, message } }));

const twoSuggested: Story["parameters"] = {
  queries: [
    ...caseQueries(),
    [keys.session(), writer],
    [listKey, listed([item(1)], [suggested, alsoSuggested])],
  ],
};

/** The row of the suggestion whose Link or Dismiss is `button`. */
const rowOf = (button: HTMLElement) => button.closest("li") as HTMLElement;

/**
 * Link on one suggestion sends it alone: "Sending" on that Link, its Dismiss waiting, the other
 * suggestion's untouched; refused, the server's sentence is said under that row, and Link may be
 * pressed again (quality web-9, C-1).
 */
export const SuggestionLinkRefused: Story = {
  parameters: twoSuggested,
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/projects\/.*\/cases\/.*\/context\/.*\/confirm$/,
        held(() => refusal("project-archived", "Sentinel the Project is archived.")),
      ],
    ]),
  play: async ({ canvas }) => {
    const link = await canvas.findByRole("button", { name: "Link Harbor Records quote" });
    await userEvent.click(link);
    await waitFor(() => expect(link).toHaveTextContent("Sending"));
    await expect(link).toHaveAttribute("aria-busy", "true");
    await expect(
      canvas.getByRole("button", { name: "Dismiss Harbor Records quote" }),
    ).toHaveAttribute("aria-disabled", "true");
    const other = canvas.getByRole("button", { name: "Link Harbor Records invoice" });
    await expect(other).not.toHaveAttribute("aria-disabled", "true");
    await expect(other).not.toHaveTextContent("Sending");
    release();
    await expect(await within(rowOf(link)).findByRole("alert")).toHaveTextContent(
      "Sentinel the Project is archived.",
    );
    await expect(within(rowOf(other)).queryByRole("alert")).toBeNull();
    await waitFor(() => expect(link).not.toHaveAttribute("aria-disabled", "true"));
  },
};

/** Dismiss refused: the server's sentence under that suggestion's row (quality web-9, C-1). */
export const DismissRefused: Story = {
  parameters: twoSuggested,
  beforeEach: () =>
    mockApi([
      [
        /DELETE \/api\/v1\/projects\/.*\/cases\/.*\/context\/[^/]+$/,
        () => refusal("context-not-linked-here", "Sentinel it is no longer suggested here."),
      ],
    ]),
  play: async ({ canvas }) => {
    const dismiss = await canvas.findByRole("button", { name: "Dismiss Harbor Records invoice" });
    await userEvent.click(dismiss);
    await expect(await within(rowOf(dismiss)).findByRole("alert")).toHaveTextContent(
      "Sentinel it is no longer suggested here.",
    );
  },
};

/**
 * Remove from case, in the row's menu a right press opens, refused: the server's sentence under
 * the row, outside the menu's trigger, so a right press on it opens no menu (quality web-9, C-1).
 */
export const RemoveRefused: Story = {
  parameters: {
    queries: [...caseQueries(), [keys.session(), writer], [listKey, listed([item(1)])]],
  },
  beforeEach: () =>
    mockApi([
      [
        /DELETE \/api\/v1\/projects\/.*\/cases\/.*\/context\/[^/]+$/,
        held(() => refusal("context-not-linked-here", "Sentinel it is no longer on this case.")),
      ],
    ]),
  play: async ({ canvas }) => {
    const row = await canvas.findByRole("link", { name: /Sentinel thread 1/ });
    const remove = async () => {
      await userEvent.pointer({ keys: "[MouseRight]", target: row });
      return within(document.body).findByRole("menuitem", { name: /Remove from case/ });
    };
    await userEvent.click(await remove());
    // While it is out, the menu's Remove from case waits and says why.
    const waiting = await remove();
    await expect(waiting).toHaveAttribute("aria-disabled", "true");
    await expect(waiting).toHaveTextContent("Sending");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("menu")).toBeNull());
    release();
    const alert = await within(rowOf(row)).findByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel it is no longer on this case.");
    const trigger = row.closest('[data-slot="context-menu-trigger"]');
    await expect(trigger).not.toBeNull();
    await expect(trigger?.contains(alert)).toBe(false);
  },
};

/**
 * Suggestions two rules made: each rule's sentence after its own rows, never the first rule's
 * under the second's (quality web-9, C-9).
 */
export const SuggestedByTwoRules: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), writer],
      [
        listKey,
        listed(
          [item(1)],
          [
            suggested,
            item(6, {
              title: "Sentinel kickoff thread",
              linked: { ...suggested.linked, rule: "Sentinel the case's people are in it." },
            }),
          ],
        ),
      ],
    ],
  },
  play: async ({ canvas }) => {
    const region = await canvas.findByRole("region", { name: "Suggested" });
    const first = within(region).getByText("The case number is in its subject.");
    const second = within(region).getByText("Sentinel the case's people are in it.");
    const quote = within(region).getByText("Harbor Records quote");
    const kickoff = within(region).getByText("Sentinel kickoff thread");
    const follows = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    // The quote, then its rule; the kickoff thread, then its own.
    await expect(follows(quote, first)).toBe(true);
    await expect(follows(first, kickoff)).toBe(true);
    await expect(follows(kickoff, second)).toBe(true);
  },
};

/** A pasted link no app recognizes: the server's sentence at the field. */
export const LinkRefused: Story = {
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/projects\/.*\/cases\/.*\/context$/,
        () =>
          json(422, {
            error: {
              code: "refused",
              message: "No connected app recognizes that link.",
              request_id: "req-1",
            },
            refusal: {
              code: "context-link-unknown",
              message: "No connected app recognizes that link.",
            },
          }),
      ],
    ]),
  play: async ({ canvas }) => {
    await choose(canvas, "Paste a link");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Link to an item in a connected app" }),
      "https://elsewhere.example/x",
    );
    await userEvent.click(screen.getByRole("button", { name: "Link" }));
    await expect(await screen.findByRole("alert")).toHaveTextContent(
      "No connected app recognizes that link.",
    );
    // The link's own refusal stays at the field, which it describes.
    const field = screen.getByRole("textbox", { name: "Link to an item in a connected app" });
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription(/No connected app recognizes that link\./);
  },
};

/** The server's own failure, with its reference: not the reader's to fix, nor the link's. */
const serverFailure = (requestId: string) =>
  json(500, {
    error: { code: "internal", message: "Sentinel something went wrong.", request_id: requestId },
  });

/**
 * Link fails for a reason that is not the link's, here the server's own: said at the top of the
 * popover with its reference, the field not marked as wrong (quality web-9, C-4). A 500 is tried
 * again once, about a second later, before it shows.
 */
export const LinkFailedNotAboutTheLink: Story = {
  beforeEach: () =>
    mockApi([
      [/POST \/api\/v1\/projects\/.*\/cases\/.*\/context$/, () => serverFailure("req-link")],
    ]),
  play: async ({ canvas }) => {
    await choose(canvas, "Paste a link");
    const field = screen.getByRole("textbox", { name: "Link to an item in a connected app" });
    await userEvent.type(field, "https://teams.example/x");
    await userEvent.click(screen.getByRole("button", { name: "Link" }));
    const alert = await screen.findByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel something went wrong.");
    await expect(alert).toHaveTextContent("Reference req-link");
    await expect(field).not.toHaveAttribute("aria-invalid", "true");
  },
};

/**
 * Search fails on the server: the sentence and its reference under the field, which is not marked
 * as wrong (quality web-9, C-4).
 */
export const SearchFailed: Story = {
  beforeEach: () =>
    mockApi([
      [
        /GET \/api\/v1\/projects\/.*\/cases\/.*\/context\/search\?/,
        () => serverFailure("req-search"),
      ],
    ]),
  play: async ({ canvas }) => {
    const search = await openSearch(canvas);
    const box = search.getByRole("searchbox", { name: "Search connected apps and OfRecord" });
    await userEvent.type(box, "retention");
    await userEvent.click(search.getByRole("button", { name: "Search" }));
    const alert = await search.findByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel something went wrong.");
    await expect(alert).toHaveTextContent("Reference req-search");
    await expect(box).not.toHaveAttribute("aria-invalid", "true");
  },
};

/** A reader who may not write sees what is connected, and no Link or Dismiss. */
export const ReadOnly: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), session()],
      [listKey, listed([item(1)], [suggested])],
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel thread 1")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Add to the case's context" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: /Dismiss/ })).toBeNull();
  },
};

/** The case's own address at the Case mailbox, beside the ways to add context. */
export const WithMailbox: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), writer],
      [
        listKey,
        { ...listed([item(1)]), mailbox: "cases+purchasing-35-0123456789abcdef@example.com" },
      ],
    ],
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("cases+purchasing-35-0123456789abcdef@example.com"),
    ).toBeVisible();
    await expect(canvas.getByText(/Forward or copy mail to/)).toBeVisible();
  },
};

const found = {
  leads: [
    {
      provider: "microsoft",
      source: "outlook",
      kind: "mail_thread",
      ref: "message:AAMkAG1",
      url: "https://outlook.example/1",
      title: "Certificate of insurance for the retention review",
      excerpt: "Attached is our certificate of insurance.",
      author: { name: "Dana Pike", address: "dana@cedarpike.example" },
      occurred_at: "2026-10-02T14:05:00.000Z",
    },
  ],
  records: [
    {
      kind: "policy",
      id: "0190a000-0000-7000-8000-00000000e001",
      title: "Records retention",
      excerpt: "Every retention review needs two written quotes over 100,000.",
      project_id: PROJECT_ID,
      case_id: null,
      occurred_at: null,
      meeting_id: null,
      outside_author: null,
      cite: {
        target_kind: "policy_version",
        target_id: "0190a000-0000-7000-8000-00000000e001",
        target_version: 3,
        target_block_id: null,
      },
      href: "/projects/purchasing/policies/purchasing/versions/3",
    },
    {
      kind: "transcript_segment",
      id: "0190a000-0000-7000-8000-00000000e002",
      title: "Records retention review with Cedar & Pike",
      excerpt: "The second quote arrives Friday.",
      project_id: PROJECT_ID,
      case_id: CASE_ID,
      occurred_at: "2026-10-02T14:12:00.000Z",
      meeting_id: "0190a000-0000-7000-8000-00000000f001",
      outside_author: "Dana Pike",
      cite: {
        target_kind: "transcript_segment",
        target_id: "0190a000-0000-7000-8000-00000000e002",
        target_version: null,
        target_block_id: null,
      },
      href: `/projects/purchasing/cases/${CASE_ID}/meetings/0190a000-0000-7000-8000-00000000f001?segment=0190a000-0000-7000-8000-00000000e002`,
    },
  ],
  coverage: {
    as: "Ada Approver",
    searched: ["ofrecord", "outlook", "teams"],
    not_connected: [],
    not_allowed: ["sharepoint"],
    failed: [],
    sentence:
      "Searched OfRecord, Outlook, and Microsoft Teams as Ada Approver; SharePoint not allowed.",
  },
};

/**
 * Search: leads from the connected apps, apart from what OfRecord holds, under the coverage note;
 * Attach brings one onto the case.
 */
export const Search: Story = {
  beforeEach: () =>
    mockApi([
      [/GET \/api\/v1\/projects\/.*\/cases\/.*\/context\/search\?/, () => json(200, found)],
      [
        /POST \/api\/v1\/projects\/.*\/cases\/.*\/context\/attach$/,
        () => json(201, item(4, { source: "outlook", kind: "mail_thread", outside: true })),
      ],
    ]),
  play: async ({ canvas }) => {
    const search = await openSearch(canvas);
    await userEvent.type(
      search.getByRole("searchbox", { name: "Search connected apps and OfRecord" }),
      "retention",
    );
    await userEvent.click(search.getByRole("button", { name: "Search" }));
    await expect(await search.findByRole("status")).toHaveTextContent(
      "Searched OfRecord, Outlook, and Microsoft Teams as Ada Approver; SharePoint not allowed.",
    );
    await expect(search.getByRole("region", { name: "In OfRecord" })).toHaveTextContent(
      "Records retention",
    );
    await userEvent.click(search.getByRole("button", { name: "Add to case" }));
    await expect(await search.findByRole("button", { name: "Added" })).toBeDisabled();
  },
};

/** On a phone the lead keeps its title, time, and Attach. */
export const SearchPhone: Story = { ...Search, globals: phone };
