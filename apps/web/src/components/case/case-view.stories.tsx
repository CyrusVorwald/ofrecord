import type { CaseDetail, EvidenceItem } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { type ReactElement, type ReactNode, useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import { caseOptions } from "@/lib/case";
import { keys } from "@/lib/keys";
import { commentList, history, packageList, processList } from "@/lib/tables";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  commandApi,
  comment,
  commenter,
  decision,
  definitionQueries,
  documentVersion,
  evidence,
  generator,
  historyEntry,
  inPalette,
  mockApi,
  openPalette,
  PROJECT_ID,
  pack,
  paletteOptions,
  people,
  phone,
  posted,
  preview,
  previews,
  processListItem,
  quotePdf,
  requirement,
  requirementOf,
  sent,
  storyCase,
  textRendition,
  versionId,
  watchEngines,
  wide,
} from "@/testing/stories";
import { CaseActions } from "./case-actions";
import { CaseCommand } from "./case-command";
import { CaseNotFound } from "./case-page-states";
import { CaseView } from "./case-view";
import { DecideControl } from "./decide-control";

const historyKey = history.infiniteListOptions({
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  limit: 25,
}).queryKey;
const packagesKey = packageList(PROJECT_ID, CASE_ID).queryKey;
/** The case's package list holding `n` ready packages, newest first. */
const packages = (n: number) =>
  [
    packagesKey,
    { items: Array.from({ length: n }, (_, i) => pack(n - i)), next_cursor: null },
  ] as const;
const noPackages = packages(0);
const onePackage = packages(1);
const generating = [keys.session(), generator()] as const;

const meta = {
  title: "Case/Case page",
  // Run after every other story, alone (vitest.config.ts): they draw PDFs, which is CPU-bound.
  tags: ["pdf"],
  component: CaseView,
  parameters: {
    layout: "fullscreen",
    queries: [
      ...caseQueries(),
      [historyKey, { pages: [{ items: [historyEntry()], next_cursor: null }], pageParams: [null] }],
      noPackages,
    ],
  },
  args: { detail: storyCase() },
  beforeEach: () => mockApi([previews]),
  decorators: [
    (Story) => (
      <main className="flex min-h-svh flex-col">
        <Story />
      </main>
    ),
  ],
} satisfies Meta<typeof CaseView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The reader's turn leads, as a way to it; the record sits beside the list. */
export const WaitingOnYou: Story = {
  name: "Waiting on you",
  globals: wide,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { level: 1, name: "Laptops for the design team" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("link", { name: "Sentinel waiting on you for Budget review." }),
    ).toHaveAttribute("href", "/?requirement=budget");
    for (const sentence of [
      "Sentinel blocker one.",
      "Sentinel blocker two.",
      "Sentinel Review stage explanation.",
      "Sentinel Decision stage explanation.",
      "Sentinel Budget review explanation.",
      "Sentinel Approval explanation.",
      "Sentinel Approved milestone explanation.",
    ]) {
      await expect(canvas.getByText(sentence, { exact: true })).toBeVisible();
    }
    await expect(canvas.getByRole("heading", { name: "Where it stands" })).toBeVisible();
    await expect(canvas.getAllByText("Waiting on you", { exact: true })).toHaveLength(1);
  },
};

/** Nothing waits on the reader: the headline is a sentence, and no row carries the accent. */
export const WaitingOnSomeoneElse: Story = {
  name: "Waiting on someone else",
  args: {
    detail: storyCase({
      evaluation: {
        headline: "Sentinel waiting on Sam Lee for Budget review.",
        blockers: ["Sentinel Approved waits for Budget review."],
        whereItStands: [],
        waitingOnYou: [],
        actions: [],
      },
    }),
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Sentinel waiting on Sam Lee for Budget review.", { selector: "p" }),
    ).toBeVisible();
    await expect(canvas.queryByText("Waiting on you", { exact: true })).toBeNull();
    // A blocker that says no more than the headline is not said again.
    await expect(canvas.queryByRole("heading", { name: "Where it stands" })).toBeNull();
  },
};

/**
 * Where it stands holds only what the headline does not say, the cause first, and a milestone it
 * says is not said again in the record beside it (CP-7).
 */
export const WhereItStandsOnce: Story = {
  name: "Where it stands, once",
  args: {
    detail: storyCase({
      evaluation: {
        blockers: [
          "Sentinel budget review waits for the quote.",
          "Sentinel Approved milestone explanation.",
        ],
        whereItStands: [
          "Sentinel budget review waits for the quote.",
          "Sentinel Approved milestone explanation.",
        ],
      },
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Where it stands" })).toBeVisible();
    const cause = canvas.getByText("Sentinel budget review waits for the quote.");
    const milestone = canvas.getByText("Sentinel Approved milestone explanation.");
    await expect(
      cause.compareDocumentPosition(milestone) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect(canvas.getAllByText("Sentinel Approved milestone explanation.")).toHaveLength(1);
  },
};

/** The page's header as the route fills it, with the address it leaves shown. */
function HeaderWithAddress({ detail }: { detail: CaseDetail }) {
  const location = useRouterState({ select: (state) => state.location });
  return (
    <header className="flex h-12 items-center justify-end gap-2 border-b px-3">
      <output aria-label="Address">{location.searchStr}</output>
      <DecideControl detail={detail} />
    </header>
  );
}
const withHeader = (Story: () => ReactElement, { args }: { args: { detail: CaseDetail } }) => (
  <>
    <HeaderWithAddress detail={args.detail} />
    <Story />
  </>
);

/**
 * The decision waiting on the reader is a button in the page's header, which opens the requirement
 * with focus on its first Outcome and decides nothing; it is gone while the requirement is open.
 */
export const DecisionInHeader: Story = {
  name: "Decision in the header",
  globals: wide,
  decorators: [withHeader],
  beforeEach: commandApi(previews[1]),
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", { name: "Decide on Budget review" });
    await expect(button).toBeVisible();
    await userEvent.click(button);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Approve" })).toHaveFocus());
    await expect(canvas.getByRole("status", { name: "Address" })).toHaveTextContent(
      "requirement=budget",
    );
    await expect(canvas.queryByRole("button", { name: "Decide on Budget review" })).toBeNull();
    // It opens the decision and sends none.
    await expect(posted).toEqual([]);
  },
};

/**
 * D does what the header's button does, with no requirement open: it opens the requirement with
 * focus on Approve; with it open, D goes back to Approve from anywhere but a field. It sends none.
 */
export const DKeyOnTheCasePage: Story = {
  name: "D key on the case page",
  globals: wide,
  decorators: [withHeader],
  beforeEach: commandApi(previews[1]),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("button", { name: "Decide on Budget review" })).toHaveAttribute(
      "aria-keyshortcuts",
      "D",
    );
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("d");
    const approve = await canvas.findByRole("button", { name: "Approve" });
    await waitFor(() => expect(approve).toHaveFocus());
    canvas.getByRole("heading", { level: 2, name: "Budget review" }).focus();
    await userEvent.keyboard("d");
    await expect(approve).toHaveFocus();
    // In a field, here Reject's reason in its layer, d is typed.
    await userEvent.click(canvas.getByRole("button", { name: "Reject" }));
    const reason = await screen.findByRole("textbox", { name: "Reason" });
    await waitFor(() => expect(reason).toHaveFocus());
    await userEvent.keyboard("d");
    await expect(reason).toHaveValue("d");
    await expect(posted).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
};

/** Nothing waits on the reader, so neither the header nor a phone offers a decision. */
export const NoDecisionWhenNotWaiting: Story = {
  name: "No decision when not waiting",
  globals: wide,
  decorators: [withHeader],
  args: {
    detail: storyCase({
      evaluation: {
        headline: "Sentinel waiting on Sam Lee for Budget review.",
        waitingOnYou: [],
        actions: [],
      },
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /^Decide on/ })).toBeNull();
  },
};

/**
 * A decision the reader may make only for a delegator (2) is in the header and the palette too, as
 * My work lists it, and opens on "Decide for" the delegator.
 */
export const DecisionForADelegatorInHeader: Story = {
  name: "Decision for a delegator in the header and the palette",
  globals: wide,
  decorators: [withHeader, inPalette],
  beforeEach: commandApi(previews[1]),
  args: {
    detail: storyCase({
      evaluation: {
        waitingOnYou: [],
        actions: [
          {
            command: "decide",
            requirementId: "budget",
            outcomes: ["Approve", "Return", "Reject"],
            authority: "delegation",
            onBehalfOf: people.sam.id,
          },
        ],
      },
    }),
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("button", { name: "Decide on Budget review" })).toBeVisible();
    await openPalette(userEvent);
    await userEvent.click(await screen.findByRole("option", { name: "Decide on Budget review" }));
    await waitFor(() => expect(canvas.getByRole("button", { name: "Approve" })).toHaveFocus());
    await expect(canvas.getByText(/^Decide for/)).toHaveTextContent("Decide for Sam Lee");
    await expect(posted).toEqual([]);
  },
};

