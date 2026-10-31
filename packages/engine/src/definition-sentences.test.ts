import { describe, expect, it } from "vitest";
import { definitionChanges } from "./definition-changes.ts";
import { definitionSentences } from "./definition-sentences.ts";
import { purchaseRequest, references, withRequirement } from "./fixtures/purchase-request.ts";

/** A requirement an App decides (ADR 0014), named by the installation's name, not its slug. */
describe("an App a requirement asks", () => {
  const byApp = withRequirement("documents", { assignment: { app: "expense-sync" } });
  const apps = [{ slug: "expense-sync", name: "Expense sync" }];

  it("is said by its name where the App is installed", () => {
    expect(definitionSentences(byApp, { ...references, apps }).requirements.documents).toContain(
      "the app Expense sync",
    );
    expect(definitionChanges(purchaseRequest, byApp, { ...references, apps })).toContain(
      "Quote is now asked of the app Expense sync.",
    );
  });

  it("keeps its slug where no installation names it", () => {
    expect(definitionSentences(byApp, references).requirements.documents).toContain(
      "the app expense-sync",
    );
  });
});
