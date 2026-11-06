import type { Locator, Page, TestInfo } from "@playwright/test";
import { closed, openCard, opened } from "./support/editor.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { expectStill } from "./support/stability.ts";

// Building a step, a form and an object within the presses the authoring walkthrough set (wave 7
// p2-authoring part 2: authoring A15, A23, A35 to A37), each test in a project of its own.

/**
 * The keyboard path's presses as measured on 27 October 2026, which may only fall: each Tab, a
 * letter in a select, Enter and Escape counts, so a field a pointer presses directly costs a Tab or
 * more here; the palette's "Add step to Decision", "Add money field" and "Publish version 1" are two
 * presses each (presses.ts runs both paths, review N5). History: the object's rose from 27 to 28
 * on 31 October (eow-full, accepted by the coordinator): its page's Imports link (43712ff07, 28
 * October) is a Tab between the page's heading and Add attribute, and the leaders give an object an
 * import entry too (Attio's object settings, Airtable's import), so the press buys a feature. On 6
 * November the form's rose from 31 to 33 and the object's from 28 to 30 (owner, DECISIONS.md, The
 * authoring walks start at the skip link): both had been measured with focus wrongly inside the
 * page's main on load, which a2555452 ended, and a walk now starts as a person on the keys does,
 * through the skip link, its Tab and Enter the two presses added.
 */
const KEYS_TASK_4 = 23;
const KEYS_FORM = 33;
const KEYS_OBJECT = 30;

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

type Path = "pointer" | "keys";

/** Runs the palette's action `label` on `page`: its key, the label typed, Enter, two presses. */
async function fromPalette(page: Page, label: string) {
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("combobox", { name: "Search or go to" })).toBeFocused();
  await page.keyboard.type(label);
  await expect(page.getByRole("option", { name: new RegExp(`^${label}`) }).first()).toBeVisible();
  await page.keyboard.press("Enter");
}