/**
 * A pool the reader may take (2): the palette offers Take first, with its key, which opens the
 * requirement with focus on Take and sends nothing; the header still leads with the decision,
 * which needs no Take.
 */
export const TakeFromThePalette: Story = {
  name: "Take from the command palette",
  globals: wide,
  decorators: [withHeader, inPalette],
  args: {
    detail: storyCase({
      evaluation: {
        actions: [
          {
            command: "decide",
            requirementId: "budget",
            outcomes: ["Approve", "Return", "Reject"],
            authority: "eligibility",
          },
          { command: "claim-assignment", requirementId: "budget", authority: "eligibility" },
        ],
      },
    }),
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("button", { name: "Decide on Budget review" })).toBeVisible();
    await openPalette(userEvent);
    const options = () => screen.getAllByRole("option").map((o) => o.textContent);
    await waitFor(() =>
      expect(options().slice(0, 2)).toEqual([
        "Assign Budget review to meI",
        "Decide on Budget review",
      ]),
    );
    await userEvent.click(screen.getByRole("option", { name: "Assign Budget review to me" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Assign to me" })).toHaveFocus());
    await expect(posted).toEqual([]);
  },
};

/**
 * On a phone the decision is a bar held at the bottom of the screen, a touch target tall, in place
 * of the header's button; it opens the requirement with focus on its first Outcome.
 */
export const DecisionBarOnAPhone: Story = {
  tags: ["touch"],
  name: "Decision bar on a phone",
  globals: phone,
  decorators: [withHeader],
  play: async ({ canvas, userEvent }) => {
    const [bar, ...others] = canvas.getAllByRole("button", { name: "Decide on Budget review" });
    await expect(others).toEqual([]);
    const box = (bar as HTMLElement).getBoundingClientRect();
    await expect(box.height).toBeGreaterThanOrEqual(44);
    await expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
    await expect(box.width).toBeGreaterThan(300);
    await userEvent.click(bar as HTMLElement);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Approve" })).toHaveFocus());
    await expect(canvas.queryByRole("button", { name: "Decide on Budget review" })).toBeNull();
  },
};

/**
 * A click on the reader's own requirement opens it with focus on its name, never on an Outcome, so
 * a press after the click decides nothing (daily walkthrough D-1), its decision shown below; D then
 * goes to the decision. A click on another opens it and leaves focus where the click put it.
 */
export const RowClickToTheName: Story = {
  name: "Row click to the name",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("link", { name: /^Budget review/ }));
    await waitFor(() =>
      expect(canvas.getByRole("heading", { level: 2, name: "Budget review" })).toHaveFocus(),
    );
    const approve = canvas.getByRole("button", { name: /^(Approve|Checking…)$/ });
    await expect(approve).toBeVisible();
    await expect(approve).not.toHaveFocus();
    await userEvent.keyboard("d");
    await waitFor(() => expect(approve).toHaveFocus());
    await userEvent.click(canvas.getByRole("link", { name: /^Approval/ }));
    await expect(await canvas.findByRole("heading", { level: 2, name: "Approval" })).toBeVisible();
    await expect(canvas.getByRole("link", { name: /^Approval/ })).toHaveFocus();
  },
};

/** A requirement open beside the list on a 13 inch laptop, its decision within reach. */
export const RequirementOpen: Story = {
  name: "Requirement open",
  parameters: { url: "/?requirement=budget" },
  globals: wide,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: /^Budget review/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(canvas.getByRole("heading", { level: 2, name: "Budget review" })).toBeVisible();
    for (const sentence of [
      "Sentinel why you may act on Budget review.",
      "Sentinel why Budget review applies.",
      "Sentinel Budget review was due yesterday.",
      "Sentinel file 1.",
      "Sentinel file 2.",
    ]) {
      await expect(canvas.getByText(sentence, { exact: true })).toBeVisible();
    }
    await expect(await canvas.findByText("Sentinel confirm Approve.")).toBeVisible();
    const approve = canvas.getByRole("button", { name: "Approve" });
    await expect(approve.getBoundingClientRect().bottom).toBeLessThan(800);
  },
};

/** At 390 px the requirement is a view of its own, in the emailed page's order. */
export const RequirementOpenOnAPhone: Story = {
  name: "Requirement open on a phone",
  parameters: { url: "/?requirement=budget" },
  globals: phone,
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("tab", { name: "Steps" })).toBeNull();
    await expect(canvas.getByText("Sentinel blocker one.")).not.toBeVisible();
    const order = [
      canvas.getByRole("heading", { level: 2, name: "Budget review" }),
      shown(canvas, "Sentinel Budget review explanation."),
      canvas.getByText("Sentinel why you may act on Budget review."),
      canvas.getByText("Laptop quote"),
      shown(canvas, "30,000.00 USD"),
      canvas.getByRole("button", { name: /^(Approve|Checking…)$/ }),
    ];
    for (const [index, element] of order.slice(1).entries()) {
      await expect(
        (order[index] as HTMLElement).compareDocumentPosition(element) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  },
};

/**
 * The command palette offers the case: the decision waiting on the reader, found by its Outcomes'
 * names, and the tabs; then the requirements and the documents, each group under its own name and
 * a document by its file line. A requirement opens with focus on its name, and the decision is
 * reached with focus on its first control. A document opened from the palette is not offered
 * again, and closed from it, focus lands on the page's content, never its body.
 */
export const FromThePalette: Story = {
  name: "From the command palette",
  globals: wide,
  decorators: [inPalette],
  beforeEach: () => withFiles(),
  play: async ({ userEvent }) => {
    const options = paletteOptions;
    const field = () => screen.getByRole("combobox", { name: "Search or go to" });
    await openPalette(userEvent);
    await screen.findByRole("combobox", { name: "Search or go to" });
    await expect(options()).toEqual([
      "Decide on Budget review",
      "Show evidence",
      "Show pages",
      "Show context",
      "Show history",
      "Open Quote",
      "Open Budget review",
      "Open Legal review",
      "Open Approval",
      "Open Laptop quoteSentinel file 1.",
      "Open Why we need laptopsSentinel file 2.",
      "Inbox",
      "My work",
      "Profile",
      "Preferences",
      "Notifications",
      "Webhooks",
      "Connected accounts",
      "Connected clients",
      "Add webhook",
      "Sign out",
    ]);
    // Once the palette has grown in.
    await waitFor(() => expect(screen.getByRole("group", { name: "Steps" })).toBeVisible());
    await expect(screen.getByRole("group", { name: "Documents" })).toBeVisible();
    await userEvent.keyboard("approve");
    await waitFor(() => expect(options()[0]).toBe("Decide on Budget review"));
    await userEvent.clear(field());
    await userEvent.keyboard("file");
    await waitFor(() => expect(options()).toContain("Open Why we need laptopsSentinel file 2."));
    await userEvent.clear(field());
    await userEvent.keyboard("open legal");
    await waitFor(() => expect(options()[0]).toBe("Open Legal review"));
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2, name: "Legal review" })).toHaveFocus(),
    );

    await openPalette(userEvent);
    await userEvent.click(await screen.findByRole("option", { name: "Decide on Budget review" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve" })).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Approve" })).toBeNull());

    (document.activeElement as HTMLElement | null)?.blur();
    await openPalette(userEvent);
    await userEvent.keyboard("laptop quote");
    await waitFor(() => expect(options()[0]).toBe("Open Laptop quoteSentinel file 1."));
    await userEvent.keyboard("{Enter}");
    // The viewer's own load (its code, PDFium's start, the file) is waited for as every story
    // that opens a PDF waits for it, not within the default five seconds.
    await drawn("Laptop quote");
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2, name: "Laptop quote" })).toHaveFocus(),
    );
    await openPalette(userEvent);
    await screen.findByRole("combobox", { name: "Search or go to" });
    await expect(options()).not.toContain("Open Laptop quoteSentinel file 1.");
    await userEvent.keyboard("close");
    await waitFor(() => expect(options()[0]).toBe("Close document"));
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Laptop quote" })).toBeNull());
    await waitFor(() => expect(document.getElementById("main")).toHaveFocus());
  },
};

/**
 * "Audit package" is found by the words a reader may type for it, opens History, puts focus on
 * Generate, and sends nothing.
 */
