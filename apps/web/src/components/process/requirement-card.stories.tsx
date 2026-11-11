import type { ProcessDefinition } from "@ofrecord/schemas";
import type { StoryObj } from "@storybook/react-vite";
import { StrictMode } from "react";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import { attributeList } from "@/lib/tables";
import { fitsItsChoice } from "@/testing/fits";
import { failure, json } from "@/testing/fixtures";
import {
  editorApi as api,
  attributeRow,
  editorMeta,
  editorQueries,
  inPalette,
  OBJECT_ID,
  opened,
  openPalette,
  PROCESS_ID,
  page,
  people,
  purchaseDefinition,
  sentinelOutcomes,
  sentinelSentences,
  unfolded,
  unsentSaved,
  withShell,
  withToaster,
} from "@/testing/stories";

/** The purchase request with a legal review beside the budget review, both waiting for the documents. */
const parallel: ProcessDefinition = {
  ...purchaseDefinition,
  requirements: [
    ...purchaseDefinition.requirements,
    {
      id: "legal",
      name: "Sentinel legal review",
      kind: "review",
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Legal" },
    },
  ],
  stages: [
    {
      id: "review",
      name: "Sentinel review",
      requirements: ["documents", "budget", "legal"],
      completesAt: "approved",
    },
  ],
};
const sentences = sentinelSentences(parallel).requirements as Record<
  "documents" | "budget" | "legal",
  string
>;

const meta = { title: "Process/Requirement card", ...editorMeta(api([], { draft: parallel })) };
export default meta;
type Story = StoryObj<typeof meta>;

const card = (canvas: ReturnType<typeof within>, id: keyof typeof sentences) =>
  canvas.getByRole("button", { name: sentences[id] });

/**
 * Closed, each card is its sentence, and the keys move through the stack in its order as one stop:
 * the stage's heading, its cards, then the milestones.
 */
export const Closed: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
    card(canvas, "documents").focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(card(canvas, "budget")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(card(canvas, "legal")).toHaveFocus();
    await expect(card(canvas, "documents")).toHaveAttribute("tabindex", "-1");
    await userEvent.keyboard("{ArrowDown}");
    await expect(
      canvas.getByRole("button", { name: "Sentinel submitted sentinel requires documents." }),
    ).toHaveFocus();
    // Home goes to the intake's card, the first of the stack (AU-7).
    await userEvent.keyboard("{Home}");
    await expect(canvas.getByRole("button", { name: /^Intake: / })).toHaveFocus();
  },
};

/**
 * Opened, a card keeps its sentence over every field, each set as the definition is, a chip for
 * each reference, by name where the lists know it and as saved otherwise; outcomes read-only.
 * Escape closes it and returns focus to it.
 */
export const OpenWithEveryField: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "budget")).toBeVisible());
    await userEvent.click(card(canvas, "budget"));
    await expect(
      opened(canvas, "Sentinel budget review").getByRole("textbox", { name: "Name" }),
    ).toHaveFocus();
    // Five controls in view, the rest folded into rows that say what they hold (A15).
    const rows = canvas.getAllByRole("button", { expanded: false }).map((b) => b.textContent);
    await expect(rows).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^When it applies · /),
        expect.stringMatching(/^Who decides · 2 decisions/),
      ]),
    );
    const fields = await unfolded(canvas, "Sentinel budget review");
    await expect(fields.getByRole("textbox", { name: "Name" })).toHaveValue(
      "Sentinel budget review",
    );
    for (const [name, value] of [
      ["Kind", "review"],
      ["Who is asked", "Finance"],
      ["Decisions needed", "2"],
      ["Stage", "review"],
      ["Due", "hours"],
      ["Escalate to", ""],
    ] as const)
      await expect(fields.getByRole("combobox", { name })).toHaveValue(value);
    await expect(fields.getByRole("checkbox", { name: "Mandatory" })).toBeChecked();
    await expect(fields.getByRole("checkbox", { name: "Added only when needed" })).toBeChecked();
    for (const chip of [
      "Sentinel documents",
      "Sentinel procurement policy",
      "delegation-of-authority",
      "Sentinel quote",
      "justification",
    ])
      await expect(
        fields.getAllByRole("button", { name: `Remove ${chip}` }).length,
      ).toBeGreaterThan(0);
    await expect(fields.getByRole("spinbutton", { name: "Due within hours" })).toHaveValue(72);
    // Every setting is edited in the card, each closed to its sentence (AUT-X2).
    await expect(fields.getByText(/Approve, Reject/)).toBeVisible();
    await expect(canvas.queryByText(/edited through the API/)).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(card(canvas, "budget")).toHaveFocus());
  },
};