/** Tab until `target` holds focus, each Tab a press, as a person walks the page to it. */
async function tabTo(target: Locator, most = 60) {
  const page = target.page();
  for (let i = 0; i < most; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

/**
 * From a page just loaded, where nothing holds focus, to its main content by the skip link, as a
 * person on the keys starts: a Tab to the link and Enter, two presses. The page must be shown
 * first, or the Tab lands in a document with nothing in it yet.
 */
async function skipToMain(page: Page) {
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main")).toBeFocused();
}

/**
 * Chooses in a native select by keys: Tab to it, then the first letters of the option, which a
 * select takes as it does in every browser; each key a press.
 */
async function typeTo(select: Locator, letters: string, value: string | RegExp) {
  await tabTo(select);
  await select.page().keyboard.type(letters);
  await expect(select).toHaveValue(value);
}

/** What a walk's body is handed: its page, path, project and the run's marker. */
interface Walk {
  page: Page;
  path: Path;
  slug: string;
  run: string;
  testInfo: TestInfo;
}

/**
 * A walk on both paths, desktop only, in a project of its own made from the template and removed
 * after, ending in an accessibility scan.
 */
function walk(title: (path: Path) => string, project: string, body: (w: Walk) => Promise<void>) {
  for (const path of ["pointer", "keys"] as Path[])
    test(title(path), async ({ page, signedIn }, testInfo) => {
      desktopOnly(testInfo);
      test.slow();
      const admin = await signedIn("admin");
      const run = marker();
      const { slug } = await projectWithTemplate(admin.ctx, `${project} ${run}`);
      try {
        await body({ page, path, slug, run, testInfo });
        await expectNoAxeViolations(page);
      } finally {
        await cleanUp(admin.ctx, undefined, slug);
      }
    });
}

walk(
  (path) =>
    `Task 4's approval is a step of its own within its presses (${path}), runs before the case ends, and the open card holds still as it is set`,
  "Approval",
  async ({ page, path, slug, testInfo }) => {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await expect(page.locator("#editor-heading")).toBeVisible();
    const card = opened(page, "Manager approval");
    const name = card.getByRole("textbox", { name: "Name" });
    let top: number | undefined;
    // Its place in the column that scrolls, so a scroll to reach a field is not taken for a move.
    const placeOf = () =>
      name.evaluate((el) => {
        let scroller = el.parentElement;
        while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY))
          scroller = scroller.parentElement;
        const box = el.getBoundingClientRect().top;
        return scroller
          ? box - scroller.getBoundingClientRect().top + scroller.scrollTop
          : box + window.scrollY;
      });
    // Sampled after each setting, so a move that settles back before the end is caught (N4).
    const held = async () => expect(await placeOf()).toBe(top);
    const field = (role: "combobox" | "spinbutton", name: string | RegExp) =>
      card.getByRole(role, { name });
    const presses = await expectPresses(
      page,
      async () => {
        const add = page.getByRole("button", { name: "Add step to Decision", exact: true });
        if (path === "pointer") await add.click();
        else await fromPalette(page, "Add step to Decision");
        await expect(
          opened(page, "Unnamed step").getByRole("textbox", { name: "Name" }),
        ).toBeFocused();
        await page.keyboard.type("Manager approval");
        top = await placeOf();
        if (path === "pointer") {
          await pick(field("combobox", "Kind"), "Approval");
          await held();
          await pick(field("combobox", "Who is asked"), { value: "Approver" });
          await held();
          await pick(field("combobox", "Due"), "Business days after it opens");
          await held();
          await field("spinbutton", /business days/i).click();
        } else {
          await typeTo(field("combobox", "Kind"), "a", "approval");
          await held();
          await typeTo(field("combobox", "Who is asked"), "ap", "Approver");
          await held();
          await typeTo(field("combobox", "Due"), "b", "business");
          await held();
          await tabTo(field("spinbutton", /business days/i));
        }
        await page.keyboard.type("3");
        await held();
        // Runs after the approval above it with no press (A12); applies above an amount.
        const when = card.getByRole("button", { name: /^When it applies · / });
        const addCondition = card.getByRole("button", { name: "Add condition" });
        if (path === "pointer") {
          await when.click();
          await addCondition.click();
          await pick(field("combobox", "Attribute"), "Amount");
          await held();
          await pick(field("combobox", "Comparison"), "is at least");
          await field("spinbutton", "Value").click();
        } else {
          await tabTo(when);
          await page.keyboard.press("Enter");
          await tabTo(addCondition);
          await page.keyboard.press("Enter");
          await expect(field("combobox", "Attribute")).toBeFocused();
          await page.keyboard.type("am");
          await expect(field("combobox", "Attribute")).toHaveValue("amount");
          await held();
          await tabTo(field("combobox", "Comparison"));
          await page.keyboard.type("is a");
          await expect(field("combobox", "Comparison")).toHaveValue(">=");
          await tabTo(field("spinbutton", "Value"));
        }
        await held();
        await page.keyboard.type("10000");
        // The settings change; the card's first field stays where it was (A20).
        await held();
        await page.keyboard.press("Escape");
        await expect(closed(page, "Manager approval")).toBeFocused();
      },
      path === "pointer" ? 16 : KEYS_TASK_4,
    );
    testInfo.annotations.push({
      type: "presses",
      description: `${presses.pointer} pointer, ${presses.keys} keys`,
    });
    await expect(closed(page, "Manager approval")).toHaveAccessibleName(
      /^Manager approval: .*Approver.*3 business days/,
    );
    // It runs before the case ends: Approved now requires it, so deciding Approval opens it rather
    // than ending the case, and the report finds no step opening after the end (review B1).
    await expect(closed(page, "Approved")).toHaveAccessibleName(/requires .*Manager approval/);
    const report = page.getByRole("region", { name: "Verification report" });
    await expect(report).not.toContainText("opens only after");
    // Opened again, nothing moves as its rows are hovered, focused or pressed (ST-1).
    await openCard(page, "Manager approval");
    for (const act of ["hover", "focus"] as const)
      await expectStill(page, card.getByRole("button", { name: /^Order and stage · / }), act);
    await expectStill(page, card.getByRole("combobox", { name: "Kind" }), "focus");
  },
);