export const AuditPackageFromThePalette: Story = {
  name: "Audit package from the command palette",
  decorators: [inPalette],
  parameters: {
    queries: [
      ...caseQueries(),
      noPackages,
      generating,
      [historyKey, { pages: [{ items: [historyEntry()], next_cursor: null }], pageParams: [null] }],
    ],
  },
  beforeEach: () => {
    written.length = 0;
    return mockApi([
      previews,
      [
        /^(POST|PUT|PATCH|DELETE) /,
        (request) => {
          written.push(`${request.method} ${request.url}`);
          return json(500, failure("internal", "Sentinel nothing is written."));
        },
      ],
    ]);
  },
  play: async ({ userEvent }) => {
    const field = () => screen.getByRole("combobox", { name: "Search or go to" });
    await openPalette(userEvent);
    for (const word of ["audit", "generate", "report", "pdf", "hash"]) {
      await userEvent.clear(field());
      await userEvent.keyboard(word);
      await waitFor(() =>
        expect(screen.getByRole("option", { name: "Audit package" })).toBeVisible(),
      );
    }
    await userEvent.click(screen.getByRole("option", { name: "Audit package" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Generate audit package" })).toHaveFocus(),
    );
    await expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(written).toEqual([]);
  },
};

/**
 * A reader without the permission is offered "Audit package" once the case's list, as already
 * read, has packages, and it puts focus on the section's heading.
 */
export const AuditPackageFromThePaletteToRead: Story = {
  name: "Audit package from the command palette, to read",
  decorators: [inPalette],
  parameters: {
    queries: [
      ...caseQueries(),
      onePackage,
      [historyKey, { pages: [{ items: [historyEntry()], next_cursor: null }], pageParams: [null] }],
    ],
  },
  play: async ({ userEvent }) => {
    await openPalette(userEvent);
    await userEvent.click(await screen.findByRole("option", { name: "Audit package" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 3, name: "Audit package" })).toHaveFocus(),
    );
  },
};

/** A reader without the permission, on a case with no packages, is not offered "Audit package". */
export const NoAuditPackageInThePalette: Story = {
  name: "No audit package in the command palette",
  decorators: [inPalette],
  parameters: { queries: [...caseQueries(), noPackages] },
  play: async ({ userEvent }) => {
    await openPalette(userEvent);
    await userEvent.keyboard("audit");
    await waitFor(() => expect(screen.queryByRole("option", { name: "Audit package" })).toBeNull());
  },
};

/**
 * While a requirement's documents are missing, adding a file to it comes before deciding on it,
 * "attach" finds it, and it lands on the section's button.
 */
export const AddingAFileFromThePalette: Story = {
  name: "Adding a file from the palette",
  globals: wide,
  decorators: [inPalette],
  args: {
    detail: (() => {
      const d = storyCase({
        evaluation: {
          waitingOnYou: ["documents"],
          actions: [
            {
              command: "decide",
              requirementId: "documents",
              outcomes: ["Submit"],
              authority: "eligibility",
            },
            { command: "add-evidence", requirementId: "documents" },
          ],
        },
      });
      d.evaluation.requirements = d.evaluation.requirements.map((r) =>
        r.id === "documents"
          ? {
              ...r,
              kind: "submission",
              outcomes: [{ name: "Submit", effect: "satisfies", rationaleRequired: false }],
              evidence: {
                ...r.evidence,
                missing: ["Sentinel the justification is missing."],
                accepts: [
                  {
                    slug: "justification",
                    name: "Justification",
                    missing: true,
                    returned: false,
                    replaces: null,
                  },
                ],
              },
            }
          : r,
      );
      return d;
    })(),
  },
  play: async ({ userEvent }) => {
    const options = () => screen.getAllByRole("option").map((o) => o.textContent);
    await openPalette(userEvent);
    await screen.findByRole("combobox", { name: "Search or go to" });
    await expect(options().slice(0, 2)).toEqual(["Add a file to Quote", "Decide on Quote"]);
    await userEvent.keyboard("attach");
    await waitFor(() => expect(options()[0]).toBe("Add a file to Quote"));
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("button", { name: "Choose files" })).toHaveFocus());
  },
};

/** The story case with every route command offered to the reader on the budget review. */
const routable = storyCase({
  evaluation: {
    actions: [
      ...storyCase().evaluation.actions,
      ...["reassign", "waive-requirement", "reopen-requirement", "remove-requirement"].map(
        (command) => ({ command, requirementId: "budget" }),
      ),
      { command: "add-requirement" },
    ],
  },
});

/** The case menu's items, as its control opens it. */
const caseMenu = async (
  canvas: { getByRole: (role: string, options: { name: string }) => HTMLElement },
  userEvent: { click: (element: Element) => Promise<void> },
) => {
  await userEvent.click(canvas.getByRole("button", { name: "Case actions" }));
  return screen.findAllByRole("menuitem");
};

/** The case's header with its actions' control, above the story. */
const withCaseActions = (
  Story: () => ReactNode,
  { args }: { args: { detail: Parameters<typeof CaseActions>[0]["detail"] } },
) => (
  <>
    <header className="flex h-12 items-center justify-end border-b px-3">
      <CaseActions detail={args.detail} />
    </header>
    <Story />
  </>
);

/**
 * The case's commands sit behind one control in the page's header; Add step opens its form
 * at the end of the steps, with focus in its first field, and Cancel returns to the control.
 */
export const CaseActionsMenu: Story = {
  name: "Case actions",
  globals: wide,
  args: { detail: routable },
  parameters: { queries: [...meta.parameters.queries, definitionQueries[0]] },
  decorators: [withCaseActions],
  play: async ({ canvas, userEvent }) => {
    const items = await caseMenu(canvas, userEvent);
    const add = items.find((i) => i.textContent === "Add step");
    if (add) await userEvent.click(add);
    // A dialog over the page, its first field focused.
    const form = await screen.findByRole("dialog", { name: "Add step" });
    const name = within(form).getByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveFocus());
    await userEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add step" })).toBeNull());
    await waitFor(() => expect(canvas.getByRole("button", { name: "Case actions" })).toHaveFocus());
  },
};

/** The story case with Budget review asking no one, so no one can act on it. */
const noOneAbleCase = (actions: CaseDetail["evaluation"]["actions"], manages = true) => {
  const base = storyCase();
  const detail = storyCase({
    evaluation: {
      requirements: base.evaluation.requirements.map((r) =>
        r.id === "budget" ? { ...r, waitingOn: [], eligible: [], overdue: false } : r,
      ),
      headline: "Sentinel no one is currently able to act on Budget review.",
      blockers: ["Sentinel no one is currently able to act on Budget review."],
      waitingOnYou: [],
      actions,
    },
  });
  // The engine's stored verdict, with why for a reader who manages assignments.
  return {
    ...detail,
    no_one_able: [
      {
        requirement_id: "budget",
        reason: manages ? "Sentinel no one holds the Finance role." : null,
        who_may_fix:
          "Sentinel someone who manages assignments in Purchasing can reassign Budget review.",
      },
    ],
  };
};

/**
 * A case no one can act on names its way out beside the headline, as GitHub's blocked merge box
 * names its fix: to a reader who may reassign, why, then Reassign, which opens the reassign form.
 */
export const NoOneCanActForAManager: Story = {
  name: "No one can act, to a manager",
  args: { detail: noOneAbleCase([{ command: "reassign", requirementId: "budget" }]) },
  parameters: { queries: [...meta.parameters.queries, definitionQueries[0]] },
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByText("Sentinel no one is currently able to act on Budget review."),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel no one holds the Finance role.")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Reassign Budget review" }));
    // A popover on the requirement's "..." control.
    const reassign = await screen.findByRole("dialog", { name: "Reassign" });
    await waitFor(() => expect(reassign).toBeVisible());
  },
};

/** To a reader who may not reassign, the line says who may; there is nothing to press. */
export const NoOneCanActForARequester: Story = {
  name: "No one can act, to a requester",
  args: { detail: noOneAbleCase([{ command: "add-evidence" }], false) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(
        "Sentinel someone who manages assignments in Purchasing can reassign Budget review.",
      ),
    ).toBeVisible();
    await expect(canvas.queryByText("Sentinel no one holds the Finance role.")).toBeNull();
    await expect(canvas.queryByRole("button", { name: /^Reassign/ })).toBeNull();
  },
};

