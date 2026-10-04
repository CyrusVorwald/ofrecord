import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { definitionQueries, PROJECT_ID, purchaseDefinition } from "@/testing/stories";
import { DefinitionView } from "./definition-view";

const meta = {
  title: "Process/Definition view",
  component: DefinitionView,
  args: { definition: purchaseDefinition, projectId: PROJECT_ID },
  parameters: { queries: definitionQueries },
} satisfies Meta<typeof DefinitionView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The facts a row holds, as label and value. */
const facts = (row: HTMLElement) =>
  within(row)
    .getAllByRole("term")
    .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
/** A list's row by the name it shows first. */
const rowOf = (list: string, name: string) =>
  [...within(document.body).getByRole("list", { name: list }).querySelectorAll("li")].find(
    (li) => li.querySelector("span")?.textContent === name,
  ) as HTMLElement;

/**
 * A purchase request, read-only: each requirement with only the fields it sets, its marks muted
 * beside its name, names as authored, and cited policies and asked-for documents by name where
 * known and by slug otherwise.
 */
export const PurchaseRequest: Story = {
  play: async () => {
    const plain = rowOf("Requirements", "Sentinel documents");
    await expect(facts(plain)).toEqual([
      ["Kind", "Submission"],
      ["Who is asked", "ana@example.org, sam@example.org"],
      ["Stage", "Sentinel review"],
    ]);
    await expect(plain.querySelector("p")).toHaveTextContent(/^Sentinel documents$/);
    const every = rowOf("Requirements", "Sentinel budget review");
    await expect(every.querySelector("p")).toHaveTextContent(
      "Sentinel budget reviewMandatoryAdded only when needed",
    );
    await expect(facts(every)).toEqual([
      ["Kind", "Review"],
      ["Who is asked", "Finance"],
      ["Decisions needed", "2"],
      ["Waits for", "Sentinel documents"],
      ["Different decider from", "Sentinel documents"],
      ["Cites", "Sentinel procurement policy, delegation-of-authority"],
      ["Documents", "Sentinel quote, justification"],
      ["Due within (hours)", "72"],
      ["Stage", "Sentinel review"],
      ["Outcomes", "Approve, Reject"],
    ]);
    await expect(facts(rowOf("Stages", "Sentinel review"))).toEqual([
      ["Entered at", "The start"],
      ["Completes at", "Sentinel approved"],
    ]);
    await expect(facts(rowOf("Milestones", "Sentinel approved"))).toEqual([
      ["Requires", "Sentinel budget review"],
      ["Ends the case as", "Approved"],
    ]);
    await expect(facts(rowOf("Milestones", "Sentinel submitted"))).toEqual([
      ["Requires", "Sentinel documents"],
    ]);
  },
};

/** A definition without stages has no Stages section. */
export const NoStages: Story = {
  args: { definition: { ...purchaseDefinition, stages: [] } },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("heading", { name: "Stages" })).toBeNull();
    await expect(canvas.getByRole("heading", { name: "Milestones" })).toBeVisible();
  },
};