walk(
  (path) =>
    `a form of 5 fields and 3 options is made and published within its presses (${path}), each field's kind first`,
  "Form",
  async ({ page, path, slug, run, testInfo }) => {
    await page.goto(`/settings/projects/${slug}`);
    const forms = page.getByRole("region", { name: "Forms" });
    await expect(forms.getByRole("button", { name: "New form" })).toBeVisible();
    const add = async (kind: string, label: string) => {
      const button = page.getByRole("button", { name: "Add field" });
      const item = page.getByRole("menuitem", { name: kind, exact: true });
      if (path === "pointer") {
        await button.click();
        await item.click();
      } else await fromPalette(page, `Add ${kind.toLowerCase()} field`);
      await expect(page.getByRole("textbox", { name: "Label" })).toBeFocused();
      await page.keyboard.type(label);
    };
    const press = async (target: Locator) => {
      if (path === "pointer") await target.click();
      else {
        await tabTo(target);
        await page.keyboard.press("Enter");
      }
    };
    const presses = await expectPresses(
      page,
      async () => {
        if (path === "keys") await skipToMain(page);
        await press(forms.getByRole("button", { name: "New form" }));
        const dialog = page.getByRole("dialog", { name: "New form" });
        await expect(dialog.getByRole("textbox", { name: "Name" })).toBeFocused();
        await page.keyboard.type(`Equipment loan ${run}`);
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(/\/forms\/equipment-loan-[^/]+\/edit$/, { timeout: 15_000 });
        await expect(page.getByRole("button", { name: "Add field" })).toBeVisible();
        // The editor opens with focus on its name, as New form leaves it.
        await expect(page.locator("#editor-heading")).toBeFocused();
        await add("Short answer", "Item");
        await add("Money", "Value");
        await add("Date", "Needed by");
        await add("One choice", "Urgency");
        await press(page.getByRole("button", { name: "Add option" }));
        await page.keyboard.type("Today");
        await page.keyboard.press("Enter");
        await page.keyboard.type("This week");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Later");
        await add("Paragraph", "Why it is needed");
        if (path === "pointer")
          await page.getByRole("button", { name: "Publish version 1" }).click();
        else {
          // Publish from the palette, with no walk back to the header.
          await fromPalette(page, "Publish version 1");
        }
        await expect(page.getByRole("heading", { level: 2, name: "Version 1" })).toBeVisible({
          timeout: 15_000,
        });
      },
      path === "pointer" ? 16 : KEYS_FORM,
    );
    testInfo.annotations.push({
      type: "presses",
      description: `${presses.pointer} pointer, ${presses.keys} keys`,
    });
    await expect(page.getByRole("list", { name: "Fields" }).getByRole("listitem")).toHaveText([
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
  },
);

walk(
  (path) =>
    `an object of 4 attributes is made within its presses (${path}), named by its first text attribute and its plural guessed`,
  "Object",
  async ({ page, path, slug, testInfo }) => {
    await page.goto(`/settings/projects/${slug}`);
    const objects = page.getByRole("region", { name: "Objects" });
    await expect(objects.getByRole("button", { name: "New object" })).toBeVisible();
    const rows = page.getByRole("list", { name: "Attributes" });
    const add = async (name: string, kind?: { search: string; option: RegExp }) => {
      // The page's button: the closing dialog's act of the same name may still be fading out.
      const adding = page.locator("#add-attribute");
      if (path === "pointer") await adding.click();
      else {
        await tabTo(adding);
        await page.keyboard.press("Enter");
      }
      const form = page.getByRole("form", { name: "New attribute" });
      await expect(form.getByRole("textbox", { name: "Name" })).toBeFocused();
      await page.keyboard.type(name);
      if (kind && path === "pointer") {
        const type = form.getByRole("combobox", { name: "Type" });
        await type.click();
        // Typed over the type it holds, as a person selects it and types.
        await type.fill(kind.search);
        await page.getByRole("option", { name: kind.option }).click();
        await form.getByRole("button", { name: "Add attribute" }).click();
      } else if (kind) {
        const type = form.getByRole("combobox", { name: "Type" });
        await tabTo(type);
        await type.fill(kind.search);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await expect(type).toHaveValue(kind.option);
        await page.keyboard.press("Enter");
      } else await page.keyboard.press("Enter");
      await expect(rows.getByRole("button", { name: new RegExp(`^${name}`) })).toBeFocused();
    };
    const presses = await expectPresses(
      page,
      async () => {
        const newObject = objects.getByRole("button", { name: "New object" });
        if (path === "pointer") await newObject.click();
        else {
          await skipToMain(page);
          await tabTo(newObject);
          await page.keyboard.press("Enter");
        }
        const dialog = page.getByRole("dialog", { name: "New object" });
        await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toBeFocused();
        await page.keyboard.type("Supplier");
        // The plural follows the name (A37).
        await expect(dialog.getByRole("textbox", { name: "Plural name" })).toHaveValue("Suppliers");
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(`/projects/${slug}/objects/supplier/attributes`);
        await add("Legal name");
        await add("Tax number");
        await add("Contact email", { search: "email", option: /^Email/ });
        // A currency starts filled in, so a dollar amount needs no typing (A18).
        await add("Annual spend", { search: "currency", option: /^Currency/ });
      },
      path === "pointer" ? 14 : KEYS_OBJECT,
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
  },
);