/**
 * Forms lists the project's forms; one chosen is a chip the requirement asks a response of, and
 * removing it asks for none again.
 */
export const Forms: Story = {
  play: async ({ canvas }) => {
    const fields = await openLegal(canvas);
    await userEvent.click(fields.getByRole("combobox", { name: "Forms" }));
    await userEvent.click(
      within(document.body).getByRole("option", { name: "Sentinel purchase form" }),
    );
    const chip = await fields.findByRole("button", { name: "Remove Sentinel purchase form" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("listbox")).toBeNull());
    await userEvent.click(chip);
    await expect(
      fields.queryByRole("button", { name: "Remove Sentinel purchase form" }),
    ).toBeNull();
  },
};

/** Added only when needed, a requirement offers who besides route holders may add it, from the roles. */
export const MayBeAddedBy: Story = {
  play: async ({ canvas }) => {
    const fields = await openLegal(canvas);
    await expect(fields.queryByRole("combobox", { name: "May be added by" })).toBeNull();
    await userEvent.click(fields.getByRole("checkbox", { name: "Added only when needed" }));
    await userEvent.click(fields.getByRole("combobox", { name: "May be added by" }));
    await userEvent.click(within(document.body).getByRole("option", { name: "Requester" }));
    await expect(await fields.findByRole("button", { name: "Remove Requester" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("listbox")).toBeNull());
  },
};

/**
 * The draft as the editor last kept it on the server (AU-11), which follows every edit, where a
 * check is asked only of a definition it has not answered.
 */
const lastDraft = (): ProcessDefinition | undefined => {
  const kept = unsentSaved.filter((u) => u.place === "version" && u.body).at(-1);
  return kept ? (JSON.parse(kept.body as string) as { value: ProcessDefinition }).value : undefined;
};

/** The definitions each check of the stories below was sent, in order. */
const checked: ProcessDefinition[] = [];
/** Each check's definition kept in `checked`, the draft the story's. */
const checking = api(
  [
    [
      /POST .*\/process-check$/,
      (_request, body) => {
        checked.push(body.definition as ProcessDefinition);
        const definition = body.definition as ProcessDefinition;
        return json(200, {
          findings: [],
          blocking: false,
          sentences: sentinelSentences(parallel),
          outcomes: sentinelOutcomes(definition),
          changes: [],
          change_parts: [],
          checks_unavailable: null,
          role_holders: {},
          starts_with: null,
        });
      },
    ],
  ],
  { draft: parallel },
);
/** Opens the legal review's card and its Outcomes. */
async function openOutcomes(canvas: Parameters<typeof card>[0]) {
  checked.length = 0;
  const fields = await openLegal(canvas);
  await userEvent.click(fields.getByRole("button", { name: /Outcomes/ }));
}

/** Opens the legal review's card, once the stack shows it. */
async function openLegal(canvas: Parameters<typeof card>[0]) {
  await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
  await userEvent.click(card(canvas, "legal"));
  return await unfolded(canvas, "Sentinel legal review");
}

/** Budget review's card opened, with `checked` emptied. */
async function openBudget(canvas: Parameters<typeof card>[0]) {
  checked.length = 0;
  await waitFor(() => expect(card(canvas, "budget")).toBeVisible());
  await userEvent.click(card(canvas, "budget"));
  return await unfolded(canvas, "Sentinel budget review");
}

/**
 * A review already left so in the version the draft is edited from says nothing: anyone may save
 * it so. Checked, the check is sent the rule.
 */
export const SeparationFromSubmitter: Story = {
  beforeEach: checking,
  play: async ({ canvas }) => {
    checked.length = 0;
    const fields = await openBudget(canvas);
    const rule = fields.getByRole("checkbox", {
      name: "Not decided by the person who submitted the case",
    });
    await expect(rule).not.toBeChecked();
    await expect(fields.queryByText("Only an organization owner can turn this off.")).toBeNull();
    await userEvent.click(rule);
    const budget = () => lastDraft()?.requirements.find((r) => r.id === "budget");
    await waitFor(() => expect(budget()?.distinctFromSubmitter).toBe(true));
  },
};

/**
 * A review kept apart from another's decider offers whom to ask when no one else may decide (a
 * fallback, as Ramp names one); chosen, the check is sent it, and "Wait for someone" removes it.
 */
export const FallbackWhenNoOneElse: Story = {
  name: "Fallback, when no one else may decide",
  beforeEach: checking,
  play: async ({ canvas }) => {
    const fields = await openBudget(canvas);
    const fallback = await fields.findByLabelText("If no one else may decide");
    await expect(fallback).toHaveValue("");
    await userEvent.selectOptions(fallback, "Legal");
    const budget = () => lastDraft()?.requirements.find((r) => r.id === "budget");
    await waitFor(() => expect(budget()?.fallback).toEqual({ role: "Legal" }));
    await userEvent.selectOptions(fallback, "");
    await waitFor(() => expect(budget()?.fallback).toBeUndefined());
  },
};

/**
 * A review the save would let the person who submitted the case decide, as a new one is, says to a
 * reader who is not an organization owner that only an owner can leave it so; checked, it goes.
 */
export const SeparationOwnerOnly: Story = {
  name: "Separation, owner only",
  beforeEach: api([], { draft: parallel, base: null }),
  play: async ({ canvas }) => {
    const fields = await openBudget(canvas);
    await expect(fields.getByText("Only an organization owner can turn this off.")).toBeVisible();
    await userEvent.click(
      fields.getByRole("checkbox", { name: "Not decided by the person who submitted the case" }),
    );
    await expect(fields.queryByText("Only an organization owner can turn this off.")).toBeNull();
  },
};

/**
 * A deadline from a date: hours emptied to retype keep their field; After a date starts with no
 * attribute and no count, for the check to mark, and counts months and days from the one chosen;
 * once it has a deadline a requirement escalates to a role after the hours given. The check is sent
 * what the fields say, and no deadline takes the escalation away with it.
 */
export const DueAfterADate: Story = {
  beforeEach: checking,
  play: async ({ canvas }) => {
    const fields = await openBudget(canvas);
    await userEvent.clear(fields.getByRole("spinbutton", { name: "Due within hours" }));
    await expect(fields.getByRole("spinbutton", { name: "Due within hours" })).toHaveValue(null);
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Due" }), "fact");
    await expect(fields.getByRole("combobox", { name: "Due after" })).toHaveValue("");
    await expect(fields.getByRole("spinbutton", { name: "Months after" })).toHaveValue(null);
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Due after" }), "accepted");
    await userEvent.type(fields.getByRole("spinbutton", { name: "Months after" }), "6");
    await userEvent.type(fields.getByRole("spinbutton", { name: "Days after" }), "10");
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Escalate to" }), "Legal");
    const hours = fields.getByRole("spinbutton", { name: "Hours after it is overdue" });
    await expect(hours).toHaveValue(null);
    await userEvent.type(hours, "48");
    const budget = () => lastDraft()?.requirements.find((r) => r.id === "budget");
    await waitFor(() =>
      expect(budget()).toMatchObject({
        deadlineFrom: { fact: "accepted", months: 6, days: 10 },
        escalation: { afterHours: 48, to: { role: "Legal" } },
      }),
    );
    await expect(budget()?.deadlineHours).toBeUndefined();
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Due" }), "");
    await expect(fields.queryByRole("combobox", { name: "Escalate to" })).toBeNull();
    await waitFor(() => expect(budget()?.escalation).toBeUndefined());
    await expect(budget()?.deadlineFrom).toBeUndefined();
  },
};

/**
 * Due follows the draft: Undo after choosing another kind shows the kind the draft holds again,
 * with its hours, and that kind is the one kept when its field is then emptied to retype
 * (quality web-14, D-12).
 */
export const DueFollowsUndo: Story = {
  beforeEach: checking,
  decorators: [inPalette],
  play: async ({ canvas, userEvent: user }) => {
    const fields = await openBudget(canvas);
    const due = fields.getByRole("combobox", { name: "Due" });
    await expect(due).toHaveValue("hours");
    await userEvent.selectOptions(due, "business");
    await expect(fields.getByRole("spinbutton", { name: "Due within business days" })).toHaveValue(
      null,
    );
    await openPalette(user);
    await user.click(screen.getByRole("option", { name: /^Undo/ }));
    await waitFor(() => expect(fields.getByRole("combobox", { name: "Due" })).toHaveValue("hours"));
    const hours = fields.getByRole("spinbutton", { name: "Due within hours" });
    await expect(hours).toHaveValue(72);
    await userEvent.clear(hours);
    await expect(fields.getByRole("combobox", { name: "Due" })).toHaveValue("hours");
    await expect(fields.getByRole("spinbutton", { name: "Due within hours" })).toHaveValue(null);
  },
};

/**
 * Business days: the count is sent as typed, and a deadline after a date may move to the next
 * business day; changing the kind clears the other.
 */
export const DueInBusinessDays: Story = {
  beforeEach: checking,
  play: async ({ canvas }) => {
    checked.length = 0;
    const fields = await openBudget(canvas);
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Due" }), "business");
    await userEvent.type(fields.getByRole("spinbutton", { name: "Due within business days" }), "5");
    const budget = () => lastDraft()?.requirements.find((r) => r.id === "budget");
    await waitFor(() => expect(budget()?.deadlineBusinessDays).toBe(5));
    await expect(budget()?.deadlineHours).toBeUndefined();
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Due" }), "fact");
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Due after" }), "accepted");
    await userEvent.type(fields.getByRole("spinbutton", { name: "Months after" }), "9");
    await userEvent.click(fields.getByRole("checkbox", { name: "Or the next business day" }));
    await waitFor(() =>
      expect(budget()?.deadlineFrom).toEqual({
        fact: "accepted",
        months: 9,
        nextBusinessDay: true,
      }),
    );
    await expect(budget()?.deadlineBusinessDays).toBeUndefined();
  },
};

/** Opens beside Due (2): after a date, a day counted from a date attribute, then when it is asked again. */
export const OpensAfterADate: Story = {
  beforeEach: checking,
  play: async ({ canvas }) => {
    const fields = await openBudget(canvas);
    const opens = fields.getByRole("combobox", { name: "Opens" });
    await expect(opens).toHaveValue("");
    await userEvent.selectOptions(opens, "fact");
    await userEvent.selectOptions(
      fields.getByRole("combobox", { name: "Opens after" }),
      "accepted",
    );
    await userEvent.type(fields.getByRole("spinbutton", { name: "Opens months after" }), "3");
    const budget = () => lastDraft()?.requirements.find((r) => r.id === "budget");
    await waitFor(() => expect(budget()?.opensFrom).toEqual({ fact: "accepted", months: 3 }));
    await userEvent.selectOptions(opens, "");
    await expect(fields.queryByRole("combobox", { name: "Opens after" })).toBeNull();
    await waitFor(() => expect(budget()?.opensFrom).toBeUndefined());
  },
};

/** The budget review of the story's draft with `patch` over it. */
const withBudget = (patch: Partial<ProcessDefinition["requirements"][number]>) => ({
  ...parallel,
  requirements: parallel.requirements.map((r) => (r.id === "budget" ? { ...r, ...patch } : r)),
});

/** An escalation to named people is edited in place, as people by name (AUT-X2). */
export const EscalationToMembers: Story = {
  beforeEach: api([], {
    draft: withBudget({ escalation: { afterHours: 48, to: { members: ["kim@example.org"] } } }),
  }),
  play: async ({ canvas }) => {
    const fields = await openBudget(canvas);
    await expect(fields.getByRole("combobox", { name: "Escalate to" })).toHaveValue("#members");
    await expect(fields.getByRole("button", { name: "Remove kim@example.org" })).toBeVisible();
    await expect(fields.queryByText(/through the API/)).toBeNull();
  },
};

/** With no date attribute on the object, After a date is not offered, and Opens is not shown. */
export const NoDateAttribute: Story = {
  parameters: {
    queries: [
      ...editorQueries(),
      [
        attributeList({ object_id: OBJECT_ID, process_id: PROCESS_ID }).queryKey,
        page([attributeRow(1, "amount", "currency")]),
      ],
    ],
  },
  play: async ({ canvas }) => {
    const fields = await openBudget(canvas);
    await expect(fields.getByRole("option", { name: "Hours after it opens" })).toBeInTheDocument();
    await expect(fields.queryByRole("option", { name: "After a date" })).toBeNull();
    await expect(fields.queryByRole("combobox", { name: "Opens" })).toBeNull();
  },
};

/** At 390 px a deadline from a date and its escalation stack in the card, and nothing scrolls sideways. */
export const DeadlineOnAPhone: Story = {
  globals: { viewport: { value: "phone" } },
  beforeEach: api([], {
    draft: withBudget({
      deadlineHours: undefined,
      deadlineFrom: { fact: "accepted", months: 6, days: 10 },
      escalation: { afterHours: 48, to: { role: "Legal" } },
    }),
  }),
  play: async () => {
    // On a phone the card opens in a sheet over the page, outside the story's canvas.
    const fields = await openBudget(within(document.body));
    await expect(fields.getByRole("combobox", { name: "Due after" })).toHaveValue("accepted");
    await expect(
      fields.getByRole("spinbutton", { name: "Hours after it is overdue" }),
    ).toBeVisible();
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

/** A requirement that names its people shows them as chips it edits, and may ask a role instead (AUT-X2). */
export const Members: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "documents")).toBeVisible());
    await userEvent.click(card(canvas, "documents"));
    const fields = await unfolded(canvas, "Sentinel documents");
    const who = fields.getByRole("combobox", { name: "Who is asked" });
    await expect(who).toHaveValue("#members");
    for (const person of ["ana@example.org", "sam@example.org"])
      await expect(fields.getByRole("button", { name: `Remove ${person}` })).toBeVisible();
    await userEvent.selectOptions(who, "Finance");
    await expect(who).toHaveValue("Finance");
    await expect(fields.queryByRole("combobox", { name: "People" })).toBeNull();
  },
};