/** The address's `act=add` opens the dialog over the page; Escape closes it and the address forgets it. */
export const AddingFromTheAddress: Story = {
  name: "Adding from the address",
  globals: wide,
  args: { detail: routable },
  parameters: { url: "/?act=add", queries: [...meta.parameters.queries, definitionQueries[0]] },
  play: async ({ canvas, userEvent }) => {
    const form = await screen.findByRole("dialog", { name: "Add step" });
    await waitFor(() => expect(form).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add step" })).toBeNull());
    await expect(canvas.getByRole("tab", { name: "Steps" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  },
};

/** The routable case once a Security review is added, as the server answers it. */
const withSecurity = storyCase({
  case: { ...routable.case, version: routable.case.version + 1 },
  evaluation: {
    ...routable.evaluation,
    requirements: [
      ...routable.evaluation.requirements,
      requirement({
        id: "security-review",
        name: "Security review",
        origin: "added",
        explanation: "Sentinel Security review was added by you.",
      }),
    ],
  },
});

/**
 * Adding a requirement opens it with focus on its name and announces its explanation, from a
 * region that stays shown while the requirement covers the case's column.
 */
export const RequirementAdded: Story = {
  name: "Requirement added",
  render: () => <Cached />,
  parameters: {
    url: "/?act=add",
    queries: [
      ...meta.parameters.queries,
      definitionQueries[0],
      [keys.caseDetail(CASE_ID), routable],
    ],
  },
  beforeEach: commandApi(
    () => json(200, preview("Sentinel adding Security review.")),
    () => json(200, commandResult(withSecurity)),
  ),
  play: async ({ canvas, userEvent }) => {
    const form = await screen.findByRole("dialog", { name: "Add step" });
    await userEvent.type(within(form).getByRole("textbox", { name: "Name" }), "Security review");
    await userEvent.selectOptions(
      within(form).getByRole("combobox", { name: "Who is asked" }),
      "Finance",
    );
    await userEvent.type(within(form).getByRole("textbox", { name: "Reason" }), "Sentinel reason");
    await userEvent.click(within(form).getByRole("button", { name: "Add step" }));
    await waitFor(() =>
      expect(canvas.getByRole("heading", { level: 2, name: "Security review" })).toHaveFocus(),
    );
    const status = canvas
      .getAllByRole("status")
      .find((s) => s.textContent?.includes("Sentinel Security review was added by you."));
    await expect(status).toBeDefined();
    await expect(status?.checkVisibility()).toBe(true);
  },
};

/**
 * Each route command the engine offers is in the palette under the words a reader may type for
 * it; choosing one opens its form with focus in it.
 */
export const RouteCommandsFromThePalette: Story = {
  name: "Route commands from the palette",
  globals: wide,
  args: { detail: routable },
  decorators: [inPalette],
  play: async ({ userEvent }) => {
    const options = () => screen.getAllByRole("option").map((o) => o.textContent);
    await openPalette(userEvent);
    await expect(options().slice(0, 6)).toEqual([
      "Decide on Budget review",
      "Reassign Budget review",
      "Waive Budget review",
      "Reopen Budget review",
      "Remove Budget review",
      "Add step",
    ]);
    await userEvent.keyboard("excuse");
    await waitFor(() => expect(options()[0]).toBe("Waive Budget review"));
    await userEvent.keyboard("{Enter}");
    const form = await screen.findByRole("dialog", { name: "Waive" });
    await waitFor(() =>
      expect(within(form).getByRole("textbox", { name: "Reason" })).toHaveFocus(),
    );
  },
};

/** Enter opens a requirement and moves to its name; Escape closes it and returns to its row. */
export const Keyboard: Story = {
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    const row = canvas.getByRole("link", { name: /^Budget review/ });
    row.focus();
    await userEvent.keyboard("{Enter}");
    const heading = await canvas.findByRole("heading", { level: 2, name: "Budget review" });
    await waitFor(() => expect(heading).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.getByRole("link", { name: /^Budget review/ })).toHaveFocus());
  },
};

/** From the case's name, where the page lands, j and the arrows move through the requirements. */
export const JFromTheHeading: Story = {
  name: "J from the heading",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    canvas.getByRole("heading", { level: 1, name: "Laptops for the design team" }).focus();
    await userEvent.keyboard("j");
    const rows = [...document.querySelectorAll<HTMLElement>('a[id^="requirement-"]')];
    await expect(rows[0]).toHaveFocus();
    await expect(rows[0]).toHaveAttribute("data-active");
    await userEvent.keyboard("j");
    await expect(rows[1]).toHaveFocus();
  },
};

export const LinkToARequirementThatIsNotOnTheCase: Story = {
  name: "Link to a requirement that is not on the case",
  parameters: { url: "/?requirement=nothing" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 2, name: "Details" })).toBeVisible();
  },
};

/** The story case ended: what was open ended with it, and what was satisfied keeps its status. */
const ended = (state: "approved" | "rejected" | "closed", sentence: string) =>
  storyCase({
    case: {
      ...storyCase().case,
      final_state: state,
      ended_at: "2026-09-27T10:00:00.000Z",
    },
    evaluation: {
      requirements: storyCase().evaluation.requirements.map((r) =>
        r.status === "open" || r.status === "blocked"
          ? { ...r, status: "ended", overdue: false, dueSentence: null, waitingOn: [] }
          : r,
      ),
      stages: storyCase().evaluation.stages.map((s) => ({ ...s, status: "ended", open: [] })),
      ended: { state, at: "2026-09-27T10:00:00.000Z" },
      headline: null,
      blockers: [sentence],
      waitingOnYou: [],
      actions: [],
    },
  });

/** How it ended, said once, with the state beside the title. */
export const EndedAsApproved: Story = {
  name: "Ended as approved",
  args: { detail: ended("approved", "Sentinel this case ended as approved.") },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Sentinel this case ended as approved.")).toHaveLength(1);
    await expect(canvas.getAllByText("Approved", { selector: "[data-tone=success]" })).toHaveLength(
      2,
    );
    await expect(canvas.queryByRole("heading", { name: "Where it stands" })).toBeNull();
  },
};

export const EndedAsRejected: Story = {
  name: "Ended as rejected",
  args: { detail: ended("rejected", "Sentinel this case ended as rejected.") },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel this case ended as rejected.")).toBeVisible();
    // Each stage says its status to a screen reader after its name: Review and Decision ended.
    await expect(canvas.getAllByText(", Ended")).toHaveLength(2);
  },
};

export const EndedAsClosed: Story = {
  name: "Ended as closed",
  args: {
    detail: ended("closed", "Sentinel this case ended as closed."),
  },
  parameters: { url: "/?requirement=budget" },
  globals: wide,
  play: async ({ canvas }) => {
    await expect(shown(canvas, "Sentinel this case ended as closed.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Approve" })).toBeNull();
    const row = (name: RegExp) => within(canvas.getByRole("link", { name }));
    await expect(row(/^Budget review/).getByText("Ended", { exact: true })).toBeVisible();
    await expect(row(/^Approval/).getByText("Ended", { exact: true })).toBeVisible();
    await expect(row(/^Quote/).getByText("Satisfied", { exact: true })).toBeVisible();
  },
};

/** The story case offering the reader every command on the case, on version 1 of a process at 2. */
const caseLevel = storyCase({
  evaluation: {
    actions: [
      ...storyCase().evaluation.actions,
      { command: "add-requirement" },
      { command: "migrate-case" },
      { command: "close-case" },
    ],
  },
});
const onVersion2 = [
  processList(PROJECT_ID).queryKey,
  { items: [processListItem()], next_cursor: null },
] as const;
/** The case page reading the story case from the cache, as the route does, so an answer shows. */
const fromCache = {
  render: () => <Cached />,
  parameters: {
    queries: [...meta.parameters.queries, onVersion2, [keys.caseDetail(CASE_ID), caseLevel]],
  },
};
function Cached() {
  const { data } = useQuery({ ...caseOptions(PROJECT_ID, CASE_ID), enabled: false });
  return data ? <CaseView detail={data} /> : null;
}
const refused = (code: string, message: string) =>
  json(422, failure("refused", message, { refusal: { code, message } }));

/**
 * The case's menu holds Add step, Migrate to the process's newer version, and Close case,
 * last below a separator in the destructive colour.
 */
export const CaseActionsAll: Story = {
  name: "Case actions, all three",
  globals: wide,
  args: { detail: caseLevel },
  parameters: { queries: [...meta.parameters.queries, onVersion2] },
  decorators: [withCaseActions],
  play: async ({ canvas, userEvent }) => {
    const items = await caseMenu(canvas, userEvent);
    await expect(items.map((i) => i.textContent)).toEqual([
      "Add step",
      "Migrate to version 2",
      "Close case",
    ]);
    await expect(items[2]).toHaveAttribute("data-variant", "destructive");
    await expect(
      screen.getByRole("separator").compareDocumentPosition(items[2] as HTMLElement) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("menuitem", { name: "Close case" }));
    // A dialog over the page, its reason focused.
    await closeCaseOpened();
    // The details name the version the case runs under.
    await expect(canvas.getByText("Version", { selector: "dt" }).nextSibling).toHaveTextContent(
      "Version 1",
    );
  },
};

/** Close case's dialog, open with focus on its reason. */
async function closeCaseOpened() {
  const form = await screen.findByRole("dialog", { name: "Close case" });
  await waitFor(() => expect(within(form).getByRole("textbox", { name: "Reason" })).toHaveFocus());
}

