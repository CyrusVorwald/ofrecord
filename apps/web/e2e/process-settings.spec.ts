import type { Page } from "@playwright/test";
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
