import type { HistoryEntryPublic } from "@ofrecord/schemas";
import type { Locator, Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { cleanUp } from "./support/projects.ts";
import { driveToReviews } from "./support/purchase.ts";

// Changing a case's route from its page as the admin: reassigning, waiving, reopening, adding a
// requirement, removing it, and closing the case, each confirmed by the server before it is sent.

/** The open requirement, named by its heading. */
const opened = (page: Page, name: string | RegExp) => page.getByRole("region", { name });

/** Opens `item` from the requirement's menu, a layer over the page with focus in its form. */
async function choose(page: Page, requirement: string, item: string) {
  await page.getByRole("button", { name: `Actions for ${requirement}` }).click();
  await page.getByRole("menuitem", { name: item }).click();
  return page.getByRole("dialog", { name: item });
}

/** Opens Close case from the case's menu, a dialog with focus in its form. */
async function closeCase(page: Page) {
  await page.getByRole("button", { name: "Case actions" }).click();
  await page.getByRole("menuitem", { name: "Close case" }).click();
  return page.getByRole("dialog", { name: "Close case" });
}

/**
 * Writes the reason, then rests on the act until its confirmation describes it: the pointer on it,
 * and focus, as a phone's tap gives it. On a phone the menu that opened the form is a sheet at the
 * screen's foot, so the pointer may already rest where the act now is, and moving there is no entry.
 */
async function confirmWith(form: Locator, act: string, reason: string, line: RegExp) {
  await form.getByRole("textbox", { name: "Reason" }).fill(reason);
  const button = form.getByRole("button", { name: act });
  await button.hover();
  await button.focus();
  await expect(button).toHaveAccessibleDescription(line);
  return button;
}

test("the admin reassigns, waives, reopens, adds, removes, and closes on a case", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(120_000);
  const requester = await person("requester");
  const run = marker();
  const driven = await driveToReviews({
    requester: requester.ctx,
    marker: run,
    baseURL: origin,
  });
  const admin = await signedIn("admin");
  const casePage = `/projects/purchasing/cases/${driven.caseId}`;
  try {
    // 1. Reassign the pool to Rowan Reviewer, whom the budget review asks now.
    await page.goto(`${casePage}?requirement=budget`);
    const budget = opened(page, "Budget review");
    const heading = (name: string) => page.getByRole("heading", { level: 2, name });
    const reassign = await choose(page, "Budget review", "Reassign");
    await expect(reassign.getByRole("radio", { name: "Whoever the process asks" })).toBeFocused();
    const reassignButton = reassign.getByRole("button", { name: "Reassign" });
    await expect(reassignButton).toHaveAttribute("aria-disabled", "true");
    await reassign.getByRole("radio", { name: "These people" }).check();
    await expect(reassign.getByRole("button", { name: "Remove Rowan Reviewer" })).toBeVisible();
    await expect(reassignButton).toHaveAccessibleDescription(
      "Reassigning Budget review changes only who is asked.",
    );
    await reassignButton.click();
    await expect(reassign).toHaveCount(0);
    await expect(heading("Budget review")).toBeFocused();
    const entries = await api(admin.ctx).get<ListPage<HistoryEntryPublic>>(
      `${driven.casePath}/history?limit=200`,
    );
    const reassigned = entries.items.find((e) => e.command === "reassign");
    expect(reassigned?.sentence, "the reassignment is recorded").toContain(
      "reassigned Budget review to Rowan Reviewer",
    );

    // 2. Waive, its confirmation naming the reason.
    const reason = `Covered by annual budget ${run}`;
    const waive = await choose(page, "Budget review", "Waive");
    await expect(waive.getByRole("textbox", { name: "Reason" })).toBeFocused();
    const waiveButton = await confirmWith(
      waive,
      "Waive",
      reason,
      new RegExp(`^Waiving Budget review .* Reason: ${reason}\\.$`),
    );
    await waiveButton.click();
    await expect(budget.getByText("Waived", { exact: true })).toBeVisible();
    await expect(heading("Budget review")).toBeFocused();

    // 3. Reopen.
    const reopen = await choose(page, "Budget review", "Reopen");
    const reopenButton = await confirmWith(
      reopen,
      "Reopen",
      `Waived in error ${run}`,
      /^Reopening Budget review/,
    );
    await reopenButton.click();
    await expect(budget.getByText("Open", { exact: true })).toBeVisible();
    await expect(heading("Budget review")).toBeFocused();

    // 4. The legal review is mandatory, so it cannot be removed.
    await page.goto(`${casePage}?requirement=legal`);
    await page.getByRole("button", { name: "Actions for Legal review" }).click();
    await expect(page.getByRole("menuitem", { name: "Reassign" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Remove" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // 5. Add a requirement written for this case.
    const name = `Insurance check ${run}`;
    await page.getByRole("button", { name: "Case actions" }).click();
    await page.getByRole("menuitem", { name: "Add step" }).click();
    const add = page.getByRole("dialog", { name: "Add step" });
    await expect(add.getByRole("textbox", { name: "Name" })).toBeFocused();
    await add.getByRole("textbox", { name: "Name" }).fill(name);
    await add.getByRole("radio", { name: "Acknowledgement" }).check();
    await add.getByRole("combobox", { name: "Who is asked" }).selectOption("Legal");
    const addButton = await confirmWith(
      add,
      "Add step",
      `The insurer asks for it ${run}`,
      new RegExp(`^Adding ${name}`),
    );
    await addButton.click();
    await expect(heading(name)).toBeFocused();

    // 6. Remove it again.
    const remove = await choose(page, name, "Remove");
    const removeButton = await confirmWith(
      remove,
      "Remove",
      `Not needed after all ${run}`,
      new RegExp(`^Removing ${name}`),
    );
    await removeButton.click();
    await expect(opened(page, name).getByText("No longer applies", { exact: true })).toBeVisible();
    await expect(heading(name)).toBeFocused();

    // 7. Close the case, now that nothing a command added is open.
    const close = await closeCase(page);
    await expect(close.getByRole("textbox", { name: "Reason" })).toBeFocused();
    const closeReason = `Bought elsewhere ${run}`;
    const closeButton = await confirmWith(
      close,
      "Close case",
      closeReason,
      new RegExp(
        `^Closing Case ${driven.caseNumber} ends it as closed\\. Reason: ${closeReason}\\.$`,
      ),
    );
    await closeButton.click();
    await expect(close).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(page.getByText(/^This case ended on .* as closed\.$/).first()).toBeVisible();

    // The reassignment reads in History as the engine wrote it.
    await page.goto(`${casePage}?tab=history`);
    await expect(page.getByText(reassigned?.sentence as string, { exact: true })).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, driven.casePath);
  }
});

test("Back from an open form returns focus to the control that opened it", async ({
  page,
  adminAtReviews: driven,
}) => {
  await page.goto(`/projects/purchasing/cases/${driven.caseId}?requirement=budget`);
  const remove = await choose(page, "Budget review", "Remove");
  await expect(remove.getByRole("textbox", { name: "Reason" })).toBeFocused();
  await page.goBack();
  await expect(page).not.toHaveURL(/act=/);
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Actions for Budget review" })).toBeFocused();

  await page.goto(`/projects/purchasing/cases/${driven.caseId}`);
  const close = await closeCase(page);
  await expect(close.getByRole("textbox", { name: "Reason" })).toBeFocused();
  await page.goBack();
  await expect(page).not.toHaveURL(/act=/);
  await expect(close).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Case actions" })).toBeFocused();
});

/**
 * Each route command's form keeps what was typed through Escape and through Back (IN-2; review B1),
 * a requirement's and a case's alike, and closing them leaves no Back that does nothing: after
 * every round, one Back leaves the case (review S3). On a phone Back is the sheet's own way out.
 */
test("a route command's form keeps what was typed through Escape and Back, and one Back then leaves", async ({
  page,
  adminAtReviews: driven,
}) => {
  test.slow();
  const casePage = `/projects/purchasing/cases/${driven.caseId}`;
  await page.goto("/inbox");
  await page.goto(`${casePage}?requirement=budget`);
  const menu = page.getByRole("button", { name: "Actions for Budget review" });
  await menu.click();
  // Read once the menu shows: `allTextContents` does not wait, so a read before the menu opened would
  // give no items, and the rounds below would check no form and still pass. Its items come
  // together, so once the first shows they all do; the list is the budget review's own.
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  const items = await page.getByRole("menuitem").allTextContents();
  expect(items).toEqual(["Reassign", "Waive", "Remove"]);
  await page.keyboard.press("Escape");
  const reasonOf = async (open: () => Promise<void>, name: string) => {
    await open();
    const reason = page.getByRole("dialog", { name }).getByRole("textbox", { name: "Reason" });
    await expect(reason).toBeVisible();
    return reason;
  };
  const kept = async (open: () => Promise<void>, name: string) => {
    const typed = `kept for ${name}`;
    await (await reasonOf(open, name)).fill(typed);
    await page.keyboard.press("Escape");
    await expect(await reasonOf(open, name)).toHaveValue(typed);
    await page.goBack();
    await expect(page).not.toHaveURL(/act=/);
    await expect(await reasonOf(open, name)).toHaveValue(typed);
    // Kept on the server as the reader's unsent words, so a reload opens it with them (R2-S4).
    await page.reload();
    await expect(
      page.getByRole("dialog", { name }).getByRole("textbox", { name: "Reason" }),
    ).toHaveValue(typed);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name })).toHaveCount(0);
  };
  for (const item of items.filter((i) => i !== "Reassign"))
    await kept(async () => {
      await menu.click();
      await page.getByRole("menuitem", { name: item }).click();
    }, item);

  // Reassign keeps its choice the same way.
  const reassign = async () => {
    await menu.click();
    await page.getByRole("menuitem", { name: "Reassign" }).click();
    return page.getByRole("dialog", { name: "Reassign" });
  };
  await (await reassign()).getByRole("radio", { name: "These people" }).check();
  await page.keyboard.press("Escape");
  await expect((await reassign()).getByRole("radio", { name: "These people" })).toBeChecked();
  await page.keyboard.press("Escape");

  // A case's form, over the requirement it opened from.
  await kept(async () => {
    await page.getByRole("button", { name: "Case actions" }).click();
    await page.getByRole("menuitem", { name: "Close case" }).click();
  }, "Close case");
  await expect(page).toHaveURL(new RegExp(`${driven.caseId}\\?requirement=budget$`));

  // Every round took back its own entry: one Back leaves the case.
  await page.goBack();
  await expect(page).toHaveURL(/\/inbox$/);
});

/**
 * An applied command takes back the entry its form's opening pushed (review R2-S1): once Waive is
 * sent, one Back leaves the case, never a step that changes nothing.
 */
test("an applied route command leaves no Back behind", async ({ page, adminAtReviews: driven }) => {
  const casePage = `/projects/purchasing/cases/${driven.caseId}`;
  await page.goto("/inbox");
  await page.goto(`${casePage}?requirement=budget`);
  const waive = await choose(page, "Budget review", "Waive");
  const act = await confirmWith(waive, "Waive", "Covered elsewhere", /^Waiving Budget review/);
  await act.click();
  await expect(waive).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${driven.caseId}\\?requirement=budget$`));
  await expect(page.getByRole("heading", { level: 2, name: "Budget review" })).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/\/inbox$/);
});
