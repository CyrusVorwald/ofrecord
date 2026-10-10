import type { ProcessDefinition } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { purchaseDefinition, purchaseSentences } from "@/testing/stories";
import { DefinitionView } from "./definition-view";

const meta = {
  title: "Process/Definition view",
  component: DefinitionView,
  args: { definition: purchaseDefinition, sentences: purchaseSentences },
} satisfies Meta<typeof DefinitionView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A group of the stack by its heading: its tiers, each its cards, split where a tier breaks. */
const cardsOf = (name: string) =>
  [...(within(document.body).getByRole("region", { name }).children[1]?.children ?? [])].reduce<
    Element[][]
  >(
    (tiers, card) => {
      if (card.getAttribute("aria-hidden")) tiers.push([]);
      else tiers.at(-1)?.push(card);
      return tiers;
    },
    [[]],
  );
const tiersOf = (name: string) => cardsOf(name).map((tier) => tier.map((card) => card.textContent));
/** The top edges of the second tier's two cards. */
const secondTier = () =>
  (cardsOf("Sentinel review")[1] ?? []).map((card) => card.getBoundingClientRect().top);

/**
 * A purchase request, read-only, as a stack: its stage's name over the stage's sentence, the
 * documents first and the review that waits for them after, each card the server's sentence; then
 * the milestones, each its sentence.
 */
export const PurchaseRequest: Story = {
  play: async ({ canvas }) => {
    const review = canvas.getByRole("region", { name: "Sentinel review" });
    await expect(within(review).getByText(purchaseSentences.stages.review)).toBeVisible();
    await expect(tiersOf("Sentinel review")).toEqual([
      [purchaseSentences.requirements.documents],
      [purchaseSentences.requirements.budget],
    ]);
    const milestones = within(canvas.getByRole("region", { name: "Milestones" }));
    await expect(milestones.getAllByRole("listitem").map((m) => m.textContent)).toEqual([
      purchaseSentences.milestones.submitted,
      purchaseSentences.milestones.approved,
    ]);
    await expect(canvas.queryByRole("region", { name: "No stage" })).toBeNull();
  },
};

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
    {
      id: "loose",
      name: "Sentinel loose check",
      kind: "acknowledgement",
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

/**
 * Two reviews that wait only for the documents sit side by side from 768 px, and a requirement in
 * no stage comes first, under "No stage". A part the server has no sentence for yet, as
 * in a version saved before sentences were kept, reads its name.
 */
export const ParallelAndLoose: Story = {
  args: { definition: parallel, sentences: undefined },
  globals: { viewport: { value: "tablet" } },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("region").length).toBe(3);
    await expect(tiersOf("No stage")).toEqual([["Sentinel loose check"]]);
    await expect(tiersOf("Sentinel review")).toEqual([
      ["Sentinel documents"],
      ["Sentinel budget review", "Sentinel legal review"],
    ]);
    const [budget, legal] = secondTier();
    await expect(budget).toBe(legal);
  },
};

/** A version with no stages lists its requirements under "Requirements", in tiers as staged ones are. */
export const Unstaged: Story = {
  args: { definition: { ...purchaseDefinition, stages: undefined } },
  play: async ({ canvas }) => {
    await expect(tiersOf("Requirements")).toEqual([
      [purchaseSentences.requirements.documents],
      [purchaseSentences.requirements.budget],
    ]);
    await expect(canvas.queryByRole("region", { name: "No stage" })).toBeNull();
    await expect(canvas.queryByRole("region", { name: "Rule tables" })).toBeNull();
  },
};

const risk = {
  id: "risk",
  name: "Sentinel vendor risk",
  inputs: [{ attribute: "amount" }],
  output: { name: "Risk" },
  rules: [{ when: [[{ op: ">=" as const, value: 25000 }]], result: "high" }],
};

/**
 * Rule tables, set through the API, are listed after the milestones, each read by the engine's
 * sentence, or by its name while a draft's check has not answered, as when a 400 stands.
 */
export const RuleTables: Story = {
  args: {
    definition: {
      ...purchaseDefinition,
      tables: [risk, { ...risk, id: "older", name: "Sentinel older risk" }],
    },
    sentences: {
      ...purchaseSentences,
      tables: { risk: "Sentinel vendor risk: a rule table giving Risk from Amount." },
    },
  },
  play: async ({ canvas }) => {
    const tables = within(canvas.getByRole("region", { name: "Rule tables" }));
    await expect(tables.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Sentinel vendor risk: a rule table giving Risk from Amount.",
      "Sentinel older risk",
    ]);
  },
};
