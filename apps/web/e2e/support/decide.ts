import { expect, type Locator, type Page } from "@playwright/test";

// Deciding through the decision bar (docs/client-architecture.md, The Case page): Approve on one
// press once confirmed; an Outcome that takes words opens its layer, a popover above its button
// or a phone's sheet, holding the reason, the asks, its confirmation, and its send.

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * An Outcome's button in the decision's row, whatever count of asks its label carries; the row is
 * the decision's own, not a layer drawn over it.
 */
export const outcomeButton = (scope: Page | Locator, outcome: string) =>
  ("goto" in scope ? scope.locator("#decision") : scope).getByRole("button", {
    name: new RegExp(`^${escaped(outcome)}( · \\d+ asks?)?$`),
  });

/**
 * Opens `outcome`'s layer from its button in `scope` and returns it, its reason focused; "Add a
 * note" opens the satisfying Outcome's, named `title`.
 */
export async function openDecision(
  page: Page,
  outcome: string,
  scope: Page | Locator = page,
  title = outcome,
) {
  await outcomeButton(scope, outcome).click();
  const layer = page.getByRole("dialog", { name: title });
  await expect(layer).toBeVisible();
  await expect(layer.getByRole("textbox", { name: "Reason" })).toBeFocused();
  return layer;
}

/** The send in an open layer, once its confirmation shows ("Checking…" until then). */
export async function sendOf(layer: Locator, outcome: string) {
  const send = layer.getByRole("button", { name: outcome, exact: true });
  await expect(send).toHaveAccessibleDescription(/\S/);
  return send;
}

/**
 * An Outcome's button in the row by its Outcome, as a test reads its label while a phone's sheet
 * holds the page inert (a sheet is modal, so the row is out of the accessibility tree meanwhile).
 */
export const rowButton = (page: Page, outcome: string) =>
  page.locator(`#decision [data-outcome="${outcome}"]`);

/** A candidate's row in a Return's layer, opening "More asks" first when it is folded there. */
export async function askRow(layer: Locator, name: RegExp) {
  const asks = layer.getByRole("region", { name: "Asks" });
  const row = asks.getByRole("checkbox", { name });
  if (!(await row.isVisible())) {
    const more = asks.getByRole("button", { name: /^More asks/ });
    if ((await more.getAttribute("aria-expanded")) === "false") await more.click();
  }
  await expect(row).toBeVisible();
  return row;
}

/**
 * The label an Outcome's button shows, less the widest form it keeps hidden for its width; read
 * from the page, since a phone's modal sheet hides the row from the accessibility tree.
 */
export const shownLabel = (page: Page, outcome: string) =>
  rowButton(page, outcome).evaluate((button) => (button as HTMLElement).innerText.trim());