/**
 * Outcomes open in place from their sentence as a compact table (AUT-X2): the outcomes the server
 * names by default, Sends back naming what it waits for, Add outcome, a name and what it does, and
 * Use the default outcomes once changed.
 */
export const Outcomes: Story = {
  beforeEach: checking,
  play: async ({ canvas }) => {
    await openOutcomes(canvas);
    const table = within(canvas.getByRole("list", { name: "Outcomes" }));
    await expect(table.getAllByRole("textbox", { name: /^Name of outcome/ })).toHaveLength(2);
    // The default said as text beside the empty choice, never as a placeholder (A18).
    await expect(
      table.getByRole("combobox", { name: "What Return sends back" }),
    ).toHaveAccessibleDescription("Sends back to what it waits for: Sentinel documents");
    await userEvent.click(canvas.getByRole("button", { name: "Add outcome" }));
    const names = table.getAllByRole("textbox", { name: /^Name of outcome/ });
    await userEvent.type(names.at(-1) as HTMLElement, "Sentinel escalate");
    await userEvent.selectOptions(
      table.getByRole("combobox", { name: "What Sentinel escalate does" }),
      "rejects",
    );
    const legal = () => lastDraft()?.requirements.find((r) => r.id === "legal");
    await waitFor(() =>
      expect(legal()?.outcomes?.at(-1)).toEqual({ name: "Sentinel escalate", effect: "rejects" }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Use the default outcomes" }));
    await waitFor(() => expect(legal()?.outcomes).toBeUndefined());
  },
};

/**
 * What an outcome does is read whole, its longest choice included: the table lays itself out by its
 * own width, so in the editor's narrow card its row stacks rather than cut the choice short
 * (clarity critique, authoring: "Complet").
 */
export const OutcomeChoiceReadWhole: Story = {
  beforeEach: checking,
  play: async ({ canvas }) => {
    await openOutcomes(canvas);
    const table = within(canvas.getByRole("list", { name: "Outcomes" }));
    const does = table.getByRole("combobox", { name: "What Approve does" }) as HTMLSelectElement;
    await userEvent.selectOptions(does, "satisfies_with_condition");
    await waitFor(() => expect(fitsItsChoice(does)).toBe(true));
  },
};

/** An outcome's menu adds a condition, which opens under it with its own fields (AUT-X2). */
export const OutcomeCondition: Story = {
  beforeEach: checking,
  play: async ({ canvas }) => {
    await openOutcomes(canvas);
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Approve" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Add a condition" }),
    );
    const condition = within(
      await canvas.findByRole("group", { name: "The condition of Approve" }),
    );
    await userEvent.type(condition.getByRole("textbox", { name: "Hint" }), "Sentinel hint");
    const legal = () => lastDraft()?.requirements.find((r) => r.id === "legal");
    await waitFor(() =>
      expect(legal()?.outcomes?.[0]).toMatchObject({
        effect: "satisfies_with_condition",
        condition: { text: "Sentinel hint", blocks: { closure: true } },
      }),
    );
  },
};

