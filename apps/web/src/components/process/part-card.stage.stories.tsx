import type { ProcessDefinition } from "@ofrecord/schemas";
import type { StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import {
  editorApi as api,
  editorMeta,
  opened,
  purchaseDefinition,
  purchaseSentences,
  sentinelOutcomes,
  sentinelSentences,
} from "@/testing/stories";

/** The purchase request with a second stage, empty, entered at the submitted milestone. */
const staged: ProcessDefinition = {
  ...purchaseDefinition,
  stages: [
    ...(purchaseDefinition.stages ?? []),
    {
      id: "sign-off",
      name: "Sentinel sign-off",
      requirements: [],
      entersWhen: "submitted",
      completesAt: "approved",
    },
  ],
};
const sentences = sentinelSentences(staged).stages as Record<"review" | "sign-off", string>;

const meta = { title: "Process/Stage header", ...editorMeta(api([], { draft: staged })) };
export default meta;
type Story = StoryObj<typeof meta>;

const header = (canvas: ReturnType<typeof within>, name: string) =>
  canvas.getByRole("button", { name });

/**
 * A stage's heading is its name over its sentence; pressed, it opens in place into its fields with
 * focus on its name, and Escape closes it and returns focus to it.
 */
export const Opens: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText(sentences["sign-off"])).toBeVisible());
    await expect(
      canvas.getByRole("heading", { name: "Sentinel review", level: 2 }),
    ).toBeInTheDocument();
    await userEvent.click(header(canvas, "Sentinel sign-off"));
    const fields = opened(canvas, "Sentinel sign-off");
    await waitFor(() => expect(fields.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await expect(fields.getByRole("combobox", { name: "Entered at" })).toHaveValue("submitted");
    await expect(fields.getByRole("combobox", { name: "Completes at" })).toHaveValue("approved");
    await expect(
      canvas.getByText("A requirement joins this stage by its own Stage field."),
    ).toBeVisible();
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Entered at" }), "");
    await expect(
      within(fields.getByRole("combobox", { name: "Entered at" })).getByRole("option", {
        name: "The start",
      }),
    ).toHaveProperty("selected", true);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(header(canvas, "Sentinel sign-off")).toHaveFocus());
  },
};

/**
 * A stage that holds no requirement can be removed, and focus goes to the stage before it; one that
 * holds requirements cannot. Move up reorders the stages and keeps focus where it can move again.
 */
export const RemoveAndMove: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(header(canvas, "Sentinel review")).toBeVisible());
    await userEvent.click(header(canvas, "Sentinel review"));
    await expect(
      opened(canvas, "Sentinel review").queryByRole("button", { name: "Remove" }),
    ).toBeNull();
    await userEvent.click(header(canvas, "Sentinel sign-off"));
    await userEvent.click(canvas.getByRole("button", { name: "Move up" }));
    const headings = () =>
      canvas.getAllByRole("heading", { level: 2 }).map((h) => h.textContent ?? "");
    await waitFor(() =>
      expect(headings().indexOf("Sentinel sign-off")).toBeLessThan(
        headings().indexOf("Sentinel review"),
      ),
    );
    await expect(canvas.getByRole("button", { name: "Move down" })).toHaveFocus();
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(header(canvas, "Sentinel review")).toHaveFocus());
    await expect(canvas.queryByText("Sentinel sign-off")).toBeNull();
  },
};

/**
 * Add stage, at the end of the stages, adds an empty stage opened with focus on its name; the check
 * marks the milestone it still needs at its field.
 */
export const AddStage: Story = {
  beforeEach: api(
    [
      [
        /POST .*\/process-check$/,
        (_request, body) =>
          (body.definition as ProcessDefinition).stages?.length === 3
            ? json(
                400,
                failure("invalid", "Check the fields marked.", {
                  issues: [
                    {
                      path: ["definition", "stages", 2, "completesAt"],
                      message: "Sentinel choose a milestone.",
                    },
                  ],
                }),
              )
            : json(200, {
                findings: [],
                blocking: false,
                sentences: sentinelSentences(staged),
                outcomes: sentinelOutcomes(staged),
                changes: [],
                change_parts: [],
                checks_unavailable: null,
                starts_with: null,
                role_holders: {},
              }),
      ],
    ],
    { draft: staged },
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add stage" }));
    const added = opened(canvas, "Unnamed stage");
    await waitFor(() => expect(added.getByRole("textbox", { name: "Name" })).toHaveFocus());
    const completes = added.getByRole("combobox", { name: "Completes at" });
    await expect(completes).toHaveValue("");
    await waitFor(() =>
      // The contract's own words, found in the browser (owner, 24 October).
      expect(completes).toHaveAccessibleDescription("Choose a milestone."),
    );
  },
};

/**
 * With no milestone, a stage has nothing to complete at, so the editor says what comes first; the
 * last stage removed, focus goes to Add milestone.
 */
export const NoMilestones: Story = {
  beforeEach: api([], {
    draft: {
      ...purchaseDefinition,
      stages: [{ id: "empty", name: "Sentinel empty", requirements: [], completesAt: "" }],
      milestones: [],
    },
  }),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Sentinel empty" }));
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Add milestone" })).toHaveFocus(),
    );
    await expect(
      canvas.getByText("Stages complete at a milestone. Add a milestone first."),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Add stage" })).toBeNull();
  },
};

/** The stage's sentence as its version saved it, before the check answers. */
export const SavedSentence: Story = {
  beforeEach: api([[/POST .*\/process-check$/, () => new Promise<Response>(() => {})]]),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(purchaseSentences.stages.review)).toBeVisible();
  },
};
