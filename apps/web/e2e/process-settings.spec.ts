import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { savedDefinition } from "./support/drafts.ts";
import { choose, opened } from "./support/editor.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";

// Every requirement setting the process editor once left to the API (wave 7, AUT-X2), each edited
// in its card, saved, and read back from the saved version, in a project of the test's own.

/** On a phone an open card is a sheet over the editor: closed before what lies under it is pressed. */
async function closeSheet(page: Page) {
  if (!phone(page)) return;
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("each requirement setting is edited in its card and saved: whom it asks by name, its outcomes with a return and a condition, its evidence, sign-in and hand-off, and what a change does, the process's own too", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Settings ${marker()}`);
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await expect(page.getByText(/through the API/)).toHaveCount(0);

    // The process's own impact policy, in the Process settings card after the milestones (AU-7).
    await page.getByRole("button", { name: /^Process settings: / }).click();
    await page.getByRole("button", { name: /^When a case changes/ }).click();
    await page
      .getByRole("combobox", { name: "When new evidence replaces evidence a decision named" })
      .first()
      .selectOption("keep");

    await closeSheet(page);

    // Legal review: asked of people by name, its outcomes, evidence, sign-in, hand-off, impact.
    await page.getByRole("button", { name: /^Legal review: / }).click();
    const legal = opened(page, "Legal review");
    await legal.getByRole("combobox", { name: "Who is asked" }).selectOption({
      label: "People by name",
    });
    await choose(page, legal, "People", "Avery Admin");
    await choose(page, legal, "Documents", "Quote");

    await page.getByRole("button", { name: /^Outcomes/ }).click();
    const outcomes = page.getByRole("list", { name: "Outcomes" });
    await expect(outcomes.getByRole("textbox", { name: /^Name of outcome/ })).toHaveCount(2);
    await choose(page, outcomes, "What Return sends back", "Quote");
    await page.getByRole("button", { name: "Actions for Approve" }).click();
    await page.getByRole("menuitem", { name: "Add a condition" }).click();
    const condition = page.getByRole("group", { name: "The condition of Approve" });
    await condition.getByRole("textbox", { name: "Hint" }).fill("Name the signed contract.");
    await condition.getByRole("combobox", { name: "Who provides it" }).selectOption("Requester");
    await condition.getByRole("combobox", { name: "Who verifies it" }).selectOption("Legal");

    await page.getByRole("button", { name: /^Evidence before deciding/ }).click();
    await page.getByRole("spinbutton", { name: "Items of evidence, at least" }).fill("2");
    await page.getByRole("spinbutton", { name: "Quote, at least" }).fill("2");

    await page.getByRole("button", { name: /^Email and sign-in/ }).click();
    await page.getByRole("checkbox", { name: "Sign in to decide from an email" }).check();
    await page
      .getByRole("checkbox", { name: "The person asked may hand it to someone else" })
      .check();

    await page.getByRole("button", { name: /^When the case changes/ }).click();
    await legal
      .getByRole("combobox", { name: "When a fact a decision rests on changes" })
      .selectOption("keep");

    await closeSheet(page);
    const save = page.getByRole("button", { name: "Publish version 2" });
    await expect(save).not.toHaveAttribute("aria-disabled", "true", { timeout: 15_000 });
    await expectNoAxeViolations(page);
    await save.click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);

    const saved = await savedDefinition(admin.ctx, slug);
    const r = saved.requirements.find((x) => x.name === "Legal review");
    expect(r?.assignment).toEqual({ members: ["admin@example.com"] });
    expect(r?.outcomes).toEqual([
      {
        name: "Approve",
        effect: "satisfies_with_condition",
        condition: {
          text: "Name the signed contract.",
          owner: { role: "Requester" },
          verifier: { role: "Legal" },
          blocks: { closure: true },
        },
      },
      { name: "Return", effect: "returns", returns: ["documents"] },
    ]);
    expect(r?.requires).toMatchObject({
      evidence: { min: 2 },
      documents: [{ type: "quote", min: 2 }],
    });
    expect(r?.requireSignIn).toBe(true);
    expect(r?.reassignableByAssignee).toBe(true);
    expect(saved.impact).toEqual({
      onEvidenceSuperseded: "keep",
      perRequirement: { [r?.id as string]: { onFactChange: "keep" } },
    });
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

/**
 * Opens the process settings in a project of the test's own, chooses own reminders and types 0 in
 * At most, then runs `then` with the Reminders select and At most.
 */
async function withCapZero(
  page: Page,
  admin: { ctx: APIRequestContext },
  then: (reminders: Locator, most: Locator) => Promise<void>,
) {
  const { slug } = await projectWithTemplate(admin.ctx, `Reminders ${marker()}`);
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await page.getByRole("button", { name: /^Process settings: / }).click();
    const reminders = page.getByRole("combobox", { name: "Reminders" });
    await reminders.selectOption("own");
    const most = page.getByRole("spinbutton", { name: "At most" });
    await most.fill("0");
    await expect(reminders).toHaveValue("own");
    await then(reminders, most);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
}

test("a 0 typed in At most, then one press on When a case changes, opens it and says None (quality web-17, a)", async ({
  page,
  signedIn,
}) => {
  await withCapZero(page, await signedIn("admin"), async (reminders, most) => {
    // One real press, hit-tested where the disclosure stands while the fields are still open.
    const disclosure = page.getByRole("button", { name: /^When a case changes/ });
    await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(reminders).toHaveValue("none");
    await expect(most).toHaveCount(0);
  });
});

/**
 * A press on a field's label after a typed 0 moves focus into that field, and the four fields stay:
 * the label cannot take focus, so focus passes through the page on its way (quality web-17, a).
 */
const labelKeepsTheFields =
  (press: (label: Locator) => Promise<void>) =>
  async ({
    page,
    signedIn,
  }: {
    page: Page;
    signedIn: (username: string) => Promise<{ ctx: APIRequestContext }>;
  }) => {
    await withCapZero(page, await signedIn("admin"), async (reminders, most) => {
      await press(page.getByText("Warn business days before", { exact: true }));
      await expect(
        page.getByRole("spinbutton", { name: "Warn business days before" }),
      ).toBeFocused();
      await expect(reminders).toHaveValue("own");
      await expect(most).toBeVisible();
    });
  };

test(
  "a 0 typed in At most, then a press on Warn business days before's label, moves into that field and keeps the four (quality web-17, a)",
  labelKeepsTheFields((label) => label.click()),
);

test(
  "a 0 typed in At most, then a tap on Warn business days before's label, moves into that field and keeps the four (quality web-17, a)",
  { tag: "@phone" },
  labelKeepsTheFields((label) => label.tap()),
);