/** Evidence, sign-in, and the impact policy each open from their sentence and are sent as set (AUT-X2). */
export const EvidenceSignInAndImpact: Story = {
  beforeEach: checking,
  play: async ({ canvas }) => {
    const fields = await openBudget(canvas);
    await userEvent.click(fields.getByRole("button", { name: /Evidence before deciding/ }));
    await userEvent.type(
      fields.getByRole("spinbutton", { name: "Items of evidence, at least" }),
      "2",
    );
    await userEvent.click(fields.getByRole("button", { name: /Email and sign-in/ }));
    await userEvent.click(
      fields.getByRole("checkbox", { name: "Sign in to decide from an email" }),
    );
    await userEvent.click(fields.getByRole("button", { name: /When the case changes/ }));
    await userEvent.selectOptions(
      fields.getByRole("combobox", { name: "When a fact a decision rests on changes" }),
      "keep",
    );
    const budget = () => lastDraft()?.requirements.find((r) => r.id === "budget");
    await waitFor(() =>
      expect(budget()).toMatchObject({ requires: { evidence: { min: 2 } }, requireSignIn: true }),
    );
    await waitFor(() =>
      expect(lastDraft()?.impact?.perRequirement?.budget).toEqual({ onFactChange: "keep" }),
    );
  },
};

