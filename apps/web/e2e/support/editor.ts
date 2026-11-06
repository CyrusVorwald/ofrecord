import type { DefinitionSentences, Finding } from "@ofrecord/schemas";
import { expect, type Locator, type Page } from "@playwright/test";

// The process editor's parts, as its specs reach them.

/** A part's closed card, or a stage's heading, by the name its sentence opens with. */
export const closed = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}(:| requires|$)`) });
/**
 * Back to the stack and the rail: an open card is a panel over the editor's right side from 1024 px,
 * a sheet narrower, and the whole screen on a phone; its Close closes each.
 */
export async function toStack(page: Page) {
  // A phone's card is a sheet that leaves through an exit (Base UI's data-ending-style): one
  // already leaving is not open, and waiting for its Close would wait for a control that has gone.
  const sheet = page.locator("[data-card-panel]:not([data-ending-style])");
  if ((await sheet.count()) === 0) return;
  // Its close control, by key: an Escape in a field of the card is the field's first, and after a
  // native select the emulated phone's visual viewport can sit off the layout one.
  await sheet.getByRole("button", { name: /^Close / }).focus();
  await page.keyboard.press("Enter");
  await expect(sheet).toHaveCount(0);
}

/** Opens a part's card by its row, from the stack. */
export async function openCard(page: Page, name: string) {
  await toStack(page);
  await closed(page, name).click();
}

/** A part's open card, by its name. */
export const opened = (page: Page, name: string) => page.getByRole("group", { name, exact: true });

/**
 * Opens each folded row of an open step's card (wave 7, authoring A15), so every field is in reach
 * as it was before the rows: a press each, as a person opens the one they need.
 */
export async function unfold(card: Locator) {
  const folded = card.locator('button[aria-expanded="false"]:has(> span[id$="-row"])');
  const opening = card.locator("[data-starting-style], [data-ending-style]");
  while ((await folded.count()) > 0) {
    await folded.first().click();
    // Each row settled before the next is pressed: in a phone's sheet the rows under one that
    // opens move while it grows.
    await expect(opening).toHaveCount(0);
  }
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
  // Escape where focus is, as a person presses it: on a phone the list is a sheet with the field's
  // input in it (a2555452), so pressing it on the card's field under the sheet closed the card too.
  await page.keyboard.press("Escape");
}

/** Adds an empty part with `button`, names it, and answers its open card. */
export async function add(page: Page, button: string, unnamed: string, name: string) {
  await toStack(page);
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

/** What `check-process` answers of a draft: the engine's findings, and a sentence for each part. */
export interface CheckAnswer {
  findings: Finding[];
  sentences: DefinitionSentences;
}

/**
 * The editor's checks of its draft, as the page reads them, so a test asserts the page shows the
 * engine's own sentences rather than pinning them. Start it before the page checks a draft.
 */
export function processChecks(page: Page) {
  // A body the page navigated away from before it was read is no answer, never an unhandled
  // rejection that fails the test.
  const answers: Promise<CheckAnswer | undefined>[] = [];
  page.on("response", (r) => {
    if (r.request().method() !== "POST" || !r.ok()) return;
    if (new URL(r.url()).pathname.endsWith("/process-check"))
      answers.push(r.json().catch(() => undefined));
  });
  return {
    /**
     * Waits until a check holds what `read` finds, the newest first, and returns it: a draft
     * changed back to one already checked is answered from the page's cache, with no request, so
     * the answer the page shows may be an earlier one. The test then asserts the page shows it.
     */
    async until(read: (answer: CheckAnswer) => string | undefined, what: string) {
      let found: string | undefined;
      const now = async () => {
        found = undefined;
        for (const answer of (await Promise.all(answers)).toReversed()) {
          found = answer && read(answer);
          if (found) break;
        }
        return found;
      };
      await expect.poll(now, { message: `the editor's check answers ${what}` }).toBeTruthy();
      return found as string;
    },
    /** The message of the latest check's finding of `code` that names `naming`. */
    finding(code: Finding["code"], naming: string) {
      return this.until(
        (a) => a.findings.find((f) => f.code === code && f.message.includes(naming))?.message,
        `${code} naming ${naming}`,
      );
    },
  };
}
