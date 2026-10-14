import type { ProcessDefinition } from "@ofrecord/schemas";
import type { StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { attributeList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  editorApi as api,
  attributeRow,
  editorMeta,
  editorQueries,
  OBJECT_ID,
  opened,
  PROCESS_ID,
  page,
  purchaseDefinition,
  sentinelSentences,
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
    await userEvent.keyboard("{Home}");
    await expect(canvas.getByRole("button", { name: "Sentinel review" })).toHaveFocus();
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
    const fields = opened(canvas, "Sentinel budget review");
    await expect(fields.getByRole("textbox", { name: "Name" })).toHaveFocus();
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
    await expect(canvas.getByText("Approve, Reject")).toBeVisible();
    await expect(
      canvas.getByText("Some settings of this requirement are edited through the API."),
    ).toBeVisible();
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
    await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
    await userEvent.click(card(canvas, "legal"));
    const fields = opened(canvas, "Sentinel legal review");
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
    await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
    await userEvent.click(card(canvas, "legal"));
    const fields = opened(canvas, "Sentinel legal review");
    await expect(fields.queryByRole("combobox", { name: "May be added by" })).toBeNull();
    await userEvent.click(fields.getByRole("checkbox", { name: "Added only when needed" }));
    await userEvent.click(fields.getByRole("combobox", { name: "May be added by" }));
    await userEvent.click(within(document.body).getByRole("option", { name: "Requester" }));
    await expect(await fields.findByRole("button", { name: "Remove Requester" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("listbox")).toBeNull());
  },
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
        return json(200, { findings: [], blocking: false, sentences: sentinelSentences(parallel) });
      },
    ],
  ],
  { draft: parallel },
);
/** Budget review's card opened, with `checked` emptied. */
async function openBudget(canvas: Parameters<typeof card>[0]) {
  checked.length = 0;
  await waitFor(() => expect(card(canvas, "budget")).toBeVisible());
  await userEvent.click(card(canvas, "budget"));
  return opened(canvas, "Sentinel budget review");
}

/**
 * A review already left so in the version the draft is edited from says nothing: anyone may save
 * it so. Checked, the check is sent the rule.
 */
export const SeparationFromSubmitter: Story = {
  beforeEach: checking,
  play: async ({ canvas }) => {
    checked.length = 0;
    await waitFor(() => expect(card(canvas, "budget")).toBeVisible());
    await userEvent.click(card(canvas, "budget"));
    const fields = opened(canvas, "Sentinel budget review");
    const rule = fields.getByRole("checkbox", {
      name: "Not decided by the person who submitted the case",
    });
    await expect(rule).not.toBeChecked();
    await expect(fields.queryByText("Only an organization owner can turn this off.")).toBeNull();
    await userEvent.click(rule);
    const budget = () => checked.at(-1)?.requirements.find((r) => r.id === "budget");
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
    const budget = () => checked.at(-1)?.requirements.find((r) => r.id === "budget");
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
    await waitFor(() => expect(card(canvas, "budget")).toBeVisible());
    await userEvent.click(card(canvas, "budget"));
    const fields = opened(canvas, "Sentinel budget review");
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
    const budget = () => checked.at(-1)?.requirements.find((r) => r.id === "budget");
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
 * Business days: the count is sent as typed, and a deadline after a date may move to the next
 * business day; changing the kind clears the other.
 */
export const DueInBusinessDays: Story = {
  beforeEach: checking,
  play: async ({ canvas }) => {
    checked.length = 0;
    await waitFor(() => expect(card(canvas, "budget")).toBeVisible());
    await userEvent.click(card(canvas, "budget"));
    const fields = opened(canvas, "Sentinel budget review");
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Due" }), "business");
    await userEvent.type(fields.getByRole("spinbutton", { name: "Due within business days" }), "5");
    const budget = () => checked.at(-1)?.requirements.find((r) => r.id === "budget");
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
    const budget = () => checked.at(-1)?.requirements.find((r) => r.id === "budget");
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

/** An escalation to named members is shown and kept, edited only through the API. */
export const EscalationToMembers: Story = {
  beforeEach: api([], {
    draft: withBudget({ escalation: { afterHours: 48, to: { members: ["kim@example.org"] } } }),
  }),
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "budget")).toBeVisible());
    await userEvent.click(card(canvas, "budget"));
    const fields = opened(canvas, "Sentinel budget review");
    await expect(fields.getByText("kim@example.org")).toBeVisible();
    await expect(fields.getByText("Edited through the API.")).toBeVisible();
    await expect(fields.queryByRole("combobox", { name: "Escalate to" })).toBeNull();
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
    await waitFor(() => expect(card(canvas, "budget")).toBeVisible());
    await userEvent.click(card(canvas, "budget"));
    const fields = opened(canvas, "Sentinel budget review");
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
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "budget")).toBeVisible());
    await userEvent.click(card(canvas, "budget"));
    const fields = opened(canvas, "Sentinel budget review");
    await expect(fields.getByRole("combobox", { name: "Due after" })).toHaveValue("accepted");
    await expect(
      fields.getByRole("spinbutton", { name: "Hours after it is overdue" }),
    ).toBeVisible();
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
  },
};

/** A requirement that names its people shows them, edited only through the API. */
export const Members: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "documents")).toBeVisible());
    await userEvent.click(card(canvas, "documents"));
    await expect(canvas.getByText("ana@example.org, sam@example.org")).toBeVisible();
    await expect(canvas.getByText("Edited through the API.")).toBeVisible();
    await expect(
      opened(canvas, "Sentinel documents").queryByRole("combobox", { name: "Who is asked" }),
    ).toBeNull();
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
    await expect(await canvas.findByText("Sentinel counsel: sentinel review.")).toBeVisible();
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
    await userEvent.click(
      canvas.getByRole("button", { name: "Add requirement to Sentinel review" }),
    );
    const added = opened(canvas, "Unnamed requirement");
    await waitFor(() => expect(added.getByRole("textbox", { name: "Name" })).toHaveFocus());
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
    const waits = () =>
      opened(canvas, "Sentinel legal review").getByRole("combobox", { name: "Waits for" });
    await userEvent.click(waits());
    await userEvent.click(
      within(document.body).getByRole("option", { name: "Sentinel budget review" }),
    );
    await waitFor(() => expect(waits()).toHaveFocus());
    await expect(waits()).toHaveAttribute("aria-expanded", "true");
    await expect(
      opened(canvas, "Sentinel legal review").getByRole("button", {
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