/** A field changed changes the card's sentence once the server renders it again. */
export const SentenceFollows: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
    await userEvent.click(card(canvas, "legal"));
    const name = opened(canvas, "Sentinel legal review").getByRole("textbox", { name: "Name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Sentinel counsel");
    // On its row, which stays, and in its card in the side panel.
    await waitFor(() =>
      expect(canvas.getAllByText("Sentinel counsel: sentinel review.")).toHaveLength(2),
    );
  },
};

/**
 * Add requirement adds an empty card, opened with focus on its name, in its stage, its role still
 * to choose; the check marks both fields in place.
 */
export const AddEmpty: Story = {
  beforeEach: api(
    [
      [
        /POST .*\/process-check$/,
        (_request, body) =>
          (body.definition as ProcessDefinition).requirements.length > 3
            ? json(
                400,
                failure("invalid", "Check the fields marked.", {
                  issues: [
                    { path: ["definition", "requirements", 3, "name"], message: "Enter a name." },
                    {
                      path: ["definition", "requirements", 3, "assignment", "role"],
                      message: "Choose a role.",
                    },
                  ],
                }),
              )
            : json(200, { findings: [], blocking: false, sentences: sentinelSentences(parallel) }),
      ],
    ],
    { draft: parallel },
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add step to Sentinel review" }));
    const added = opened(canvas, "Unnamed step");
    await waitFor(() => expect(added.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await unfolded(canvas, "Unnamed step");
    await expect(added.getByRole("combobox", { name: "Stage" })).toHaveValue("review");
    const role = added.getByRole("combobox", { name: "Who is asked" });
    await expect(role).toHaveValue("");
    await expect(within(role).getByRole("option", { name: "Choose a role" })).toBeInTheDocument();
    await waitFor(() =>
      expect(added.getByRole("textbox", { name: "Name" })).toHaveAccessibleDescription(
        "Enter a name.",
      ),
    );
    await expect(role).toHaveAccessibleDescription("Choose a role.");
  },
};

/**
 * Choosing what an open card waits for moves it to the tier after, and the list stays open with
 * focus in it, so a second choice needs no reopening.
 */
export const WaitsKeepsList: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
    await userEvent.click(card(canvas, "legal"));
    await unfolded(canvas, "Sentinel legal review");
    const waits = () =>
      opened(canvas, "Sentinel legal review").getByRole("combobox", { name: "Waits for" });
    await userEvent.click(waits());
    await userEvent.click(
      within(document.body).getByRole("option", { name: "Sentinel budget review" }),
    );
    await waitFor(() => expect(waits()).toHaveFocus());
    await expect(waits()).toHaveAttribute("aria-expanded", "true");
    await expect(
      (await unfolded(canvas, "Sentinel legal review")).getByRole("button", {
        name: "Remove Sentinel budget review",
      }),
    ).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("listbox")).toBeNull());
  },
};

