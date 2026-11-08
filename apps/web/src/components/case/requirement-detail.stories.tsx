import type { CaseDetail } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { notifyManager, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ComponentProps, useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import { caseDrafts, draftOptions } from "@/lib/act-drafts";
import { caseOptions } from "@/lib/case";
import { keys } from "@/lib/keys";
import { projectList } from "@/lib/tables";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  assignmentRow,
  CASE_ID,
  caseQueries,
  decideDraft,
  decision,
  evidence,
  mockApi,
  PROJECT_ID,
  page,
  people,
  previews,
  purchasing,
  recordId,
  requirementOf,
  settled,
  storyCase,
} from "@/testing/stories";
import { fakeUploads } from "@/testing/uploads";
import { nextTurn } from "./decide-control";
import { RequirementDetail } from "./requirement-detail";

const detail = storyCase();

const meta = {
  title: "Case/Requirement",
  component: RequirementDetail,
  parameters: { queries: caseQueries() },
  args: { detail, requirement: requirementOf(detail, "budget") },
  beforeEach: () => mockApi([previews]),
  decorators: [
    (Story) => (
      <div className="max-w-md p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RequirementDetail>;
export default meta;
type Story = StoryObj<typeof meta>;

const changed = evidence(3, {
  document_name: "Budget sheet",
  file_text: "Sentinel spreadsheet, 3.1 MB.",
  version_text: "Sentinel version 2, replaces version 1.",
  stale: "source_changed",
  stale_sentence: "Sentinel the budget changed at its source after it was added.",
});

/** An item that changed after it was added says so, in the engine's words. */
export const EvidenceChanged: Story = {
  name: "Evidence changed",
  args: {
    detail: storyCase({ evidence: [changed], decision_evidence_ids: [changed.id] }),
    requirement: requirementOf(detail, "budget", {
      // The engine's explanation carries what went stale.
      explanation: "Sentinel the budget changed after it was added to Budget review.",
      evidence: {
        needs: [],
        missing: [],
        stale: ["Sentinel the budget changed after it was added to Budget review."],
        superseded: ["Sentinel the old quote was replaced."],
        accepts: [],
      },
    }),
  },
  play: async ({ canvas }) => {
    for (const sentence of [
      "Sentinel spreadsheet, 3.1 MB.",
      "Sentinel version 2, replaces version 1.",
      "Sentinel the budget changed at its source after it was added.",
      "Sentinel the budget changed after it was added to Budget review.",
      "Sentinel the old quote was replaced.",
    ]) {
      await expect(canvas.getByText(sentence, { exact: true })).toBeVisible();
    }
  },
};

/** Each decision made in the engine's sentence, the reason, and the Policy versions it cited. */
export const DecisionsMade: Story = {
  name: "Decisions made",
  args: {
    detail: storyCase({
      decisions: [
        decision({
          id: "0190a000-0000-7000-8000-000000000d02",
          rationale: "Sentinel within the quarter's budget.",
          superseded_by_history_id: "0190a000-0000-7000-8000-000000000f09",
        }),
      ],
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel within the quarter's budget.")).toBeVisible();
    await expect(
      canvas.getByText("Sentinel Rowan Reviewer chose Approve on 26 September 2026.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      canvas.getByText("Sentinel procurement policy, section 4.2, version 3."),
    ).toBeVisible();
    await expect(canvas.getByText("Replaced")).toBeVisible();
  },
};

/**
 * Who decides, open above the conditions where the decision is made: the engine's rule and names,
 * then each person kept out with the engine's reason (CP-3).
 */
export const WhoDecides: Story = {
  name: "Who decides",
  args: {
    requirement: requirementOf(detail, "budget", {
      whoDecides: "Sentinel any one of you or Avery Admin can decide.",
      barred: [
        {
          actorId: "0190a000-0000-7000-8000-0000000000e2",
          reason: "Sentinel Riley Requester started this case.",
        },
      ],
    }),
  },
  play: async ({ canvas }) => {
    const rule = canvas.getByText("Sentinel any one of you or Avery Admin can decide.");
    await expect(rule).toBeVisible();
    await expect(canvas.getByText("Sentinel Riley Requester started this case.")).toBeVisible();
    // Above the decision, never folded away.
    const approve = await canvas.findByRole("button", { name: "Approve" });
    await expect(
      rule.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect(canvas.queryByRole("button", { name: "Who may decide" })).toBeNull();
  },
};

const DANA = "0190a000-0000-7000-8000-0000000000d1";
const withTask = storyCase({
  access_codes: [
    {
      actor_id: DANA,
      name: "Dana Reyes",
      state: "unset",
      set_by_name: null,
      set_at: null,
      waiting: true,
      may_set: true,
    },
  ],
});

/**
 * A task to set a participant's access code (wave 7): no decision to make, the code's field open,
 * filled, and focused, so Set code is the one press.
 */
export const AccessCodeTask: Story = {
  args: {
    detail: withTask,
    requirement: requirementOf(withTask, "budget", {
      name: "Set Dana Reyes's access code",
      kind: "acknowledgement",
      outcomes: [],
      completedBy: { setAccessCode: DANA },
      explanation: "Sentinel waiting on you.",
    }),
  },
  play: async ({ canvas }) => {
    // Set code's popover, open on arrival beside its button.
    const layer = within(await screen.findByRole("dialog", { name: /^Access code for / }));
    const field = layer.getByRole("textbox", { name: "Access code" });
    await waitFor(() => expect(field).toHaveFocus());
    await expect(canvas.queryByRole("button", { name: "Acknowledge" })).toBeNull();
    await expect(layer.getByRole("button", { name: "Set code" })).toBeEnabled();
  },
};

/** After a decision the new explanation is announced and focus moves to the requirement's name. */
export const AfterADecision: Story = {
  name: "After a decision",
  beforeEach: () =>
    mockApi([
      previews,
      [
        /POST .*\/decide$/,
        () => {
          const after = storyCase();
          after.evaluation.requirements = after.evaluation.requirements.map((r) =>
            r.id === "budget"
              ? { ...r, status: "satisfied", explanation: "Sentinel you approved it." }
              : r,
          );
          return json(200, commandResult(after));
        },
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByText("Sentinel confirm Approve.");
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    const heading = canvas.getByRole("heading", { level: 2, name: "Budget review" });
    await waitFor(() => expect(heading).toHaveFocus());
    await expect(canvas.getAllByRole("status").at(0)).toHaveTextContent(
      "Sentinel you approved it.",
    );
  },
};

/** Budget review and Approval both waiting on the reader, Approval's decision theirs too. */
const twoWaiting = storyCase({
  evaluation: {
    requirements: storyCase().evaluation.requirements.map((r) =>
      r.id === "approval" ? { ...r, status: "open" as const, waitingOn: [people.ada.id] } : r,
    ),
    waitingOnYou: ["budget", "approval"],
    actions: [
      ...storyCase().evaluation.actions,
      {
        command: "decide",
        requirementId: "approval",
        outcomes: ["Approve"],
        authority: "eligibility",
      },
    ],
  },
});

/** The answer to Approve on the budget review: decided, and Approval still waiting on the reader. */
function decidedBudget() {
  const after = structuredClone(twoWaiting);
  after.case.version += 1;
  after.evaluation.requirements = after.evaluation.requirements.map((r) =>
    r.id === "budget" ? { ...r, status: "satisfied" as const, waitingOn: [] } : r,
  );
  after.evaluation.waitingOnYou = ["approval"];
  after.evaluation.actions = after.evaluation.actions.filter(
    (a) => !(a.command === "decide" && a.requirementId === "budget"),
  );
  return commandResult(after);
}

/** The budget review as the case page shows it, from the cache, offering what waits next. */
function DecidingThenNext() {
  const navigate = useNavigate();
  const detail = useSuspenseQuery(caseOptions(PROJECT_ID, CASE_ID)).data;
  return (
    <RequirementDetail
      detail={detail}
      requirement={requirementOf(detail, "budget")}
      next={(evaluation) => nextTurn(evaluation, "budget", navigate)}
    />
  );
}

/**
 * After a decision on the case page, what else waits on the reader is one key away: "Next:" and
 * Approval, which D or a press opens with focus on its decision, as My work moves to its next row.
 */
export const NextAfterADecision: Story = {
  name: "Next after a decision",
  render: () => <DecidingThenNext />,
  parameters: { queries: [...caseQueries(), [keys.caseDetail(CASE_ID), twoWaiting]] },
  beforeEach: () => mockApi([previews, [/POST .*\/decide$/, () => json(200, decidedBudget())]]),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByText("Sentinel confirm Approve.");
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    const next = await canvas.findByRole("button", { name: "Approval" });
    await expect(next).toBeVisible();
    await expect(next).toHaveAttribute("aria-keyshortcuts", "D");
    await expect(canvas.getAllByRole("status").at(0)).toHaveTextContent("Next: Approval");
  },
};

/**
 * The evidence added toward the requirement shown goes without the requirement's name above it,
 * which the heading already says; evidence toward another requirement keeps its name.
 */
export const OwnEvidenceUnnamed: Story = {
  name: "Own evidence unnamed",
  args: { requirement: requirementOf(detail, "documents") },
  play: async ({ canvas }) => {
    // The requirement's name once, as its heading; "Quote" beside the file is its document type.
    await expect(canvas.getAllByRole("heading", { name: "Quote" })).toHaveLength(1);
    await expect(canvas.getByRole("heading", { name: "Quote" })).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Laptop quote" })).toBeVisible();
    await expect(canvas.queryByRole("list", { name: "Quote" })).toBeNull();
  },
};

const submitting = storyCase({
  evaluation: {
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
const submission = (missing: string[]) =>
  requirementOf(submitting, "documents", {
    kind: "submission",
    status: "open",
    outcomes: [{ name: "Submit", effect: "satisfies", rationaleRequired: false }],
    evidence: {
      needs: [],
      missing,
      stale: [],
      superseded: [],
      accepts: [
        {
          slug: "quote",
          name: "Quote",
          missing: missing.length > 0,
          returned: false,
          replaces: null,
        },
      ],
    },
  });

/**
 * While documents are missing, adding a file is the primary button and Submit is disabled, since
 * the server would refuse it, and the case's facts come after the way to add what is missing.
 */
export const WhileDocumentsAreMissing: Story = {
  name: "While documents are missing",
  args: {
    detail: submitting,
    requirement: {
      ...submission(["Sentinel the quote is missing."]),
      // The engine's explanation carries what is missing.
      explanation: "Sentinel waiting on you. Sentinel the quote is missing.",
    },
    facts: <p>Sentinel the case's facts.</p>,
  },
  beforeEach: () => {
    const notReady = () =>
      json(
        422,
        failure("refused", "Sentinel not ready for Submit. Sentinel the quote is missing.", {
          refusal: {
            code: "evidence-missing",
            message: "Sentinel not ready for Submit. Sentinel the quote is missing.",
          },
        }),
      );
    return mockApi([
      [/\?dry_run=true$/, notReady],
      [/POST .*\/decide$/, notReady],
    ]);
  },
  play: async ({ canvas }) => {
    const missing = /Sentinel the quote is missing\./;
    const shown = () => canvas.getAllByText(missing).filter((e) => !e.closest(".sr-only"));
    // Said once on screen, in the explanation: no list of its own, nor the dry run's refusal under Submit.
    await expect(shown()).toHaveLength(1);
    await expect(shown()[0]).toBeVisible();
    await expect(canvas.queryByText("Still needed")).toBeNull();
    const add = canvas.getByRole("button", { name: "Choose files" });
    await expect(add).toHaveAttribute("data-variant", "brand");
    const submit = canvas.getByRole("button", { name: "Submit" });
    await expect(submit).toHaveAttribute("data-variant", "outline");
    // The server would refuse it for certain, so it is not offered; a screen reader hears why.
    await expect(submit).toHaveAttribute("aria-disabled", "true");
    await expect(submit).toHaveAccessibleDescription("Sentinel the quote is missing.");
    const facts = canvas.getByText("Sentinel the case's facts.");
    await expect(add.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  },
};

/** Once nothing is missing, Submit is the primary button again. */
export const OnceNothingIsMissing: Story = {
  name: "Once nothing is missing",
  args: { detail: submitting, requirement: submission([]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Submit" })).toHaveAttribute(
      "data-variant",
      "brand",
    );
    await expect(canvas.getByRole("button", { name: "Choose files" })).toHaveAttribute(
      "data-variant",
      "outline",
    );
  },
};

const adding = storyCase({
  evaluation: { actions: [{ command: "add-evidence", requirementId: "documents" }] },
});
const fresh = evidence(9, {
  requirement_id: "documents",
  document_name: "Sentinel added quote",
  history_id: "0190a000-0000-7000-8000-0000000000ff",
});
const added: CaseDetail = {
  ...adding,
  case: { ...adding.case, version: adding.case.version + 1 },
  evidence: [...adding.evidence, fresh],
  decision_evidence_ids: [...adding.decision_evidence_ids, fresh.id],
};

/** The requirement as the case page shows it: read from the cache, so a command's answer reaches it. */
function FromCache() {
  const detail = useSuspenseQuery(caseOptions(PROJECT_ID, CASE_ID)).data;
  return (
    <RequirementDetail
      detail={detail}
      requirement={requirementOf(detail, "documents", {
        evidence: {
          needs: [],
          missing: [],
          stale: [],
          superseded: [],
          accepts: [
            { slug: "quote", name: "Quote", missing: false, returned: false, replaces: null },
          ],
        },
      })}
    />
  );
}

/**
 * A file added on a busy page, where the case's answer reaches the page a frame after the command
 * settles, as under load: focus still goes to the new file's link, once the page shows it, and not
 * to the requirement's name.
 */
export const AddedUnderLoad: Story = {
  name: "Added under load",
  render: () => <FromCache />,
  parameters: { queries: [...caseQueries(), [keys.caseDetail(CASE_ID), adding]] },
  beforeEach: () => {
    mockApi([
      [
        /POST .*\/uploads$/,
        () =>
          json(201, {
            file_id: "0190a000-0000-7000-8000-00000000f001",
            upload: {
              url: "/storage/org/file?sig=x",
              method: "PUT",
              headers: { "Content-Type": "application/pdf" },
              expires_at: "2026-09-28T10:15:00.000Z",
            },
          }),
      ],
      [/POST .*\/add-evidence$/, () => json(200, commandResult(added))],
    ]);
    fakeUploads((r) => r.finish());
    // The cache tells the page of a change 50 ms late, after the next frame.
    notifyManager.setScheduler((callback) => setTimeout(callback, 50));
    return () => notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const input = canvasElement.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("No file input.");
    await userEvent.upload(
      input,
      new File(["%PDF-1.7"], "added-quote.pdf", { type: "application/pdf" }),
    );
    // The one type it takes is applied, and the file is added as it lands: no Add file press.
    const link = await canvas.findByRole("link", { name: "Sentinel added quote" });
    await waitFor(() => expect(link).toHaveFocus());
  },
};

const mine = assignmentRow(1, {
  case_id: CASE_ID,
  requirement_id: "documents",
  requirement_kind: "submission",
  assignee_actor_id: people.ada.id,
  assignee_role: null,
});
const checking = {
  ...storyCase({
    assignments: [mine],
    evaluation: {
      waitingOnYou: ["documents"],
      actions: [{ command: "add-evidence", requirementId: "documents" }],
    },
  }),
  // Read with the case, so the step opens with it (re-check minor 2).
  checked_for: { documents: "Sentinel what you submit is checked for." },
};
/** The reader's submission opens with what it is checked for, read with the case, at once. */
export const CheckedFor: Story = {
  name: "Checked for",
  args: {
    detail: checking,
    requirement: requirementOf(checking, "documents", { status: "open" }),
  },
  beforeEach: () => mockApi([previews]),
  play: async ({ canvas }) => {
    // There at first paint: no read of its own lands after the page shows.
    const line = canvas.getByText("Sentinel what you submit is checked for.");
    const explanation = canvas.getByText("Sentinel Quote explanation.");
    await expect(
      explanation.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  },
};

/** Another reader's requirement asks for no Assignment and says nothing of its Checks. */
export const NotCheckedFor: Story = {
  name: "Not checked for",
  args: { detail: checking, requirement: requirementOf(checking, "budget") },
  play: async ({ canvas }) => {
    await settled();
    await expect(canvas.queryByText("Sentinel what you submit is checked for.")).toBeNull();
  },
};

/** The requirement's own Checks that read no file follow its evidence, in the submitter's words. */
export const OwnChecks: Story = {
  ...CheckedFor,
  name: "Own checks",
  args: {
    detail: {
      ...checking,
      check_advice: "Sentinel a check is advice.",
      requirement_checks: {
        documents: [
          {
            check_run_id: "0190a000-0000-7000-8000-0000000c0009",
            check_id: "reason-given",
            check_name: "Reason given",
            result: "concern",
            requester_sentence: "Sentinel give a reason.",
            reviewer_sentences: ["Sentinel Reason given found a concern."],
            track_record: "Sentinel no track record yet.",
            taken: null,
          },
        ],
      },
    },
    requirement: requirementOf(checking, "documents", { status: "open" }),
  },
  play: async ({ canvas }) => {
    const evidence = within(await canvas.findByRole("region", { name: "Evidence" }));
    await expect(evidence.getByText("Sentinel a check is advice.")).toBeVisible();
    await expect(evidence.getByText("Sentinel give a reason.")).toBeVisible();
    await expect(evidence.queryByText("Sentinel Reason given found a concern.")).toBeNull();
  },
};

/** A requirement a check may decide carries the server's note on it, muted, after its explanation. */
const noted = (name: string, note: string): Story => ({
  name,
  args: {
    detail: { ...detail, requirement_check_notes: { budget: note } },
    requirement: requirementOf(detail, "budget"),
  },
  play: async ({ canvas }) => {
    const line = canvas.getByText(note, { exact: true });
    await expect(line).toBeVisible();
    const explanation = canvas.getByText(requirementOf(detail, "budget").explanation);
    await expect(
      explanation.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  },
});

/** Before a check ran, the note says one may complete it. */
export const CheckMayDecide = noted("Check may decide", "Sentinel a check may complete this.");
/** A check that ran and did not decide says it left it to a person. */
export const CheckLeftIt = noted("Check left it", "Sentinel a check left it to a person.");
/** An item picked for a spot check tells the person why they are asked. */
export const SpotCheck = noted("Spot check", "Sentinel picked for a spot check.");

/** Beside My work's list: no close control and no actions menu, whose forms are the case page's. */
export const InMyWork: Story = {
  name: "In My work",
  args: { menu: false, onClose: () => {}, onDecided: () => {} },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 2, name: "Budget review" })).toBeVisible();
    await expect(canvas.queryByRole("link", { name: "Close" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: /actions/i })).toBeNull();
  },
};

/**
 * While it asks a party with no one invited, the engine's sentence that says so links to the
 * party's people with the invite form open (2); the rest of the explanation reads as it is.
 */
export const NoOneInvited: Story = {
  name: "No one invited",
  parameters: {
    queries: [...caseQueries(), [projectList.queryKey, page([purchasing()])]],
  },
  args: {
    requirement: requirementOf(detail, "budget", {
      explanation: "Sentinel no one at Ferncliff is invited. Sentinel due soon.",
      noOneInvited: {
        partyRecordId: recordId(7),
        sentence: "Sentinel no one at Ferncliff is invited.",
      },
    }),
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("link", { name: "Sentinel no one at Ferncliff is invited." }),
    ).toHaveAttribute(
      "href",
      `/projects/purchasing/objects/party/records/${recordId(7)}?invite=true#people`,
    );
    await expect(canvas.getByText(/Sentinel due soon\./)).toBeVisible();
  },
};

/**
 * What must be true stands directly above the decision, as GitHub's merge box stands above Merge,
 * and the deadline it says is not said again under the name.
 */
export const ConditionsAboveTheDecision: Story = {
  name: "Conditions above the decision",
  args: {
    requirement: requirementOf(detail, "budget", {
      dueSentence: "Sentinel it is due on 11 May 2026.",
      checklist: [
        { kind: "evidence", met: true, sentence: "Sentinel everything it asks for is added." },
        { kind: "separation", met: true, sentence: "Sentinel you did not submit this case." },
        { kind: "deadline", met: true, sentence: "Sentinel it is due on 11 May 2026." },
      ],
    }),
  },
  play: async ({ canvas }) => {
    const conditions = canvas.getByRole("list", { name: "Before you decide" });
    const approve = await canvas.findByRole("button", { name: "Approve" });
    await expect(
      conditions.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect(canvas.getAllByText("Sentinel it is due on 11 May 2026.")).toHaveLength(1);
  },
};

/** An acknowledgement a delivery failure raised, led by the failure, worded for the reader. */
const deliveryFailed = (
  reassign: string | null,
  correctable = false,
  failing = false,
  sendAgainAfter: string | null = null,
): Story => ({
  args: {
    detail: {
      ...detail,
      delivery_failures: {
        budget: {
          sentence: "Sentinel the notice to ada@example.com bounced. Sentinel what you can do.",
          address: "ada@example.com",
          reassign_requirement_id: reassign,
          delivery_failure_id: "0190a000-0000-7000-8000-0000000df001",
          may_send_again: reassign !== null,
          address_correctable: correctable,
          address_failing: failing,
          send_again_after: sendAgainAfter,
        },
      },
    },
    requirement: requirementOf(detail, "budget", { explanation: "Sentinel added by System." }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/Sentinel the notice to ada@example\.com/)).toBeVisible();
    await expect(canvas.queryByText("Sentinel added by System.")).toBeNull();
    await expect(canvas.queryAllByRole("button", { name: "Reassign" })).toHaveLength(
      reassign ? 1 : 0,
    );
    await expect(canvas.queryAllByRole("button", { name: "Send again" })).toHaveLength(
      reassign ? 1 : 0,
    );
  },
});

/**
 * Send again, opened: a dialog with the address it goes to, which a reader may correct
 * first for someone invited for a party (DocuSign's correct and resend); sent, it says so.
 */
export const DeliveryFailedSendAgain: Story = {
  name: "Delivery failed, send again to a corrected address",
  ...deliveryFailed("approval", true),
  beforeEach: () =>
    mockApi([
      previews,
      [
        /POST .*\/delivery-failures\/.*\/send-again$/,
        (_request, body) =>
          json(200, {
            notification_id: "0190a000-0000-7000-8000-0000000df002",
            address: String((body as { email?: string }).email ?? "ada@example.com"),
            address_changed: true,
          }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Send again" }));
    const dialog = within(await sendAgain());
    // Reassign stays beside Cancel in the dialog, the other way out.
    await expect(dialog.getByRole("button", { name: "Reassign" })).toBeVisible();
    const email = dialog.getByLabelText("Email");
    await expect(email).toHaveValue("ada@example.com");
    await userEvent.clear(email);
    await userEvent.type(email, "ada@example.org");
    await expect(
      dialog.getByText("Send the notice again, with a new link, to ada@example.org."),
    ).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Send again" }));
    await expect(
      await canvas.findByText("Sent again to ada@example.org, with a new link."),
    ).toBeVisible();
  },
};

/**
 * Opens Send again on a failure whose notice may not go yet, and finds the act waiting, focusable
 * and described by `reason` (`aria-describedby`), with Reassign beside it.
 */
async function openWaiting(
  { canvas, userEvent }: Parameters<NonNullable<Story["play"]>>[0],
  reason: string,
) {
  await userEvent.click(canvas.getByRole("button", { name: "Send again" }));
  const dialog = within(await sendAgain());
  await expect(dialog.getByText(reason)).toBeVisible();
  const act = dialog.getByRole("button", { name: "Send again" });
  await expect(act).toHaveAttribute("aria-disabled", "true");
  await expect(act).toHaveAccessibleDescription(reason);
  await expect(dialog.getByRole("button", { name: "Reassign" })).toBeVisible();
  return act;
}

/** Send again's dialog, once it has opened over the page. */
async function sendAgain() {
  const dialog = await screen.findByRole("dialog", { name: "Send again" });
  await waitFor(() => expect(dialog).toBeVisible());
  return dialog;
}

/**
 * The address bounces for good, so the notice goes again only to a corrected one, as AWS asks of
 * a sender after a hard bounce: Send again waits, saying why, with Reassign beside it.
 */
export const DeliveryFailedStillBounces: Story = {
  name: "Delivery failed, address still bounces",
  ...deliveryFailed("approval", true, true),
  beforeEach: () => mockApi([previews]),
  play: async (context) => {
    const act = await openWaiting(
      context,
      "This address still bounces. Correct it to send again. It replaces their address.",
    );
    const { userEvent } = context;
    await userEvent.clear(screen.getByLabelText("Email"));
    await userEvent.type(screen.getByLabelText("Email"), "ada@example.org");
    await expect(act).toHaveAttribute("aria-disabled", "false");
  },
};

/**
 * A soft bounce (a full mailbox): the notice goes again unchanged, but only after the wait the
 * server names, since the provider's retries just failed; Send again waits and says until when.
 */
export const DeliveryFailedSoftBounce: Story = {
  name: "Delivery failed, soft bounce, not yet",
  ...deliveryFailed("approval", false, false, "2099-05-03T15:05:07.000Z"),
  beforeEach: () => mockApi([previews]),
  play: async (context) => {
    await openWaiting(
      context,
      "It could not be delivered for now. You can send it again after 3 May 2099, 15:05:07 UTC.",
    );
  },
};

/** When the wait `WaitEndingSoon` made ends, for the play to time its steps against. */
let waitEnds = 0;

/**
 * The soft bounce's failure, its wait ending `ms` after the story first renders, so it ends while
 * the dialog is already open; made at render, not as the module loads.
 */
function WaitEndingSoon({
  ms,
  ...args
}: ComponentProps<typeof RequirementDetail> & { ms: number }) {
  const [after] = useState(() => new Date(Date.now() + ms).toISOString());
  waitEnds = Date.parse(after);
  const failure = args.detail.delivery_failures.budget;
  if (!failure) throw new Error("The story's failure is missing.");
  const shown = {
    ...args.detail,
    delivery_failures: { budget: { ...failure, send_again_after: after } },
  };
  return <RequirementDetail {...args} detail={shown} />;
}

/** A soft bounce whose wait ends `ms` after the story renders, its address `correctable`. */
const endingSoon = (correctable: boolean, ms: number): Story => ({
  ...deliveryFailed("approval", correctable, false, "2099-05-03T15:05:07.000Z"),
  render: (args) => <WaitEndingSoon {...args} ms={ms} />,
  beforeEach: () => mockApi([previews]),
});

/** Opens Send again while its wait runs, and finds the act waiting. */
async function openWhileWaiting({ canvas, userEvent }: Parameters<NonNullable<Story["play"]>>[0]) {
  await userEvent.click(canvas.getByRole("button", { name: "Send again" }));
  const dialog = within(await sendAgain());
  const act = dialog.getByRole("button", { name: "Send again" });
  await expect(act).toHaveAttribute("aria-disabled", "true");
  return { dialog, act };
}

/**
 * The soft bounce's wait ends while Send again is open: with no input the act opens and the wait's
 * line goes, as Slack offers Retry once it can work (quality web-9, C-8).
 */
export const SendAgainOpensWhenTheWaitEnds: Story = {
  name: "Delivery failed, soft bounce, the wait ends while open",
  ...endingSoon(false, 2_000),
  play: async (context) => {
    const { dialog, act } = await openWhileWaiting(context);
    await expect(dialog.getByText(/You can send it again after/)).toBeVisible();
    await waitFor(() => expect(act).toHaveAttribute("aria-disabled", "false"));
    await expect(dialog.queryByText(/You can send it again after/)).toBeNull();
  },
};

/**
 * An address corrected and put back partway through the wait: the act still opens when the wait
 * ends, not a whole wait after the address was put back (quality web-9, C-8, review).
 */
export const SendAgainOpensWhenTheWaitEndsAfterARevert: Story = {
  name: "Delivery failed, soft bounce, the wait ends after an address put back",
  ...endingSoon(true, 4_000),
  play: async (context) => {
    const { userEvent } = context;
    const { dialog, act } = await openWhileWaiting(context);
    // Partway through the wait: the edit has to come late, or a timer restarted then would still
    // end close to the wait, so this waits on the clock itself, not on the page.
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, waitEnds - 2_500 - Date.now())));
    const email = dialog.getByLabelText("Email");
    await userEvent.type(email, "x");
    await expect(act).toHaveAttribute("aria-disabled", "false");
    await userEvent.type(email, "{Backspace}");
    await expect(act).toHaveAttribute("aria-disabled", "true");
    await waitFor(() => expect(act).toHaveAttribute("aria-disabled", "false"), {
      timeout: waitEnds - Date.now() + 1_000,
    });
  },
};

/** To whoever may reassign: Reassign on the requirement whose notice failed. */
export const DeliveryFailedMayReassign: Story = {
  name: "Delivery failed, may reassign",
  ...deliveryFailed("approval"),
};

/** To the requester, who may not reassign: the words say whom to ask, and no Reassign shows. */
export const DeliveryFailedRequester: Story = {
  name: "Delivery failed, requester",
  ...deliveryFailed(null),
};

const DRAFT_ID = "0190a000-0000-7000-8000-0000000000f7";
const draftedDecision = decideDraft(DRAFT_ID, {}, detail.case.version);
const draftQueries = [
  ...caseQueries(),
  [caseDrafts(CASE_ID).queryKey, { items: [draftedDecision] }],
  [draftOptions(DRAFT_ID).queryKey, draftedDecision],
];

/**
 * A decision drafted for the reader waits on the case, said in one quiet line above the decision
 * with one link, Review, which opens the panel prefilled (DECISIONS.md, on the Case "Your draft").
 */
export const DraftWaitsHere: Story = {
  name: "A draft waits here",
  parameters: { queries: draftQueries },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(/Your draft from Claude Code: Sentinel approve satisfies Budget review\./),
    ).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Review" })).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${CASE_ID}?requirement=budget&draft=${DRAFT_ID}`,
    );
  },
};

/**
 * Opened with the Draft, the case's own decision panel is prefilled with its reason, labelled
 * "Drafted in Claude Code" in words, the conditions above it; pressing the drafted Outcome sends the
 * Draft as the reader, its reason as they left it, never a decision of its own.
 */
export const DraftedInThePanel: Story = {
  name: "Drafted, in the panel",
  parameters: { queries: draftQueries, url: `/?requirement=budget&draft=${DRAFT_ID}` },
  beforeEach: () => {
    draftSent.length = 0;
    mockApi([
      previews,
      [
        /POST \/api\/v1\/drafts\/.*\/send$/,
        (_request, body) => {
          draftSent.push(body);
          return json(200, {
            draft: { ...draftedDecision, status: "sent" },
            result: commandResult(storyCase()),
          });
        },
      ],
      [
        /POST .*\/decide$/,
        () => json(500, failure("internal", "Sentinel never decided directly.")),
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("Drafted in Claude Code")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Discard draft" })).toBeVisible();
    // A drafted reason is shown before it is sent: Approve opens its layer with it.
    await canvas.findByText("Sentinel confirm Approve.");
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    const layer = await screen.findByRole("dialog", { name: "Approve" });
    await expect(within(layer).getByRole("textbox", { name: "Reason" })).toHaveValue(
      "Within budget.",
    );
    await within(layer).findByText("Sentinel confirm Approve.");
    await userEvent.click(within(layer).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(draftSent).toEqual([
        {
          input: {
            project_id: PROJECT_ID,
            case_id: CASE_ID,
            requirement_id: "budget",
            outcome: "Approve",
            rationale: "Within budget.",
          },
          base_version: detail.case.version,
        },
      ]),
    );
  },
};
const draftSent: Record<string, unknown>[] = [];

/**
 * Two people decide at once and the other's decision lands first: the 409 brings the case back as
 * it now stands, which no longer asks the reader, so the panel goes, and the requirement says the
 * reader's press was not sent, with the server's sentence and what changed (exploratory X-S2).
 */
function BudgetFromCache() {
  const live = useSuspenseQuery(caseOptions(PROJECT_ID, CASE_ID)).data;
  const budget = live.evaluation.requirements.find((r) => r.id === "budget");
  return budget ? <RequirementDetail detail={live} requirement={budget} /> : null;
}

export const LostARace: Story = {
  name: "Lost a race",
  render: () => <BudgetFromCache />,
  parameters: { queries: [...caseQueries(), [keys.caseDetail(CASE_ID), detail]] },
  beforeEach: () =>
    mockApi([
      previews,
      [
        /POST .*\/decide$/,
        () => {
          const now = storyCase();
          now.evaluation.actions = [];
          now.evaluation.requirements = now.evaluation.requirements.map((r) =>
            r.id === "budget" ? { ...r, status: "satisfied" } : r,
          );
          return json(
            409,
            failure("conflict", "The case changed since you last saw it.", {
              current: now,
              changes: ["Sentinel Avery Admin chose Approve."],
            }),
          );
        },
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByText("Sentinel confirm Approve.");
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    const told = (await canvas.findByText(/Your Approve was not sent\./)).closest(
      "[role=status]",
    ) as HTMLElement;
    await expect(told).toHaveTextContent("The case changed since you last saw it.");
    await expect(told).toHaveTextContent("Sentinel Avery Admin chose Approve.");
    await expect(canvas.queryByRole("button", { name: "Approve" })).toBeNull();
  },
};

/**
 * Acknowledging a delivery failure is about the notice, not the case (DocuSign's correct and
 * resend shows the recipient, the failure, and Correct or Resend, no form): the case's evidence is
 * not repeated, and the optional reason waits behind "Add a note" until the reader wants one
 * (exploratory X-N14).
 */
const acknowledging = (() => {
  const failed = deliveryFailed("approval").args as { detail: CaseDetail };
  const base = failed.detail;
  return {
    ...base,
    evaluation: {
      ...base.evaluation,
      actions: [
        {
          command: "decide" as const,
          requirementId: "budget",
          outcomes: ["Acknowledge"],
          authority: "eligibility" as const,
        },
      ],
    },
  };
})();

export const DeliveryFailedAcknowledge: Story = {
  name: "Delivery failed, acknowledge",
  args: {
    detail: acknowledging,
    requirement: requirementOf(acknowledging, "budget", {
      kind: "acknowledgement",
      explanation: "Sentinel added by System.",
      reasonHelp: "Optional.",
      outcomes: [{ name: "Acknowledge", effect: "satisfies", rationaleRequired: false }],
    }),
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(/Sentinel the notice to ada@example\.com/)).toBeVisible();
    await expect(canvas.queryByRole("heading", { name: "Evidence" })).toBeNull();
    await expect(canvas.queryByRole("textbox", { name: "Reason" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Add a note" }));
    const layer = await screen.findByRole("dialog", { name: "Acknowledge" });
    await waitFor(() =>
      expect(within(layer).getByRole("textbox", { name: "Reason" })).toHaveFocus(),
    );
    await expect(
      within(layer).getByRole("textbox", { name: "Reason" }),
    ).toHaveAccessibleDescription("Optional.");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Acknowledge" })).toBeNull());
  },
};