/** Presses `act`: its dialog closes and focus goes to the case's name. */
async function appliedToTheName(
  canvas: ReturnType<typeof within>,
  userEvent: Parameters<NonNullable<Story["play"]>>[0]["userEvent"],
  act: HTMLElement,
  name: string,
) {
  await userEvent.click(act);
  await waitFor(() =>
    expect(
      canvas.getByRole("heading", { level: 1, name: "Laptops for the design team" }),
    ).toHaveFocus(),
  );
  await expect(screen.queryByRole("dialog", { name })).toBeNull();
}

/** A case already on the current version: no Migrate, though the actions carry it. */
export const CaseActionsOnCurrent: Story = {
  ...CaseActionsAll,
  name: "Case actions on the current version",
  args: { detail: { ...caseLevel, process_version_number: 2 } },
  play: async ({ canvas, userEvent }) => {
    const items = await caseMenu(canvas, userEvent);
    await expect(items.map((i) => i.textContent)).toEqual(["Add step", "Close case"]);
  },
};

/** "version" finds Migrate and "end" finds Close case; each opens its form and sends nothing. */
export const CaseCommandsFromThePalette: Story = {
  name: "Case commands from the palette",
  args: { detail: caseLevel },
  parameters: { queries: [...meta.parameters.queries, onVersion2] },
  decorators: [inPalette],
  beforeEach: commandApi(
    () => json(200, preview("Sentinel moving Case 12 to version 2.")),
    () => json(500, failure("internal", "Sentinel nothing is sent.")),
  ),
  play: async ({ userEvent }) => {
    const options = () => screen.getAllByRole("option").map((o) => o.textContent);
    await openPalette(userEvent);
    await userEvent.keyboard("version");
    await waitFor(() => expect(options()[0]).toBe("Migrate to version 2"));
    await userEvent.clear(screen.getByRole("combobox", { name: "Search or go to" }));
    await userEvent.keyboard("end");
    await waitFor(() => expect(options()[0]).toBe("Close case"));
    await userEvent.keyboard("{Enter}");
    await closeCaseOpened();
    await expect(sent).toEqual([]);
  },
};

/**
 * Migrate asks for its confirmation as it opens, with focus on its act, and what it introduces that
 * no one can act on stands apart; once applied the form closes, what changed is announced, and
 * focus goes to the case's name.
 */
export const MigrateOpen: Story = {
  name: "Migrate open",
  ...fromCache,
  globals: wide,
  parameters: { ...fromCache.parameters, url: "/?act=migrate" },
  beforeEach: commandApi(
    () =>
      json(
        200,
        preview("Sentinel moving Case 12 to version 2.", [], ["Sentinel no one can act on it."]),
      ),
    () => {
      const result = commandResult(storyCase({ process_version_number: 2 }));
      return json(200, {
        ...result,
        difference: { ...result.difference, sentences: ["Sentinel Security review was added."] },
      });
    },
  ),
  play: async ({ canvas, userEvent }) => {
    const form = await screen.findByRole("dialog", { name: "Migrate to version 2" });
    await expect(within(form).queryByRole("textbox", { name: "Reason" })).toBeNull();
    const act = within(form).getByRole("button", { name: "Migrate to version 2" });
    await waitFor(() =>
      expect(act).toHaveAccessibleDescription(
        "Sentinel moving Case 12 to version 2. Sentinel no one can act on it.",
      ),
    );
    await expect(within(form).getByRole("note")).toHaveTextContent(
      "Sentinel no one can act on it.",
    );
    await expect(sent[0]).toMatchObject({
      process_version_id: processListItem().current_version_id,
    });
    await appliedToTheName(canvas, userEvent, act, "Migrate to version 2");
    await expect(
      canvas.getAllByRole("status").find((s) => s.textContent?.includes("Security review")),
    ).toHaveTextContent("Sentinel Security review was added.");
    await expect(canvas.getByText("Version", { selector: "dt" }).nextSibling).toHaveTextContent(
      "Version 2",
    );
  },
};

/** Another case of another process, whose newest version is 3: the case Migrate moves to next. */
const OTHER_PROCESS = "0190a000-0000-7000-8000-0000000000bc";
const otherCase = {
  ...caseLevel,
  case: {
    ...caseLevel.case,
    id: "0190a000-0000-7000-8000-00000000c0b2",
    number: 13,
    process_id: OTHER_PROCESS,
  },
};

/** Migrate held open while the page moves from one case to the next, as j or the palette does. */
function MigrateAcrossCases() {
  const [detail, setDetail] = useState<CaseDetail>(caseLevel);
  return (
    <>
      <button type="button" onClick={() => setDetail(otherCase)}>
        Next case
      </button>
      <CaseCommand detail={detail} act="migrate" onAnnounce={() => {}} />
    </>
  );
}

/**
 * A case's Migrate is read from the case shown: moved to the next case with the form held, it
 * offers and sends that case's process's newest version, never the last case's (review M1, a
 * decision sent with the wrong data). Fails with the form's version frozen at its first case.
 */
export const MigrateOnTheNextCase: Story = {
  name: "Migrate on the next case",
  globals: wide,
  render: () => <MigrateAcrossCases />,
  parameters: {
    queries: [
      ...meta.parameters.queries,
      [
        processList(PROJECT_ID).queryKey,
        {
          items: [
            processListItem(),
            processListItem({
              id: OTHER_PROCESS,
              name: "Grant request",
              current_version_id: versionId(3),
              current_version_number: 3,
            }),
          ],
          next_cursor: null,
        },
      ],
    ],
  },
  beforeEach: commandApi(
    () => json(200, preview("Sentinel moving the case.")),
    () => json(200, commandResult(otherCase)),
  ),
  play: async ({ canvas, userEvent }) => {
    await screen.findByRole("dialog", { name: "Migrate to version 2" });
    // The page under the dialog is inert, as j or the palette moves it from outside.
    canvas.getByRole("button", { name: "Next case", hidden: true }).click();
    const form = await screen.findByRole("dialog", { name: "Migrate to version 3" });
    const act = within(form).getByRole("button", { name: "Migrate to version 3" });
    await waitFor(() => expect(act).toHaveAccessibleDescription("Sentinel moving the case."));
    await userEvent.click(act);
    await waitFor(() => expect(posted.length).toBeGreaterThan(0));
    await expect(posted.at(-1)).toMatchObject({ process_version_id: versionId(3) });
  },
};

/** A case already on the version: the engine's refusal is the confirmation's line, said once. */
export const MigrateNotNewer: Story = {
  name: "Migrate not newer",
  ...fromCache,
  parameters: { ...fromCache.parameters, url: "/?act=migrate" },
  beforeEach: commandApi(
    () => refused("not-newer", "Sentinel this case already runs under version 2 or later."),
    () => refused("not-newer", "Sentinel this case already runs under version 2 or later."),
  ),
  play: async ({ userEvent }) => {
    const act = await screen.findByRole("button", { name: "Migrate to version 2" });
    await waitFor(() =>
      expect(act).toHaveAccessibleDescription(
        "Sentinel this case already runs under version 2 or later.",
      ),
    );
    await userEvent.click(act);
    await waitFor(() => expect(sent).toHaveLength(2));
    await expect(
      screen.getAllByText("Sentinel this case already runs under version 2 or later."),
    ).toHaveLength(1);
  },
};

/**
 * Close case takes a reason and confirms on intent; once applied, focus goes to the case's name
 * and where it stood says how it ended.
 */
export const CloseOpen: Story = {
  name: "Close open",
  ...fromCache,
  globals: wide,
  parameters: { ...fromCache.parameters, url: "/?act=close" },
  beforeEach: commandApi(
    () =>
      json(200, preview("Sentinel closing Case 12 ends it as closed. Reason: No longer needed.")),
    () =>
      json(
        200,
        commandResult({
          ...ended("closed", "Sentinel this case ended as closed."),
          case: { ...ended("closed", "").case, version: 8 },
        }),
      ),
  ),
  play: async ({ canvas, userEvent }) => {
    const act = await screen.findByRole("button", { name: "Close case" });
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), "No longer needed");
    await expect(sent).toEqual([]);
    await userEvent.hover(act);
    await waitFor(() =>
      expect(act).toHaveAccessibleDescription(
        "Sentinel closing Case 12 ends it as closed. Reason: No longer needed.",
      ),
    );
    await appliedToTheName(canvas, userEvent, act, "Close case");
    await expect(
      canvas.getByText("Sentinel this case ended as closed.", { selector: "p:not(.sr-only *)" }),
    ).toBeVisible();
    await expect(sent.at(-1)).toMatchObject({ reason: "No longer needed" });
    await expect(sent.at(-1)).not.toHaveProperty("expected_version");
  },
};

/** An ended case offering its reopening, read from the cache as the route reads it. */
const reopenable = (() => {
  const detail = ended("approved", "Sentinel this case ended as approved.");
  return { ...detail, evaluation: { ...detail.evaluation, actions: [{ command: "reopen-case" }] } };
})();