/**
 * Alt with Down moves a card past the one beside it in its tier, and focus stays on it; a card
 * alone in its tier offers no move.
 */
export const AltArrowMoves: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "budget")).toBeVisible());
    card(canvas, "budget").focus();
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await waitFor(() => expect(card(canvas, "budget")).toHaveFocus());
    const stage = card(canvas, "budget").parentElement as HTMLElement;
    await expect(
      [...stage.children].filter((c) => c.tagName === "BUTTON").map((c) => c.textContent),
    ).toEqual([sentences.documents, sentences.legal, sentences.budget]);
    await userEvent.click(card(canvas, "documents"));
    await expect(canvas.queryByRole("button", { name: /^Move/ })).toBeNull();
  },
};

/** Remove takes a requirement out of every part that named it, as the milestone's sentence shows. */
export const RemovePrunes: Story = {
  play: async ({ canvas }) => {
    const milestones = within(canvas.getByRole("region", { name: "Milestones" }));
    await waitFor(() =>
      expect(milestones.getByText("Sentinel submitted sentinel requires documents.")).toBeVisible(),
    );
    await userEvent.click(card(canvas, "documents"));
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    await expect(
      await milestones.findByText("Sentinel submitted sentinel requires nothing."),
    ).toBeVisible();
    await expect(card(canvas, "budget")).toHaveFocus();
  },
};

/**
 * Remove is said in a toast with Undo (AU-2), which brings the requirement back as it was, with
 * focus on it, and names what it undid; Move up is said and undone the same way, and Undo of an
 * act is closed once another change follows it.
 */
/** Presses the toast's Undo of removing the legal review: the toasts. */
async function undoTheRemoval() {
  const notices = within(document.body);
  const removed = await notices.findByRole("dialog", { name: "Removed Sentinel legal review" });
  await userEvent.click(within(removed).getByRole("button", { name: "Undo" }));
  return notices;
}

