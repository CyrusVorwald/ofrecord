import type { Locator, TestInfo } from "@playwright/test";
import { closed, opened } from "./support/editor.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { expectStill } from "./support/stability.ts";

// Building a step, a form and an object within the presses the authoring walkthrough set (wave 7
// p2-authoring part 2: authoring A15, A23, A35 to A37), each test in a project of its own.

const desktopOnly = (testInfo: TestInfo) =>
  test.skip(testInfo.project.name !== "desktop", "The authoring pages are walked on the desktop.");

/**
 * Chooses `label` in a native select as a person does, a press to open it and one to choose:
 * Playwright's selectOption fires neither, so the choice is counted here.
 */
async function pick(select: Locator, option: string | { value: string }) {
  await select.click();
  await select.selectOption(typeof option === "string" ? { label: option } : option);
  await select.page().evaluate(() => {
    if (window.__presses) window.__presses.pointer += 1;
  });
}

test("Task 4's approval is a step of its own within 16 presses, and the open card holds still as it is set", async ({
  page,
  signedIn,
}, testInfo) => {
  desktopOnly(testInfo);
  test.slow();
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Approval ${marker()}`);
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await expect(page.locator("#editor-heading")).toBeVisible();
    const card = opened(page, "Manager approval");
    const name = card.getByRole("textbox", { name: "Name" });
    let top: number | undefined;
    // Its place under the page's heading, in the same scrolling column, so a scroll to reach a
    // field is not taken for a move.
    const placeOf = () =>
      name.evaluate(
        (el) =>
          el.getBoundingClientRect().top -
          (document.getElementById("editor-heading")?.getBoundingClientRect().top ?? 0),
      );
    const presses = await expectPresses(
      page,
      async () => {
        await page.getByRole("button", { name: "Add step to Decision", exact: true }).click();
        await expect(opened(page, "Unnamed step").getByRole("textbox", { name: "Name" })).toBeFocused();
        await page.keyboard.type("Manager approval");
        top = await placeOf();
        const SP = "/private/tmp/claude-501/-Users-cyrusvorwald-dev/645d4293-d227-47aa-aa63-30b8a5f787a8/scratchpad/";
        const html1 = await page.locator("main").innerHTML();
        await page.screenshot({ path: SP + "s1.png" });
        await page.waitForTimeout(2500);
        await page.screenshot({ path: SP + "s2.png" });
        const html2 = await page.locator("main").innerHTML();
        (await import("node:fs")).writeFileSync(SP + "h1.html", html1);
        (await import("node:fs")).writeFileSync(SP + "h2.html", html2);
        console.log("PLACE after wait", await placeOf(), top);
        await pick(card.getByRole("combobox", { name: "Kind" }), "Approval");
        await pick(card.getByRole("combobox", { name: "Who is asked" }), { value: "Approver" });
        await pick(card.getByRole("combobox", { name: "Due" }), "Business days after it opens");
        await card.getByRole("spinbutton", { name: /business days/i }).click();
        await page.keyboard.type("3");
        // Runs after the approval above it with no press (A12); applies above an amount.
        await card.getByRole("button", { name: /^When it applies · / }).click();
        await card.getByRole("button", { name: "Add condition" }).click();
        await pick(card.getByRole("combobox", { name: "Attribute" }), "Amount");
        await pick(card.getByRole("combobox", { name: "Comparison" }), "is at least");
        await card.getByRole("spinbutton", { name: "Value" }).click();
        await page.keyboard.type("10000");
        // The settings change; the card's first field stays where it was (A20).
        expect(await placeOf()).toBe(top);
        await page.keyboard.press("Escape");
        await expect(closed(page, "Manager approval")).toBeFocused();
      },
      16,
    );
    testInfo.annotations.push({
      type: "presses",
      description: `${presses.pointer} pointer, ${presses.keys} keys`,
    });
    await expect(closed(page, "Manager approval")).toHaveAccessibleName(
      /^Manager approval: .*Approver.*3 business days/,
    );
    // Opened again, nothing moves as its rows are hovered, focused or pressed (ST-1).
    await closed(page, "Manager approval").click();
    for (const act of ["hover", "focus"] as const)
      await expectStill(page, card.getByRole("button", { name: /^Order and stage · / }), act);
    await expectStill(page, card.getByRole("combobox", { name: "Kind" }), "focus");
    expect(await axe(page)).toEqual([]);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("a form of 5 fields and 3 options is made and published within 16 presses, each field's kind first", async ({
  page,
  signedIn,
}, testInfo) => {
  desktopOnly(testInfo);
  test.slow();
  const admin = await signedIn("admin");
  const run = marker();
  const { slug } = await projectWithTemplate(admin.ctx, `Form ${run}`);
  try {
    await page.goto(`/settings/projects/${slug}`);
    const forms = page.getByRole("region", { name: "Forms" });
    const add = async (kind: string, label: string) => {
      await page.getByRole("button", { name: "Add field" }).click();
      await page.getByRole("menuitem", { name: kind, exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Label" })).toBeFocused();
      await page.keyboard.type(label);
    };
    const presses = await expectPresses(
      page,
      async () => {
        await forms.getByRole("button", { name: "New form" }).click();
        const dialog = page.getByRole("dialog", { name: "New form" });
        await expect(dialog.getByRole("textbox", { name: "Name" })).toBeFocused();
        await page.keyboard.type(`Equipment loan ${run}`);
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(/\/forms\/equipment-loan-[^/]+\/edit$/, { timeout: 15_000 });
        await add("Short answer", "Item");
        await add("Money", "Value");
        await add("Date", "Needed by");
        await add("One choice", "Urgency");
        await page.getByRole("button", { name: "Add option" }).click();
        await page.keyboard.type("Today");
        await page.keyboard.press("Enter");
        await page.keyboard.type("This week");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Later");
        await add("Paragraph", "Why it is needed");
        await page.getByRole("button", { name: "Publish version 1" }).click();
        await expect(page.getByRole("heading", { level: 2, name: "Version 1" })).toBeVisible({
          timeout: 15_000,
        });
      },
      16,
    );
    testInfo.annotations.push({
      type: "presses",
      description: `${presses.pointer} pointer, ${presses.keys} keys`,
    });
    await expect(
      page.getByRole("list", { name: "Fields" }).getByRole("listitem"),
    ).toHaveText([
      "Item · Short answer · Only on this form",
      "Value · Money · Only on this form",
      "Needed by · Date · Only on this form",
      "Urgency · One choice · Only on this form",
      "Why it is needed · Paragraph · Only on this form",
    ]);
    // A paragraph is asked in a box of several lines, a short answer on one.
    const preview = page.getByRole("region", { name: "Preview" });
    await expect(
      preview.getByRole("textbox", { name: "Why it is needed (optional)" }),
    ).toHaveJSProperty("tagName", "TEXTAREA");
    await expect(preview.getByRole("textbox", { name: "Item (optional)" })).toHaveJSProperty(
      "tagName",
      "INPUT",
    );
    expect(await axe(page)).toEqual([]);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("an object of 4 attributes is made within 14 presses, named by its first text attribute and its plural guessed", async ({
  page,
  signedIn,
}, testInfo) => {
  desktopOnly(testInfo);
  test.slow();
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Object ${marker()}`);
  try {
    await page.goto(`/settings/projects/${slug}`);
    const objects = page.getByRole("region", { name: "Objects" });
    const rows = page.getByRole("list", { name: "Attributes" });
    const add = async (name: string, kind?: { search: string; option: RegExp }) => {
      await page.getByRole("button", { name: "Add attribute" }).click();
      const form = page.getByRole("form", { name: "New attribute" });
      await expect(form.getByRole("textbox", { name: "Name" })).toBeFocused();
      await page.keyboard.type(name);
      if (kind) {
        const type = form.getByRole("combobox", { name: "Type" });
        await type.click();
        // Typed over the type it holds, as a person selects it and types.
        await type.fill(kind.search);
        await page.getByRole("option", { name: kind.option }).click();
        await form.getByRole("button", { name: "Add attribute" }).click();
      } else await page.keyboard.press("Enter");
      await expect(rows.getByRole("button", { name: new RegExp(`^${name}`) })).toBeFocused();
    };
    const presses = await expectPresses(
      page,
      async () => {
        await objects.getByRole("button", { name: "New object" }).click();
        const dialog = page.getByRole("dialog", { name: "New object" });
        await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toBeFocused();
        await page.keyboard.type("Supplier");
        // The plural follows the name (A37).
        await expect(dialog.getByRole("textbox", { name: "Plural name" })).toHaveValue(
          "Suppliers",
        );
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(`/projects/${slug}/objects/supplier/attributes`);
        await add("Legal name");
        await add("Tax number");
        await add("Contact email", { search: "email", option: /^Email/ });
        // A currency starts filled in, so a dollar amount needs no typing (A18).
        await add("Annual spend", { search: "currency", option: /^Currency/ });
      },
      14,
    );
    testInfo.annotations.push({
      type: "presses",
      description: `${presses.pointer} pointer, ${presses.keys} keys`,
    });
    // Named by its first text attribute from the start (A35).
    await expect(page.getByRole("combobox", { name: "Each record is named by" })).toHaveValue(
      await page
        .getByRole("combobox", { name: "Each record is named by" })
        .getByRole("option", { name: "Legal name" })
        .getAttribute("value")
        .then((v) => v ?? ""),
    );
    await expect(rows.getByRole("button", { name: /^Annual spend/ })).toContainText("USD");
    expect(await axe(page)).toEqual([]);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