/** An ended case's menu holds Reopen case alone, not in the destructive colour. */
export const CaseActionsEnded: Story = {
  ...CaseActionsAll,
  name: "Case actions on an ended case",
  args: { detail: reopenable },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Case actions" }));
    const items = await screen.findAllByRole("menuitem");
    await expect(items.map((i) => i.textContent)).toEqual(["Reopen case"]);
    await expect(items[0]).not.toHaveAttribute("data-variant", "destructive");
  },
};

/**
 * Reopen case takes a reason and confirms on intent; once applied, focus goes to the case's name
 * and the case stands active again.
 */
export const ReopenOpen: Story = {
  name: "Reopen open",
  render: () => <Cached />,
  globals: wide,
  parameters: {
    queries: [...meta.parameters.queries, onVersion2, [keys.caseDetail(CASE_ID), reopenable]],
    url: "/?act=reopen-case",
  },
  beforeEach: commandApi(
    () => json(200, preview("Sentinel reopening Case 12 returns it to active. Reason: New facts.")),
    () => json(200, commandResult(storyCase())),
  ),
  play: async ({ canvas, userEvent }) => {
    const act = await screen.findByRole("button", { name: "Reopen case" });
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), "New facts");
    await userEvent.hover(act);
    await waitFor(() =>
      expect(act).toHaveAccessibleDescription(
        "Sentinel reopening Case 12 returns it to active. Reason: New facts.",
      ),
    );
    await appliedToTheName(canvas, userEvent, act, "Reopen case");
    await expect(sent.at(-1)).toMatchObject({ reason: "New facts" });
  },
};

/** Another command opened a requirement first: the engine's refusal shows under the act, the reason kept. */
export const CloseBlocked: Story = {
  name: "Close blocked",
  ...fromCache,
  parameters: { ...fromCache.parameters, url: "/?act=close" },
  beforeEach: commandApi(
    () => json(200, preview("Sentinel closing Case 12 ends it as closed. Reason: Done.")),
    () => refused("close-blocked", "Sentinel Security review was added and is still open."),
  ),
  play: async ({ userEvent }) => {
    const act = await screen.findByRole("button", { name: "Close case" });
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), "Done");
    await userEvent.hover(act);
    await waitFor(() => expect(act).not.toHaveAccessibleDescription(""));
    await userEvent.click(act);
    const alert = await screen.findByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel Security review was added and is still open.");
    await expect(alert).not.toHaveTextContent("Reference");
    await expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("Done");
  },
};

/** The requester, after a return: what was asked, by whom, and why, and the submission to make. */
export const ReturnedToTheRequester: Story = {
  name: "Returned to the requester",
  parameters: { queries: caseQueries(people.riley), url: "/?requirement=documents" },
  args: {
    detail: storyCase({
      evaluation: {
        headline: "Sentinel waiting on you for Quote.",
        waitingOnYou: ["documents"],
        requirements: [
          requirement({
            id: "documents",
            name: "Quote",
            kind: "submission",
            // The engine's explanation carries what is missing.
            explanation:
              "Sentinel Ada Approver returned it: the quote has expired. Sentinel a quote dated this month.",
            whyYouMayAct: "Sentinel you started this case.",
            waitingOn: [people.riley.id],
            evidence: {
              needs: [],
              missing: ["Sentinel a quote dated this month."],
              stale: [],
              superseded: [],
              accepts: [],
            },
            outcomes: [{ name: "Submit", effect: "satisfies", rationaleRequired: false }],
            reasonHelp: "Sentinel optional.",
          }),
        ],
        actions: [{ command: "decide", requirementId: "documents", outcomes: ["Submit"] }],
      },
    }),
  },
  globals: wide,
  play: async ({ canvas }) => {
    const panel = within(canvas.getByRole("region", { name: "Quote" }));
    for (const sentence of [
      "Sentinel Ada Approver returned it: the quote has expired. Sentinel a quote dated this month.",
      "Sentinel you started this case.",
    ]) {
      await expect(panel.getByText(sentence, { exact: true })).toBeVisible();
    }
    await expect(panel.getByRole("button", { name: "Submit" })).toBeVisible();
  },
};

/**
 * A decision to reconfirm against what changed: amber, with its one press, which announces the
 * requirement's explanation and moves focus to its name, as a decision does.
 */
export const NeedsReconfirmation: Story = {
  name: "Needs reconfirmation",
  parameters: { url: "/?requirement=budget" },
  beforeEach: () =>
    mockApi([previews, [/POST .*\/reconfirm$/, () => json(200, commandResult(storyCase()))]]),
  args: {
    detail: (() => {
      const base = storyCase();
      return storyCase({
        decisions: [decision()],
        evaluation: {
          requirements: base.evaluation.requirements.map((r) =>
            r.id === "budget"
              ? {
                  ...r,
                  status: "needs_reconfirmation" as const,
                  overdue: false,
                  dueSentence: null,
                  needsReconfirmation: [
                    {
                      decision: {
                        id: "0190a000-0000-7000-8000-000000000d01",
                        actorId: people.ada.id,
                        deciderId: people.ada.id,
                        outcome: "Approve",
                        at: "2026-09-26T14:05:00.000Z",
                      },
                      trigger: "Sentinel the quote changed after this decision.",
                    },
                  ],
                }
              : r,
          ),
          actions: [
            {
              command: "reconfirm",
              requirementId: "budget",
              decisionId: "0190a000-0000-7000-8000-000000000d01",
            },
          ],
        },
      });
    })(),
  },
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Sentinel the quote changed after this decision.")).toBeVisible();
    await expect(await canvas.findByText("Sentinel confirm reconfirm.")).toBeVisible();
    await expect(
      canvas.getByText("Sentinel procurement policy, section 4.2, version 3."),
    ).toBeVisible();
    await expect(canvas.getAllByText("Needs reconfirmation")[0]).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Reconfirm" }));
    const said = requirementOf(storyCase(), "budget").explanation;
    await waitFor(() =>
      expect(canvas.getAllByRole("status").map((s) => s.textContent)).toContain(said),
    );
    await waitFor(() => expect(document.getElementById("requirement-heading")).toHaveFocus());
  },
};

/** The reader may not decide: the engine's reason stands where the decision would. */
export const ReaderBarred: Story = {
  name: "The reader may not decide",
  parameters: { url: "/?requirement=budget" },
  args: {
    detail: storyCase({
      evaluation: {
        waitingOnYou: [],
        headline: "Sentinel waiting on Sam Lee for Budget review.",
        requirements: [
          requirementOf(storyCase(), "budget", {
            waitingOn: [people.sam.id],
            eligible: [people.sam.id],
            barred: [{ actorId: people.ada.id, reason: "Sentinel you started this case." }],
          }),
        ],
        actions: [],
      },
    }),
  },
  globals: wide,
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel you started this case.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Approve" })).toBeNull();
  },
};

const longValue =
  "A value long enough to wrap across several lines of the heading without pushing anything off the side of the page";

/** Ten facts, long values: four in the heading, the rest in the record's details. */
export const TenFactsWithLongValues: Story = {
  name: "Ten facts with long values",
  globals: wide,
  args: {
    detail: storyCase({
      facts: Array.from({ length: 10 }, (_, n) => ({
        slug: `fact-${n}`,
        label: `Fact ${n + 1}`,
        text: `${longValue} ${n + 1}.`,
      })),
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(`${longValue} 1.`)).toBeVisible();
    await expect(canvas.getByText(`${longValue} 10.`)).toBeVisible();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1280);
  },
};