export const RemoveThenUndo: Story = {
  decorators: [withShell, withToaster],
  play: async ({ canvas }) => {
    await openLegal(canvas);
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(canvas.queryByRole("group", { name: "Sentinel legal review" })).toBeNull(),
    );
    const notices = await undoTheRemoval();
    // Its row comes back where it was, with focus on it; its card closed as it was removed.
    await waitFor(() => expect(card(canvas, "legal")).toHaveFocus());
    await expect(
      await notices.findByRole("dialog", { name: "Undone: Removed Sentinel legal review" }),
    ).toBeVisible();
  },
};

/**
 * Under React's StrictMode, which mounts the editor twice as development does, Undo still undoes:
 * the second mount clears the first's "editing has ended" (the authoring walkthrough, problem 1).
 */
export const RemoveThenUndoStrict: Story = {
  name: "Remove then undo, in StrictMode",
  decorators: [
    withShell,
    withToaster,
    (Story) => (
      <StrictMode>
        <Story />
      </StrictMode>
    ),
  ],
  play: async ({ canvas }) => {
    await openLegal(canvas);
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    const notices = await undoTheRemoval();
    await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
    await expect(notices.queryByText(/Not undone/)).toBeNull();
  },
};

/** A move is said with Undo; a later change closes it, so its Undo never undoes another change. */
export const MoveThenEdit: Story = {
  decorators: [withShell, withToaster],
  play: async ({ canvas }) => {
    const open = await openLegal(canvas);
    await userEvent.click(canvas.getByRole("button", { name: "Move up" }));
    const notices = within(document.body);
    await expect(
      await notices.findByRole("dialog", { name: "Moved Sentinel legal review up" }),
    ).toBeVisible();
    await userEvent.type(open.getByRole("textbox", { name: "Name" }), "!");
    await waitFor(() =>
      expect(notices.queryByRole("dialog", { name: "Moved Sentinel legal review up" })).toBeNull(),
    );
  },
};

/**
 * An open step keeps what most steps set in view, its name, kind, who is asked and deadline, as
 * ServiceNow's approval activity does; the rest fold into rows that say what they hold, a value not
 * the default said in the row (A15), as Outcomes says its own.
 */
export const FoldedRows: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
    await userEvent.click(card(canvas, "legal"));
    const open = opened(canvas, "Sentinel legal review");
    for (const [role, name] of [
      ["textbox", "Name"],
      ["combobox", "Kind"],
      ["combobox", "Who is asked"],
      ["combobox", "Due"],
    ] as const)
      await expect(open.getByRole(role, { name })).toBeVisible();
    await expect(open.queryByRole("combobox", { name: "Stage" })).toBeNull();
    const row = (title: string) =>
      open.getByRole("button", { name: new RegExp(`^${title} · `) }).textContent;
    await expect(row("When it applies")).toBe("When it applies · Always");
    await expect(row("Order and stage")).toBe(
      "Order and stage · Sentinel review · after Sentinel documents",
    );
    await expect(row("Who decides")).toBe("Who decides · 1 decision");
    await expect(row("Documents and forms")).toBe("Documents and forms · None");
    await expect(row("Checks")).toBe("Checks · None");
    await userEvent.click(open.getByRole("button", { name: /^Order and stage · / }));
    await expect(open.getByRole("combobox", { name: "Stage" })).toHaveValue("review");
  },
};

/** A problem the server names in a folded row opens that row, the field it names in view. */
export const ProblemOpensItsRow: Story = {
  beforeEach: api(
    [
      [
        /POST .*\/process-check$/,
        () =>
          json(
            400,
            failure("invalid", "Check the fields marked.", {
              issues: [
                {
                  path: ["definition", "requirements", 2, "description"],
                  message: "Sentinel shorten the description.",
                },
              ],
            }),
          ),
      ],
    ],
    { draft: parallel },
  ),
  play: async ({ canvas }) => {
    const legal = () => canvas.getByRole("button", { name: /^Sentinel legal review/ });
    await waitFor(() => expect(legal()).toBeVisible());
    await userEvent.click(legal());
    const open = opened(canvas, "Sentinel legal review");
    await waitFor(() =>
      expect(open.getByRole("textbox", { name: "Description" })).toHaveAccessibleDescription(
        "Sentinel shorten the description.",
      ),
    );
    await expect(open.getByRole("button", { name: /^Description · / })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  },
};

/**
 * "At the same time as" the step above: on, as the legal review is beside the budget review, it
 * waits for what that one waits for; off, it waits for that step, and runs after it.
 */
export const AtTheSameTime: Story = {
  play: async ({ canvas }) => {
    await openLegal(canvas);
    const open = opened(canvas, "Sentinel legal review");
    const same = open.getByRole("checkbox", { name: "At the same time as Sentinel budget review" });
    await expect(same).toBeChecked();
    await userEvent.click(same);
    await waitFor(() =>
      expect(lastDraft()?.requirements.find((r) => r.id === "legal")?.dependsOn).toEqual([
        "budget",
      ]),
    );
    await expect(
      open.getByRole("checkbox", { name: "At the same time as Sentinel budget review" }),
    ).not.toBeChecked();
    await userEvent.click(
      open.getByRole("checkbox", { name: "At the same time as Sentinel budget review" }),
    );
    await waitFor(() =>
      expect(lastDraft()?.requirements.find((r) => r.id === "legal")?.dependsOn).toEqual([
        "documents",
      ]),
    );
  },
};

/** Delete on a closed step removes it, said with Undo as Remove is, and Undo brings it back. */
export const DeleteKey: Story = {
  decorators: [withShell, withToaster],
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
    card(canvas, "legal").focus();
    await userEvent.keyboard("{Delete}");
    await waitFor(() => expect(canvas.queryByRole("button", { name: sentences.legal })).toBeNull());
    await undoTheRemoval();
    await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
  },
};

