import { expect, type Locator, type Page } from "@playwright/test";

// The process editor's parts, as its specs reach them.

/** A part's closed card, or a stage's heading, by the name its sentence opens with. */
export const closed = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}(:| requires|$)`) });
/** A part's open card, by its name. */
export const opened = (page: Page, name: string) => page.getByRole("group", { name, exact: true });

/**
 * Opens each folded row of an open step's card (wave 7, authoring A15), so every field is in reach
 * as it was before the rows: a press each, as a person opens the one they need.
 */
export async function unfold(card: Locator) {
  const folded = card.locator('button[aria-expanded="false"]:has(> span[id$="-row"])');
  while ((await folded.count()) > 0) await folded.first().click();
  return card;
}

/** Chooses each option in a card's chip list by its label, then closes the list. */
export async function choose(page: Page, card: Locator, label: string, ...options: string[]) {
  const input = card.getByRole("combobox", { name: label, exact: true });
  if (!(await input.isVisible())) await unfold(card);
  for (const option of options) {
    await input.click();
    await page.getByRole("option", { name: option, exact: true }).click();
  }
  await input.press("Escape");
}

/** Adds an empty part with `button`, names it, and answers its open card. */
export async function add(page: Page, button: string, unnamed: string, name: string) {
  await page.getByRole("button", { name: button, exact: true }).click();
  const field = opened(page, unnamed).getByRole("textbox", { name: "Name" });
  await expect(field).toBeFocused();
  await field.fill(name);
  return opened(page, name);
}

/** Adds a step of `kind` that asks `role` with `button`, and answers its open card, unfolded. */
export async function addRequirement(
  page: Page,
  name: string,
  kind: string,
  role: string,
  button = "Add step",
) {
  const card = await add(page, button, "Unnamed step", name);
  await card.getByRole("combobox", { name: "Kind" }).selectOption({ label: kind });
  await card.getByRole("combobox", { name: "Who is asked" }).selectOption(role);
  return await unfold(card);
}