/** A title as long as a record's name gets fits a phone. */
export const LongTitle: Story = {
  name: "Long title",
  globals: phone,
  args: {
    detail: storyCase({
      title:
        "Replacement laptops, docking stations, and monitors for the design and research teams",
    }),
  },
  play: async () => {
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

export const EvidenceTab: Story = {
  name: "Evidence",
  parameters: { url: "/?tab=evidence" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { name: /Evidence/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(canvas.getByText("Why we need laptops")).toBeVisible();
  },
};

const hidden = evidence(9, { document_id: null, document_name: null, file_text: null });

/** An address naming an item the reader cannot see opens nothing, and its name is plain text. */
export const LinkToAHiddenItem: Story = {
  name: "Link to an item the reader cannot see",
  parameters: { url: `/?tab=evidence&file=${hidden.id}` },
  args: { detail: { ...storyCase(), evidence: [...storyCase().evidence, hidden] } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("A document you cannot see")).toBeVisible();
    await expect(canvas.queryByRole("link", { name: "A document you cannot see" })).toBeNull();
    // No document opened: the list names each of its downloads, and the viewer's plain Download
    // is absent.
    await expect(canvas.queryByRole("button", { name: "Download" })).toBeNull();
  },
};

const intakeId = "0190a000-0000-7000-8000-000000009001";
const intake = evidence(8, {
  kind: "form_response",
  document_version_id: null,
  form_response_id: intakeId,
  document_id: null,
  document_name: null,
  document_type_slug: null,
  document_type_name: null,
  version_number: null,
  current_version_id: null,
  version_status: null,
  content_type: null,
  size_bytes: null,
  original_name: null,
  has_text: null,
  form_id: "0190a000-0000-7000-8000-000000009000",
  form_name: "Purchase request",
  file_text: null,
});
const withIntake = (() => {
  const base = storyCase();
  return {
    ...base,
    case: { ...base.case, intake_form_response_id: intakeId },
    evidence: [intake, ...base.evidence],
    decision_evidence_ids: [intake.id, ...base.decision_evidence_ids],
  };
})();

/**
 * The case's intake form response is not among a requirement's evidence, since its answers are the
 * case's facts, as the emailed page leaves it out.
 */
export const IntakeLeftOutOfARequirement: Story = {
  name: "Intake form response left out of a requirement",
  parameters: { url: "/?requirement=budget" },
  args: { detail: withIntake },
  globals: wide,
  play: async ({ canvas }) => {
    const cited = within(canvas.getByRole("region", { name: "Evidence" }));
    await expect(cited.getByRole("link", { name: "Laptop quote" })).toBeVisible();
    await expect(cited.queryByText("Purchase request")).toBeNull();
  },
};

/** In the Evidence tab the intake form response is an item like the others, with its kind. */
export const IntakeInTheEvidenceTab: Story = {
  name: "Intake form response in the evidence tab",
  parameters: { url: "/?tab=evidence" },
  args: { detail: withIntake },
  play: async ({ canvas }) => {
    const name = within(canvas.getByRole("tabpanel")).getByText("Purchase request");
    await expect(name).toBeVisible();
    await expect(name.closest("li")).toHaveTextContent(/Form response/);
  },
};

const [quote, justification] = storyCase().evidence as [EvidenceItem, EvidenceItem];
const second = evidence(3, { document_name: "Second quote", requirement_id: "documents" });
const threeFiles = storyCase({
  evidence: [quote, second, justification],
  decision_evidence_ids: [quote.id, second.id, justification.id],
});

/** Each read of a version answers a link of its own, which answers once, as a lapsing link would. */
function files() {
  let reads = 0;
  const used = new Set<string>();
  mockApi([
    previews,
    [/GET .*\/renditions\/text/, () => textRendition("Sentinel text of the file.")],
    [/GET .*\/document-versions\//, () => documentVersion(quote, `/storage/${++reads}`)],
    [
      /GET \/storage\//,
      (request) => {
        const path = new URL(request.url).pathname;
        if (used.has(path)) return new Response("", { status: 403 });
        used.add(path);
        return quotePdf();
      },
    ],
  ]);
  return { reads: () => reads };
}
let reading: ReturnType<typeof files>;
/** The writes a story sent, which the palette must not. */
const written: string[] = [];

const withFiles = () => {
  reading = files();
};

const region = (name: string) => screen.findByRole("region", { name });
const drawn = async (name: string) => {
  const page = await within(await region(name)).findByRole(
    "img",
    { name: "Page 1" },
    { timeout: 30_000 },
  );
  await waitFor(
    () => expect(page.querySelector("img")?.getBoundingClientRect().width).toBeGreaterThan(100),
    { timeout: 30_000 },
  );
};
/** The one element showing `text`, of those the page holds hidden at this width. */
const shown = (canvas: { getAllByText: (text: string) => HTMLElement[] }, text: string) => {
  const visible = canvas.getAllByText(text).filter((element) => element.checkVisibility());
  expect(visible).toHaveLength(1);
  return visible[0] as HTMLElement;
};

/**
 * From 1280 px the document takes the case's main column under a strip that keeps the case in
 * view, and the decision stays beside it; the document's row in the evidence is marked open.
 */
export const DocumentBesideTheDecision: Story = {
  name: "Document beside the decision",
  parameters: { url: `/?requirement=budget&file=${quote.id}` },
  globals: wide,
  beforeEach: withFiles,
  play: async ({ canvas, userEvent }) => {
    await drawn("Laptop quote");
    await expect(
      canvas.getByRole("heading", { level: 1, name: "Laptops for the design team" }),
    ).toBeVisible();
    await expect(shown(canvas, "Case 12")).toBeVisible();
    await expect(shown(canvas, "30,000.00 USD")).toBeVisible();
    await expect(canvas.queryByRole("tab", { name: "Steps" })).toBeNull();
    const approve = canvas.getByRole("button", { name: "Approve" });
    await expect(approve.getBoundingClientRect().bottom).toBeLessThan(800);
    await expect(canvas.queryByRole("button", { name: "Decide on Budget review" })).toBeNull();
    await expect(document.querySelector('[role="dialog"], [aria-modal]')).toBeNull();
    const open = canvas.getByRole("link", { name: "Laptop quote" });
    await expect(open).toHaveAttribute("aria-current", "page");
    // Its row is marked.
    const row = open.closest("li") as HTMLElement;
    await expect(getComputedStyle(row).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    await expect(canvas.getByRole("link", { name: "Why we need laptops" })).not.toHaveAttribute(
      "aria-current",
    );

    // Escape in the requirement, whose row the document hides, puts focus on the document's name.
    canvas.getByRole("heading", { level: 2, name: "Budget review" }).focus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(canvas.getByRole("heading", { level: 2, name: "Laptop quote" })).toHaveFocus(),
    );
  },
};

/**
 * In one column the document takes the page, with the requirement hidden but kept, and one press
 * returns to the decision.
 */
export const DocumentOnATablet: Story = {
  name: "Document on a tablet",
  parameters: { url: `/?requirement=budget&file=${quote.id}` },
  globals: { viewport: { value: "tablet" } },
  // The case beside the app's sidebar on a tablet has less than the 64rem its two columns need.
  decorators: [
    (Story) => (
      <div className="flex h-dvh w-3xl flex-col">
        <Story />
      </div>
    ),
  ],
  beforeEach: withFiles,
  play: async ({ canvas, userEvent }) => {
    await drawn("Laptop quote");
    await expect(shown(canvas, "30,000.00 USD")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Approve" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Decide on Budget review" }));
    await waitFor(() => expect(canvas.getByRole("button", { name: "Approve" })).toHaveFocus());
    await expect(canvas.queryByRole("region", { name: "Laptop quote" })).toBeNull();
  },
};

/**
 * On a phone the document covers the page, which is inert and still behind it, and closing it
 * gives the page back with focus on the name that opened it.
 */
export const DocumentOnAPhone: Story = {
  name: "Document on a phone",
  parameters: { url: "/?tab=evidence" },
  globals: phone,
  beforeEach: withFiles,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("link", { name: "Laptop quote" }));
    const viewer = await region("Laptop quote");
    await expect(within(viewer).getByRole("heading", { name: "Laptop quote" })).toHaveFocus();
    const tab = canvas.getByText("Why we need laptops");
    await waitFor(() => expect(tab.closest("[inert]")).not.toBeNull());
    await expect(tab).toBeVisible();
    await expect(document.documentElement.style.overflow).toBe("hidden");
    await userEvent.click(within(viewer).getByRole("link", { name: "Close" }));
    await waitFor(() => expect(canvas.getByRole("link", { name: "Laptop quote" })).toHaveFocus());
    await expect(tab.closest("[inert]")).toBeNull();
    await expect(document.documentElement.style.overflow).toBe("");
  },
};

/**
 * Previous and next, and J and K, move through the evidence a decision cites; each item opens
 * afresh, on its pages. Closed, focus goes to the name of the document shown last.
 */