/** The purchase request with its documents asked of the people invited for its vendor (wave 7). */
const byParty: ProcessDefinition = {
  ...parallel,
  requirements: parallel.requirements.map((r) =>
    r.id === "documents" ? { ...r, assignment: { partyAttribute: "vendor" } } : r,
  ),
};
const partyChecked: ProcessDefinition[] = [];

/**
 * A requirement that asks a party's people offers "Ask for an access code", which the check is sent;
 * one that asks a role does not.
 */
export const AccessCodeForAParty: Story = {
  beforeEach: api(
    [
      [
        /POST .*\/process-check$/,
        (_request, body) => {
          partyChecked.push(body.definition as ProcessDefinition);
          return json(200, {
            findings: [],
            blocking: false,
            sentences: sentinelSentences(byParty),
            outcomes: sentinelOutcomes(byParty),
            changes: [],
            change_parts: [],
            checks_unavailable: null,
            role_holders: {},
            starts_with: null,
          });
        },
      ],
    ],
    { draft: byParty },
  ),
  play: async ({ canvas }) => {
    const named = sentinelSentences(byParty).requirements as Record<"documents" | "legal", string>;
    await waitFor(() => expect(canvas.getByRole("button", { name: named.legal })).toBeVisible());
    await userEvent.click(canvas.getByRole("button", { name: named.legal }));
    await expect(
      (await unfolded(canvas, "Sentinel legal review")).queryByRole("checkbox", {
        name: /^Ask for an access code/,
      }),
    ).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: named.documents }));
    const box = (await unfolded(canvas, "Sentinel documents")).getByRole("checkbox", {
      name: /^Ask for an access code/,
    });
    await expect(box).not.toBeChecked();
    partyChecked.length = 0;
    await userEvent.click(box);
    await expect(box).toBeChecked();
    await waitFor(() =>
      expect(
        partyChecked.at(-1)?.requirements.find((r) => r.id === "documents")?.requireAccessCode,
      ).toBe(true),
    );
  },
};

/**
 * Who is asked counts each role's people in the project (AU-8), as ServiceNow names the approvers a
 * choice reaches, and under it says who is asked now, from the last check.
 */
export const WhoIsAskedCounts: Story = {
  beforeEach: api(
    [
      [
        /POST .*\/process-check$/,
        (_request, body) =>
          json(200, {
            findings: [],
            blocking: false,
            sentences: sentinelSentences(body.definition as ProcessDefinition),
            outcomes: sentinelOutcomes(body.definition as ProcessDefinition),
            changes: [],
            change_parts: [],
            checks_unavailable: null,
            role_holders: {
              Requester: [people.rowan.id],
              Finance: [people.ada.id, people.rowan.id],
              Legal: [people.ada.id],
              Viewer: [],
            },
            starts_with: null,
          }),
      ],
    ],
    { draft: parallel },
  ),
  play: async ({ canvas }) => {
    const fields = await openLegal(canvas);
    const asked = fields.getByRole("combobox", { name: "Who is asked" });
    await waitFor(() =>
      expect(within(asked).getByRole("option", { name: "Legal · 1 person" })).toBeTruthy(),
    );
    await expect(within(asked).getByRole("option", { name: "Finance · 2 people" })).toBeTruthy();
    await expect(within(asked).getByRole("option", { name: "Viewer · no one" })).toBeTruthy();
    await expect(await fields.findByText(/^Asked now:/)).toHaveTextContent(
      "Asked now: Ada Approver",
    );
  },
};
