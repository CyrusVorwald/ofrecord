import type { ProcessDefinition } from "@ofrecord/schemas";
import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import {
  editorApi as api,
  purchaseDefinition,
  purchasing,
  editorQueries as queries,
  sentinelSentences,
} from "@/testing/stories";
import { EditProcess } from "./editor";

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

const meta = {
  title: "Process/Requirement card",
  component: EditProcess,
  args: { project: purchasing(), slug: "purchase-request" },
  parameters: { layout: "fullscreen", queries: queries() },
  beforeEach: api([], { draft: parallel }),
  decorators: [
    (Story) => (
      <SidebarProvider>
        <div className="flex w-full flex-col">
          <Story />
        </div>
      </SidebarProvider>
    ),
  ],
} satisfies Meta<typeof EditProcess>;
export default meta;
type Story = StoryObj<typeof meta>;

const card = (canvas: ReturnType<typeof within>, id: keyof typeof sentences) =>
  canvas.getByRole("button", { name: sentences[id] });
const opened = (canvas: ReturnType<typeof within>, name: string) =>
  within(canvas.getByRole("group", { name }));

/** Closed, each card is its sentence, and the keys move through the cards in the stack's order. */
export const Closed: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "legal")).toBeVisible());
    card(canvas, "documents").focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(card(canvas, "budget")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(card(canvas, "legal")).toHaveFocus();
    await expect(card(canvas, "documents")).toHaveAttribute("tabindex", "-1");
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