export const MovingBetweenItems: Story = {
  name: "Moving between items",
  parameters: { url: "/?tab=evidence" },
  args: { detail: threeFiles },
  globals: wide,
  beforeEach: withFiles,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("link", { name: "Laptop quote" }));
    const first = within(await region("Laptop quote"));
    await expect(first.getByRole("button", { name: "Previous document" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.click(first.getByRole("tab", { name: "Text" }));
    await userEvent.keyboard("j");
    const next = within(await region("Second quote"));
    await expect(next.getByRole("heading", { name: "Second quote" })).toHaveFocus();
    await expect(next.getByRole("tab", { name: "Pages" })).toHaveAttribute("aria-selected", "true");
    await drawn("Second quote");
    await userEvent.click(next.getByRole("button", { name: "Next document" }));
    const last = within(await region("Why we need laptops"));
    await expect(last.getByRole("button", { name: "Next document" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.keyboard("k");
    await region("Second quote");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.getByRole("link", { name: "Second quote" })).toHaveFocus());
  },
};

/** With a document open, j goes to the next document, not to the requirements behind it. */
export const DocumentKeepsJ: Story = {
  name: "Document keeps J",
  parameters: { url: `/?requirement=budget&file=${quote.id}` },
  args: { detail: threeFiles },
  globals: wide,
  beforeEach: withFiles,
  play: async ({ canvasElement, userEvent }) => {
    const first = within(await region("Laptop quote"));
    first.getByRole("heading", { name: "Laptop quote" }).focus();
    await userEvent.keyboard("j");
    const next = within(await region("Second quote"));
    await expect(next.getByRole("heading", { name: "Second quote" })).toHaveFocus();
    await expect(canvasElement.querySelector("a[data-active]")).toBeNull();
  },
};

let engines = { workers: new Set<Worker>(), blobs: new Set<string>() };
const countWorkers = () => {
  const watched = watchEngines();
  engines = watched;
  withFiles();
  return watched.restore;
};

/**
 * One PDFium serves every opening, compiled once, and ends once the last document has closed and
 * its idle wait has passed: ten opened and closed start its workers once and leave none after,
 * and no blob URL held. Each opening reads the version's link again, so a link read before is
 * never reused.
 */
export const TenOpenings: Story = {
  name: "Ten openings leave no worker",
  parameters: { url: "/?tab=evidence" },
  globals: wide,
  beforeEach: countWorkers,
  play: async ({ canvas, userEvent }) => {
    let started = 0;
    for (let time = 0; time < 10; time++) {
      await userEvent.click(await canvas.findByRole("link", { name: "Laptop quote" }));
      await drawn("Laptop quote");
      await expect(reading.reads()).toBe(time + 1);
      // The workers of the first opening's engine, and no more for each opening after it.
      started ||= engines.workers.size;
      await expect(engines.workers.size).toBeGreaterThan(0);
      await expect(engines.workers.size).toBe(started);
      await expect(engines.blobs.size).toBeGreaterThan(0);
      await userEvent.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("region", { name: "Laptop quote" })).toBeNull(),
      );
    }
    await waitFor(() => expect(engines.workers.size).toBe(0));
    await waitFor(() => expect([...engines.blobs]).toEqual([]));
  },
};

export const HistoryTab: Story = {
  name: "History",
  parameters: {
    url: "/?tab=history",
    queries: [
      ...caseQueries(),
      [historyKey, { pages: [{ items: [historyEntry()], next_cursor: null }], pageParams: [null] }],
      onePackage,
    ],
  },
  play: async ({ canvas }) => {
    const panel = within(canvas.getByRole("tabpanel"));
    const entry = await panel.findByText("Sentinel Rowan Reviewer chose Approve on Budget review.");
    await expect(entry).toBeVisible();
    // The outline reads History, the entries, then the audit package at their foot, out of the way.
    await expect(panel.getAllByRole("heading").map((h) => `${h.tagName} ${h.textContent}`)).toEqual(
      ["H2 History", "H3 Entries", "H3 Audit package"],
    );
    const section = panel.getByRole("region", { name: "Audit package" });
    await expect(section.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_PRECEDING).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    );
  },
};

/** Two live comments, one a reply, and one deleted between them. */
const threeComments = [
  commentList({ case_id: CASE_ID }).queryKey,
  {
    items: [
      comment(1),
      comment(2, {
        body: null,
        deleted_at: "2026-09-26T16:00:00.000Z",
        deleted_by_actor_id: people.rowan.id,
      }),
      comment(3, { parent_comment_id: comment(1).id }),
    ],
    next_cursor: null,
  },
];

/**
 * The comments where the case opens, under its requirements, counted live (a deleted one is not),
 * with the field to leave one and the way to the full history; History carries no count.
 */
export const CommentsOnRequirements: Story = {
  name: "Comments on the requirements",
  parameters: {
    queries: [...caseQueries(), [keys.session(), commenter()], noPackages, threeComments],
  },
  play: async ({ canvas }) => {
    const panel = within(canvas.getByRole("tabpanel"));
    const comments = within(await panel.findByRole("region", { name: /^Comments/ }));
    await expect(comments.getByRole("heading", { level: 3 })).toHaveTextContent("Comments 2");
    await expect(await comments.findByText("Sentinel comment 3.")).toBeVisible();
    await expect(await comments.findByRole("textbox", { name: "Comment" })).toBeVisible();
    await expect(comments.getByRole("link", { name: "Show the full history" })).toBeVisible();
    await expect(canvas.getByRole("tab", { name: "History" })).toBeVisible();
  },
};

/** History holds the comments among the entries, and its tab no count. */
export const HistoryWithComments: Story = {
  name: "History with comments",
  parameters: {
    url: "/?tab=history",
    queries: [
      ...caseQueries(),
      [historyKey, { pages: [{ items: [historyEntry()], next_cursor: null }], pageParams: [null] }],
      noPackages,
      threeComments,
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { name: "History" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(await canvas.findByText("Sentinel comment 3.")).toBeVisible();
  },
};

/** The case as a reader who may comment reads it, with its history and no packages. */
const commenting = () => [
  ...caseQueries(),
  [keys.session(), commenter()],
  [historyKey, { pages: [{ items: [historyEntry()], next_cursor: null }], pageParams: [null] }],
  noPackages,
];

/** M puts focus in the comment field from anywhere on the case page, as on a record's page. */
export const CommentKey: Story = {
  name: "M to comment",
  parameters: { queries: commenting() },
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("link", { name: /^Budget review/ });
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("m");
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Comment" })).toHaveFocus());
  },
};

/** "Comment" from the palette puts focus in the new comment's field where the case opens. */
export const CommentFromThePalette: Story = {
  name: "Comment from the command palette",
  decorators: [inPalette],
  parameters: { queries: commenting() },
  play: async ({ userEvent }) => {
    await openPalette(userEvent);
    await userEvent.keyboard("discuss");
    await userEvent.click(await screen.findByRole("option", { name: "Comment" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Comment" })).toHaveFocus());
    await expect(screen.getByRole("tab", { name: "Steps" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  },
};

/**
 * Five packages at 1440 px, at the foot of the history: the latest shows and four fold behind one
 * control, and the history leads the tab, its first entry at its top.
 */
export const HistoryWithFivePackages: Story = {
  name: "History with five packages",
  globals: { viewport: { value: "desktop" } },
  parameters: {
    url: "/?tab=history",
    queries: [
      ...caseQueries(),
      [historyKey, { pages: [{ items: [historyEntry()], next_cursor: null }], pageParams: [null] }],
      packages(5),
      generating,
    ],
  },
  play: async ({ canvas }) => {
    const panel = canvas.getByRole("tabpanel");
    // Drawn at the history's foot once its comments have read too (main's eow-full change).
    const section = within(await within(panel).findByRole("region", { name: "Audit package" }));
    await expect(section.getAllByRole("listitem")).toHaveLength(1);
    await expect(section.getByRole("button", { name: "4 earlier packages" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    const entry = await within(panel).findByText(
      "Sentinel Rowan Reviewer chose Approve on Budget review.",
    );
    const top = panel.getBoundingClientRect().top;
    await expect(entry.getBoundingClientRect().top - top).toBeLessThan(100);
  },
};

export const NotFound: StoryObj = {
  name: "Not found",
  render: () => <CaseNotFound projectSlug="purchasing" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "Case not found" })).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Back to cases" })).toHaveAttribute(
      "href",
      expect.stringContaining("/projects/purchasing/cases"),
    );
  },
};

/**
 * Above the decision, a resolved thread is never left out in silence: "1 resolved thread", which
 * opens it in place (review S7).
 */
export const ResolvedThreadAboveTheDecision: Story = {
  name: "Resolved thread above the decision",
  parameters: {
    url: "/?requirement=budget",
    queries: [
      ...caseQueries(),
      [
        commentList({ case_id: CASE_ID }).queryKey,
        {
          items: [
            comment(1, {
              body: "Sentinel is this the only quote?",
              resolved_at: "2026-09-27T09:00:00.000Z",
              resolved_by_actor_id: people.ada.id,
            }),
            comment(2, { parent_comment_id: comment(1).id, body: "Sentinel yes." }),
          ],
          next_cursor: null,
          read_through: null,
        },
      ],
    ],
  },
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    const line = await canvas.findByRole("button", { name: "1 resolved thread" });
    await expect(line).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(line);
    await expect(await canvas.findByText("Sentinel is this the only quote?")).toBeVisible();
  },
};

/**
 * Who decides shows to a reader who does not decide too, under the requirement's explanation
 * (review S4).
 */
export const WhoDecidesToAReader: Story = {
  name: "Who decides, to a reader",
  parameters: { url: "/?requirement=budget" },
  globals: wide,
  args: {
    detail: storyCase({
      evaluation: {
        actions: [],
        requirements: storyCase().evaluation.requirements.map((r) =>
          r.id === "budget"
            ? { ...r, whoDecides: "Sentinel any one of Rowan Reviewer or Sam Lee can decide." }
            : r,
        ),
      },
    }),
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("Sentinel any one of Rowan Reviewer or Sam Lee can decide."),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Approve" })).toBeNull();
  },
};
