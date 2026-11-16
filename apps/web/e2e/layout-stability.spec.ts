import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { measureCls } from "./support/cls.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, modifier, nextFrames, phone } from "./support/page.ts";
import { countPresses, expectPresses } from "./support/presses.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";
import { archiveParties, partyObjectId } from "./support/records.ts";
import { boxOf, expectInPlace, expectStill, expectStillOnEach } from "./support/stability.ts";

/**
 * Layers, not reveals (docs/client-architecture.md; interaction standard CT-2, CT-3, ST-1, KB-4):
 * each page action opens a layer, a dialog or an alert dialog, over the page. At 1440 and at 390
 * (the desktop and phone projects), the control pressed and the first row under it stay where
 * they were, within 1 px; focus is in the layer; Escape closes it and focus is back on the control.
 * This is the check that would have caught the invite form pushing the members table down.
 */

interface PageAction {
  /** What the test is named. */
  name: string;
  /**
   * Where the action is: a path, or how to reach the page from the signed-in app, answering how to
   * clear what it made for the page, if anything.
   */
  at: string | ((page: Page) => Promise<(() => Promise<void>) | undefined>);
  /** The control, found by its role and name. */
  control: (page: Page) => Locator;
  layer: "dialog" | "alertdialog" | "menu";
}

/**
 * The first heading, list row, paragraph or control in the page's content wholly below `control`,
 * or none when the control ends the page (a project's Archive).
 */
async function firstBelow(page: Page, control: Locator): Promise<Locator | null> {
  const bottom = (await boxOf(control)).y + (await boxOf(control)).height;
  const found = await page.evaluate((under) => {
    const candidates = Array.from(
      document.querySelectorAll("#main h2, #main h3, #main li, #main p, #main table, #main button"),
    ).filter((el) => el.getClientRects().length > 0);
    const below = candidates.find((el) => el.getBoundingClientRect().top >= under);
    below?.setAttribute("data-first-below", "");
    return below !== undefined;
  }, bottom);
  return found ? page.locator("[data-first-below]").first() : null;
}

/**
 * Opens `layer` with `open` from `control` and holds the invariants (Layers, not reveals): the
 * control and the first row under it stay within 1 px, focus is in the layer, axe passes, and
 * Escape closes it with focus back on the control and the row still in its place. `what` names
 * the act in a failure.
 */
async function expectLayerInPlace(
  page: Page,
  control: Locator,
  open: () => Promise<void>,
  layer: Locator,
  what: string,
) {
  await expect(control).toBeVisible();
  await control.scrollIntoViewIfNeeded();
  const below = await firstBelow(page, control);
  const was = await boxOf(control);
  const belowWas = below && (await boxOf(below));
  await open();
  await expect(layer, what).toBeVisible();
  await expectInPlace(control, was, `${what}: the control pressed`);
  if (below && belowWas) await expectInPlace(below, belowWas, `${what}: the first row under it`);
  await expect
    .poll(() => layer.evaluate((el) => el.contains(document.activeElement)), what)
    .toBe(true);
  await expectAxeLightAndDark(page);
  await page.keyboard.press("Escape");
  await expect(layer).toHaveCount(0);
  await expect(control, what).toBeFocused();
  if (below && belowWas)
    await expectInPlace(below, belowWas, `${what}: the first row under it, after Escape`);
}

/** axe passes on the page as it stands, in light and in dark (DK-1, checklist 42). */
async function expectAxeLightAndDark(page: Page) {
  await expectNoAxeViolations(page);
  await page.emulateMedia({ colorScheme: "dark" });
  try {
    await expectNoAxeViolations(page, "dark");
  } finally {
    await page.emulateMedia({ colorScheme: "light" });
  }
}

/**
 * A page's control by its name, the header's actions included, found while a layer it opened makes
 * the page behind inert too.
 */
const button = (name: string | RegExp) => (page: Page) =>
  page
    .getByRole("button", { name, exact: typeof name === "string", includeHidden: true })
    .and(page.locator(':not([role="dialog"] *, [role="alertdialog"] *)'))
    .first();

/** The measured numbers that only fall (budgets.json). */
const budgets = JSON.parse(readFileSync(new URL("./budgets.json", import.meta.url), "utf8")) as {
  presses: Record<string, number>;
  cls: Record<string, number>;
};

const actions: PageAction[] = [
  {
    name: "Projects, New project",
    at: async (page) => {
      await fixedProjects(page);
      await page.goto("/settings/projects");
      return undefined;
    },
    control: button("New project"),
    layer: "dialog",
  },
  {
    name: "Organization, the reminders' Change",
    at: "/settings/organization",
    control: button("Change the reminders"),
    layer: "dialog",
  },
  {
    name: "Delegations, Delegate",
    at: "/settings/delegations",
    control: button("Delegate"),
    layer: "dialog",
  },
  {
    name: "Permissions, Add rule",
    at: "/settings/permissions",
    control: button("Add rule"),
    layer: "dialog",
  },
  {
    name: "Connected clients, Allow a client",
    at: "/settings/connections",
    control: button("Allow a client"),
    layer: "dialog",
  },
  {
    name: "Exports, Export organization",
    at: "/settings/exports",
    control: button("Export organization"),
    layer: "dialog",
  },
  {
    name: "Legal holds, Place hold",
    at: "/settings/holds",
    control: button("Place hold"),
    layer: "dialog",
  },
  // p2-settings (review S8): each turned on as it became a layer.
  { name: "Members, Invite", at: "/settings/members", control: button("Invite"), layer: "dialog" },
  // Admin walkthrough 3.1: a role's chip opens its roles over the table, which stays where it is.
  {
    name: "Members, a role's chip",
    at: "/settings/members",
    control: button(/^Approver in Purchasing\. Change role$/),
    layer: "dialog",
  },
  {
    name: "Apps, Install app",
    at: "/settings/apps",
    control: button("Install app"),
    layer: "dialog",
  },
  {
    name: "Webhooks, Add webhook",
    at: "/settings/webhooks",
    control: button("Add webhook"),
    layer: "dialog",
  },
  // records-lists (inline-reveal phase 3): each turned on as it became a layer.
  {
    name: "Parties, Add attribute",
    at: "/projects/purchasing/objects/party/attributes",
    control: button("Add attribute"),
    layer: "dialog",
  },
  {
    name: "A party, Invite",
    at: async (page) => {
      // A party of the test's own: the browser job's database is seeded without the demo's.
      const run = marker();
      const parties = await partyObjectId(page.request);
      const party = await api(page.request).post<{ id: string }>("/api/v1/records", {
        object_id: parties,
        values: { name: `Layout party ${run}`, kind: { option_id: "organization" } },
      });
      await page.goto(`/projects/purchasing/objects/party/records/${party.id}`);
      await expect(page.getByRole("region", { name: /^People/ })).toBeVisible();
      return () => archiveParties(page.request, parties, run);
    },
    control: (page) =>
      page
        .locator("#people")
        .getByRole("button", { name: "Invite", exact: true, includeHidden: true }),
    layer: "dialog",
  },
  {
    name: "Cases, the list's menu",
    at: "/projects/purchasing/cases",
    control: button("Case list actions"),
    layer: "menu",
  },
  // inline-reveal-2 (phase 4): the views bar's name, a popover on its button as the records' is.
  {
    name: "Cases, Save as new view",
    at: "/projects/purchasing/cases?view=active&final_state=active&overdue=true",
    control: button("Save as new view"),
    layer: "dialog",
  },
];

for (const action of actions)
  test(`${action.name} opens a layer and nothing under it moves`, async ({ page, signedIn }) => {
    await signedIn("admin");
    let made: (() => Promise<void>) | undefined;
    if (typeof action.at === "string") await page.goto(action.at);
    else made = await action.at(page);
    try {
      const control = action.control(page);
      await expectLayerInPlace(
        page,
        control,
        () => control.click(),
        page.getByRole(action.layer),
        action.name,
      );
    } finally {
      await made?.();
    }
  });

/**
 * A webhook's rotated secret shows once in a dialog over the page (final review S9), never a block
 * inserted above its facts: the control and the facts stay where they were, focus is in the dialog
 * on Copy, and Done gives it back to Rotate secret. The Secret fact's own line then says the old
 * one still signs, which lies wholly below the control (ST-1).
 */
test("a webhook's Rotate secret shows the new secret in a dialog and moves nothing", async ({
  page,
  signedIn,
}) => {
  await signedIn("admin");
  const hook = await api(page.request).post<{ id: string }>("/api/v1/webhooks", {
    url: `http://127.0.0.1:9/layout-${marker()}`,
  });
  try {
    await page.goto(`/settings/webhooks/${hook.id}`);
    const control = button("Rotate secret")(page);
    const address = page.getByText("Address", { exact: true });
    await expect(control).toBeVisible();
    const [controlWas, addressWas] = [await boxOf(control), await boxOf(address)];
    await control.click();
    const dialog = page.getByRole("dialog", { name: "The new secret" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Copy the signing secret" })).toBeFocused();
    await expectInPlace(control, controlWas, "Rotate secret");
    await expectInPlace(address, addressWas, "the webhook's facts");
    await expectAxeLightAndDark(page);
    // Escape before a copy asks first, Keep it open the default, so a stray key loses no secret
    // (review M3); Done closes it, focus back on Rotate secret.
    await page.keyboard.press("Escape");
    const asking = page.getByRole("alertdialog", { name: "Close without copying?" });
    await expect(asking.getByRole("button", { name: "Keep it open" })).toBeFocused();
    await asking.getByRole("button", { name: "Keep it open" }).click();
    await expect(asking).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(control).toBeFocused();
  } finally {
    // Deleted, or it would be sent every event of the worker's Organization for the rest of the
    // run, to an address that never answers, and its retries would hold the jobs' slots.
    await api(page.request).delete(`/api/v1/webhooks/${hook.id}`);
  }
});

/**
 * A change of the working calendar moves nothing under it (final review S9, review M4): the open
 * deadlines it leaves on the earlier calendar are said by the save's own line, its room held under
 * the controls, never a banner pushing Reminders and the sections after it down.
 */
test("a working calendar change moves nothing under the calendar", async ({ page, signedIn }) => {
  await signedIn("admin");
  // At the phone's width, and from 768 px at each width its settings column narrows to (re-check
  // minor 3): the line is one held height, whatever it says.
  const widths = phone(page) ? [page.viewportSize()?.width ?? 390] : [768, 1024, 1440];
  for (const width of widths) {
    if (!phone(page)) await page.setViewportSize({ width, height: 900 });
    await page.goto("/settings/organization");
    const reminders = page.getByRole("heading", { name: "Reminders" });
    const saturday = page.getByRole("checkbox", { name: "Saturday" });
    await saturday.scrollIntoViewIfNeeded();
    const remindersWas = await boxOf(reminders);
    const saved = () =>
      page.waitForResponse(
        (r) => r.request().method() === "PATCH" && r.url().endsWith("/organization/settings"),
      );
    const first = saved();
    // The dry run's answer, read after the save, says its line in the room held for it.
    const counted = page.waitForResponse((r) =>
      r.url().endsWith("/organization/recompute-deadlines"),
    );
    await saturday.click();
    await first;
    await counted;
    await expectInPlace(reminders, remindersWas, `Reminders, after a calendar change at ${width}`);
    await expect(saturday).toBeEnabled();
    const back = saved();
    await saturday.click();
    await back;
    await expect(saturday).toBeEnabled();
  }
});

/**
 * Hovering, focusing and pressing New project moves nothing on the page (ST-1); every control of
 * the page's header is held to the same.
 */
test("New project moves nothing under the pointer or the focus", async ({ page, signedIn }) => {
  await signedIn("admin");
  await fixedProjects(page);
  await page.goto("/settings/projects");
  const control = button("New project")(page);
  for (const act of ["hover", "focus", "press"] as const) {
    await expectStill(page, control, act);
    await page.keyboard.press("Escape");
  }
  await expectStillOnEach(page, page.locator("header").first());
});

/**
 * Creating a project takes 2 presses plus typing, by pointer and by keys (EF-2): open, then send.
 * Each path is held to the number measured in budgets.json, which only falls.
 */
test("creating a project meets its press budget on both paths", { tag: "@desktop" }, async ({
  page,
  signedIn,
}) => {
  // A phone has no keys to press.
  await signedIn("admin");
  for (const path of ["pointer", "keys"] as const) {
    await page.goto("/settings/projects");
    await expect(button("New project")(page)).toBeVisible();
    const name = `Budget ${marker()}`;
    const budget = budgets.presses[`create a project, by ${path}`] ?? 0;
    await expectPresses(
      page,
      async () => {
        if (path === "pointer") await button("New project")(page).click();
        else {
          await page.locator("#main").focus();
          await page.keyboard.press("c");
        }
        const dialog = page.getByRole("dialog", { name: "New project" });
        await dialog.getByRole("textbox", { name: "Name" }).fill(name);
        if (path === "pointer")
          await dialog.getByRole("button", { name: "Create project" }).click();
        else await page.keyboard.press("ControlOrMeta+Enter");
        await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
      },
      budget,
    );
  }
});

/**
 * Each settings page this lane changed loads within its committed layout-shift budget (ST-4), per
 * width: the shift measured on main, rounded up to the next 0.005, at least 0.005. A shift more
 * than one step below its budget fails too, so the number is lowered as the page improves.
 */
const STEP = 0.005;
/**
 * A project another worker makes mid-measure, as this file's own creates do, is a row that moves
 * the list. The projects page is measured on one fixed set: each read of the list, by its address,
 * is answered again as it was first answered, the reads a project's event asks for included.
 */
async function fixedProjects(page: Page) {
  const first = new Map<
    string,
    { status: number; headers: Record<string, string>; body: string }
  >();
  await page.route(/\/api\/v1\/projects(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== "GET") return route.continue();
    const url = request.url();
    let answered = first.get(url);
    if (!answered) {
      const answer = await route.fetch();
      answered = { status: answer.status(), headers: answer.headers(), body: await answer.text() };
      first.set(url, answered);
    }
    await route.fulfill(answered);
  });
}

test.describe("layout shift budgets", () => {
  for (const route of [
    "/settings/projects",
    "/settings/organization",
    "/settings/permissions",
    "/settings/delegations",
  ])
    test(`${route} loads within its layout shift budget`, async ({ page, signedIn }, info) => {
      await signedIn("admin");
      if (route === "/settings/projects") await fixedProjects(page);
      const shift = await measureCls(page, async () => {
        await page.goto(route);
      });
      const key = `${route} ${info.project.name}`;
      if (process.env.OFRECORD_MEASURE) console.log(`cls ${key} ${shift}`);
      const budget = budgets.cls[key] ?? 0;
      expect(shift, `${key}'s layout shift`).toBeLessThanOrEqual(budget);
      expect(
        budget - shift,
        `${key} shifts ${shift.toFixed(4)}: lower its budget`,
      ).toBeLessThanOrEqual(STEP + 1e-9);
    });
});

/** The keys path alone counts no pointer press: C opens the dialog and Cmd or Ctrl with Enter sends. */
test("creating a project by keys presses nothing with the pointer", { tag: "@desktop" }, async ({
  page,
  signedIn,
}) => {
  // A phone has no keys to press.
  await signedIn("admin");
  await page.goto("/settings/projects");
  await expect(button("New project")(page)).toBeVisible();
  const counted = await countPresses(page, async () => {
    await page.locator("#main").focus();
    await page.keyboard.press("c");
    await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
    await page.keyboard.press("Escape");
  });
  expect(counted).toEqual({ pointer: 0, keys: 2, total: 2 });
});

/**
 * On a phone a form's sheet is the whole visible screen, sized to the visual viewport: with the
 * viewport cut to 390×500, as an on-screen keyboard leaves it, the focused field and the act are
 * both in view (CT-7). Back closes the sheet, on the same address, and keeps what was typed.
 */
test("a phone's form sheet keeps its field and act above the keyboard, and Back closes it", {
  tag: "@phone",
}, async ({ page, signedIn }) => {
  // A phone's sheet only.
  await signedIn("admin");
  await page.goto("/settings/projects");
  await button("New project")(page).click();
  const sheet = page.getByRole("dialog", { name: "New project" });
  const name = sheet.getByRole("textbox", { name: "Name" });
  await name.fill("Fleet");
  await name.focus();
  await page.setViewportSize({ width: 390, height: 500 });
  await expect(name).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByRole("button", { name: "Create project" })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/settings\/projects$/);
  await button("New project")(page).click();
  await expect(
    page.getByRole("dialog", { name: "New project" }).getByRole("textbox", { name: "Name" }),
  ).toHaveValue("Fleet");
});

/**
 * A phone's row menu acts as the finger lifts; the click that follows lands on the question it
 * opened. That stray click neither closes the question nor sends its act.
 */
test("a row menu's tap on a phone opens its question, and the lift's click does nothing in it", {
  tag: "@phone",
}, async ({ page, person, signedIn }) => {
  // A phone's tap only.
  const admin = await person("admin");
  const name = `Stray tap ${marker()}`;
  const made = await api(admin.ctx).post<{ rule_id: string }>("/api/v1/permission-rules", {
    layer: "organization",
    effect: "deny",
    name,
    operations: ["remove-member"],
    channels: [],
    examples: [{ operation: "remove-member", channel: "mcp", expect: "deny" }],
  });
  const removes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/remove")) removes.push(r.url());
  });
  try {
    await signedIn("admin");
    await page.goto("/settings/permissions");
    await page.getByRole("button", { name: `Actions for ${name}` }).tap();
    await page.getByRole("menuitem", { name: "Remove" }).tap();
    const asked = page.getByRole("alertdialog", { name: `Remove ${name}?` });
    await expect(asked).toBeVisible();
    await nextFrames(page);
    await expect(asked).toBeVisible();
    expect(removes).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(asked).toHaveCount(0);
  } finally {
    await api(admin.ctx)
      .post(`/api/v1/permission-rules/${made.rule_id}/remove`)
      .catch(() => {});
  }
});

/** The organization's name, a field always shown, moves nothing as it is hovered, focused or pressed. */
test("the organization's name field moves nothing under the pointer or the focus", async ({
  page,
  signedIn,
}) => {
  await signedIn("admin");
  await page.goto("/settings/organization");
  // Exactly: the short name beside it is another field (p2-emailed).
  const field = page.getByRole("textbox", { name: "Name", exact: true });
  for (const act of ["hover", "focus", "press"] as const) await expectStill(page, field, act);
});

/**
 * The case page's acts (inline-reveal phase 4), each a menu's item: the menu's control and the
 * first row under it stay where they were as its layer opens, focus is in the layer, and Escape
 * gives focus back to the menu's control, at 1440 and 390. A case of the test's own, at its reviews.
 */
test("the case page's acts open layers and nothing under them moves", async ({
  page,
  adminAtReviews: driven,
}) => {
  test.slow();
  const casePage = `/projects/purchasing/cases/${driven.caseId}`;
  const budget = `${casePage}?requirement=budget`;
  const context = `${casePage}?tab=context`;
  const acts = [
    { at: casePage, menu: "Case actions", item: "Close case" },
    { at: casePage, menu: "Case actions", item: "Add step" },
    { at: budget, menu: "Actions for Budget review", item: "Waive" },
    // A popover on the requirement's "..." control, a sheet on a phone.
    { at: budget, menu: "Actions for Budget review", item: "Reassign" },
    { at: context, menu: "Add to the case's context", item: "Paste a link" },
    { at: context, menu: "Add to the case's context", item: "Search apps and OfRecord" },
  ];
  for (const act of acts) {
    await page.goto(act.at);
    const control = button(act.menu)(page);
    await expectLayerInPlace(
      page,
      control,
      async () => {
        await control.click();
        await page.getByRole("menuitem", { name: act.item }).click();
      },
      page.getByRole("dialog", { name: act.item }),
      act.item,
    );
  }
});

/**
 * Closing a case takes 3 presses plus the reason, by pointer (EF-2): Case actions, Close case, then
 * the act once its confirmation shows. Held to budgets.json, which only falls.
 */
test("closing a case meets its press budget", { tag: "@desktop" }, async ({
  page,
  adminAtReviews: driven,
}) => {
  // Counted on the desktop.
  await page.goto(`/projects/purchasing/cases/${driven.caseId}`);
  await expect(button("Case actions")(page)).toBeVisible();
  await expectPresses(
    page,
    async () => {
      await button("Case actions")(page).click();
      await page.getByRole("menuitem", { name: "Close case" }).click();
      const dialog = page.getByRole("dialog", { name: "Close case" });
      await dialog.getByRole("textbox", { name: "Reason" }).fill("Bought elsewhere");
      const act = dialog.getByRole("button", { name: "Close case" });
      await act.hover();
      await expect(act).toHaveAccessibleDescription(/^Closing Case /);
      await act.click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText(/^This case ended on .* as closed\.$/).first()).toBeVisible();
    },
    budgets.presses["close a case, by pointer"] ?? 0,
  );
});

/**
 * The process editor's step opens in a side panel beside the stack (inline-reveal phase 6): its
 * row and the rows under it stay where they were, the row says it is the one open, focus is on the
 * step's name, and Escape gives it back to the row, at 1440 (beside the stack) and 390 (a sheet).
 * Opening it to edit is one press.
 */
test("a step of the process editor opens in a side panel and the stack does not move", async ({
  page,
  signedIn,
}) => {
  await signedIn("admin");
  await page.goto("/projects/purchasing/processes/purchase-request/edit");
  const row = page.locator("#card-budget");
  await expect(row).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  const under = page.locator("#add-stage");
  const was = await boxOf(row);
  const underWas = await boxOf(under);
  const counted = await countPresses(page, async () => {
    await row.click();
    await expect(page.locator("#part-budget-name")).toBeFocused();
  });
  expect(counted.total).toBeLessThanOrEqual(
    budgets.presses["open a step to edit, by pointer"] ?? 0,
  );
  await expectInPlace(row, was, "the step's row");
  await expectInPlace(under, underWas, "Add stage, under it");
  await expect(row).toHaveAttribute("aria-current", "true");
  await expectAxeLightAndDark(page);

  await page.keyboard.press("Escape");
  await expect(page.locator("#part-budget-name")).toHaveCount(0);
  await expect(row).toBeFocused();
  await expectInPlace(under, underWas, "Add stage, after Escape");
  if (phone(page)) {
    // Back closes the phone's sheet, on the same address.
    await row.click();
    await expect(page.locator("#part-budget-name")).toBeFocused();
    await page.goBack();
    await expect(page.locator("#part-budget-name")).toHaveCount(0);
    await expect(page).toHaveURL(/\/edit$/);
  }
});

/**
 * A definition's More › Rename edits the heading where it stands, at its size, and More ›
 * Duplicate opens a small dialog (inline-reveal-2): neither moves the page's tabs under it.
 */
test("a process's Rename edits its heading in place, and Duplicate opens a dialog", async ({
  page,
  signedIn,
}) => {
  await signedIn("admin");
  await page.goto("/projects/purchasing/processes/purchase-request");
  const more = button("More actions for Purchase request")(page);
  const heading = page.locator("#process-heading");
  await expect(heading).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Process" });
  const tabsWere = await boxOf(tabs);
  const headingWas = await boxOf(heading);
  await more.click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const field = page.getByRole("textbox", { name: "Name" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Purchase request");
  await expectInPlace(field, headingWas, "the name's field, in the heading's place");
  await expectInPlace(tabs, tabsWere, "the tabs under it");
  await page.keyboard.press("Escape");
  await expect(heading).toBeVisible();
  await expect(more).toBeFocused();
  await expectInPlace(tabs, tabsWere, "the tabs, after Escape");

  // A refused name says why beside the field, on the heading's line, so the tabs hold (review
  // R2-N4); the first key typed after it is kept (`useProblems`, the re-check's main bug 1).
  await more.click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await field.fill("");
  await field.press("Enter");
  await expect(page.getByText("Enter a name.", { exact: true })).toBeVisible();
  await expectInPlace(tabs, tabsWere, "the tabs, under a refused name");
  await field.pressSequentially("xbc");
  await expect(field).toHaveValue("xbc");
  await expect(page.getByText("Enter a name.", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(heading).toHaveText("Purchase request");

  await expectLayerInPlace(
    page,
    more,
    async () => {
      await more.click();
      await page.getByRole("menuitem", { name: "Duplicate" }).click();
    },
    page.getByRole("dialog", { name: "Duplicate Purchase request" }),
    "Duplicate",
  );
});

/** Holds `task` to its press budget; with OFRECORD_MEASURE set, prints what it took. */
const measure = (page: Page) => async (task: string, run: () => Promise<void>) => {
  const counted = await expectPresses(page, run, budgets.presses[task] ?? 0);
  if (process.env.OFRECORD_MEASURE) console.log(`presses ${task} ${counted.total}`);
};

/**
 * The case's other route commands meet their press budgets (EF-2), each counted as a person does
 * it: closing a case by keys (Cmd or Ctrl with K, the command's name, Enter, the reason, Cmd or
 * Ctrl with Enter), and waiving a requirement by pointer; adding one, which leaves the case not to be closed
 * until it is done, is on a case of its own. Editing a step's name is
 * "open a step to edit": one press, then typing, which the editor saves as the draft. Held to
 * budgets.json, which only falls.
 */
test("the case's route commands meet their press budgets", { tag: "@desktop" }, async ({
  page,
  adminAtReviews: driven,
}) => {
  // Counted on the desktop.
  test.slow();
  const casePage = `/projects/purchasing/cases/${driven.caseId}`;
  const measured = measure(page);

  await page.goto(`${casePage}?requirement=budget`);
  await expect(button("Actions for Budget review")(page)).toBeVisible();
  await measured("waive a requirement, by pointer", async () => {
    await button("Actions for Budget review")(page).click();
    await page.getByRole("menuitem", { name: "Waive" }).click();
    const dialog = page.getByRole("dialog", { name: "Waive" });
    await dialog.getByRole("textbox", { name: "Reason" }).fill("Covered by the annual budget");
    const act = dialog.getByRole("button", { name: "Waive" });
    await act.hover();
    await expect(act).toHaveAccessibleDescription(/^Waiving Budget review/);
    // The destructive act hovered, on the dialog's surface, light and dark (review R2-S3).
    await expectAxeLightAndDark(page);
    await act.click();
    await expect(dialog).toHaveCount(0);
  });

  await page.goto(casePage);
  await expect(button("Case actions")(page)).toBeVisible();
  await measured("close a case, by keys", async () => {
    await page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");
    await page.keyboard.press(`${await modifier(page)}+k`);
    await page.keyboard.type("Close case");
    await expect(page.getByRole("option").first()).toHaveAccessibleName(/^Close case/);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Close case" });
    await expect(dialog.getByRole("textbox", { name: "Reason" })).toBeFocused();
    await page.keyboard.type("Bought elsewhere");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(dialog).toHaveCount(0);
  });
});

test("adding a requirement meets its press budget", { tag: "@desktop" }, async ({
  page,
  adminAtReviews: driven,
}) => {
  // Counted on the desktop.
  const casePage = `/projects/purchasing/cases/${driven.caseId}`;
  await page.goto(casePage);
  await expect(button("Case actions")(page)).toBeVisible();
  const counted = await countPresses(page, async () => {
    await button("Case actions")(page).click();
    await page.getByRole("menuitem", { name: "Add step" }).click();
    const dialog = page.getByRole("dialog", { name: "Add step" });
    await dialog.getByRole("textbox", { name: "Name" }).fill(`Insurance check ${marker()}`);
    // Kind is one press among its four (final review S13). Who is asked is a native select, as a
    // person uses it: a press to open it, then one to choose, which selectOption makes without a
    // press, so it is added below.
    await dialog.getByRole("radio", { name: "Acknowledgement" }).click();
    const role = dialog.getByRole("combobox", { name: "Who is asked" });
    await role.click();
    await role.selectOption("Legal");
    await dialog.getByRole("textbox", { name: "Reason" }).fill("The insurer asks for it");
    const act = dialog.getByRole("button", { name: "Add step" });
    await act.hover();
    await expect(act).toHaveAccessibleDescription(/^Adding /);
    await act.click();
    await expect(dialog).toHaveCount(0);
  });
  const total = counted.total + 1;
  if (process.env.OFRECORD_MEASURE) console.log(`presses add a requirement, by pointer ${total}`);
  expect(total).toBeLessThanOrEqual(budgets.presses["add a requirement, by pointer"] ?? 0);
});

/**
 * In the process editor's panel, a part's name typed long enough to wrap a finding that quotes
 * it, cleared, and typed again never moves under the caret: the findings and What changes over it
 * are held to their height (review R2-B1). J and K step from part to part with focus kept on the
 * panel's header, never typed into a field (R2-S2): over the editor from 1024 px, in the sheet
 * narrower, and on the phone's screen. In a project of its own, since its draft is kept.
 */
test("the editor's panel holds a part's name still as it is typed, and J and K step without typing", async ({
  page,
  signedIn,
}) => {
  test.slow();
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Panel ${marker()}`);
  // The page's timers on a clock the test runs past the check's wait (process-check.ts,
  // CHECK_MS), installed before it loads.
  await page.clock.install();
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    const row = page.locator("#card-budget");
    await row.click();
    const name = page.locator("#part-budget-name");
    await expect(name).toBeFocused();
    const nameWas = await boxOf(name);
    const long = "Budget review of every purchase over the threshold, read by Finance first";
    const refused = page.getByText("Fix the marked fields to see the report.");
    // The check is asked 400 ms after the last change. Each value waits for its own sign that the
    // findings have landed above the field: the long name's answer from the server; the empty
    // name's refusal, which the browser draws without asking; and the saved name's answer, which
    // is still held from the page's load and is drawn without asking again.
    for (const typed of [long, "", "Budget review"]) {
      await name.fill(typed);
      const answered =
        typed === long ? page.waitForResponse((r) => r.url().includes("/process-check")) : null;
      await page.clock.runFor(1_000);
      if (answered) await answered;
      if (typed === "") await expect(refused).toBeVisible();
      else await expect(refused).toHaveCount(0);
      await nextFrames(page);
      await expectInPlace(name, nameWas, `the name's field, holding "${typed}"`);
    }

    const steps = async () => {
      const panel = page.locator("[data-card-panel]");
      await panel.getByRole("button", { name: "Next part" }).focus();
      const before = await page.locator("button[id^=card-]").allTextContents();
      for (const key of ["j", "j", "k"]) {
        await page.keyboard.press(key);
        await expect(panel.getByRole("heading").first()).not.toHaveText("Budget review");
      }
      await expect(page.locator("input:focus, textarea:focus")).toHaveCount(0);
      // No part's name took a key: the stack reads as it did.
      await expect(page.locator("button[id^=card-]")).toHaveText(before);
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
    };
    await steps();
    if (!phone(page)) {
      // The sheet, below 1024 px.
      await page.setViewportSize({ width: 900, height: 900 });
      await row.click();
      await expect(name).toBeFocused();
      await steps();
    }
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("a bar of Insights narrows the list beside it, and the list does not move (review S7)", {
  tag: "@desktop",
}, async ({ page, atApproval }) => {
  // On a phone the pane is a sheet that closes after the press.
  await page.setViewportSize({ width: 1440, height: 900 });
  const reading = Buffer.from(JSON.stringify({ measure: "cases", slice: "stage" })).toString(
    "base64url",
  );
  // The test's own case, at its decision, which a seeded database alone holds none of (§5).
  await page.goto(`/projects/purchasing/cases?view=active&q=${atApproval.run}&insights=${reading}`);
  const list = page.getByRole("list", { name: "Cases" });
  await expect(list).toBeVisible();
  const pane = page.getByRole("complementary", { name: "Insights" });
  const bar = pane.getByRole("button", { name: /^Decision/ }).first();
  await expect(bar).toBeVisible();
  const was = await boxOf(list);
  await bar.click();
  await expect(page).toHaveURL(/drill=/);
  await expect(page.getByText(/^Stage is Decision$/)).toBeVisible();
  await expectInPlace(list, was, "The case list");
});

test("beside the pane at 1280 and 1440, a drill and its Clear filters show, the rest behind +N, and the View's actions lie over no tab (review R3-3, R3-7)", {
  tag: "@desktop",
}, async ({ page, atApproval }) => {
  // On a phone the filters are the sheet's and the pane is a sheet.
  const reading = Buffer.from(JSON.stringify({ measure: "cases", slice: "stage" })).toString(
    "base64url",
  );
  const flags = "following=true&overdue=true&no_one_able=true&delivery_failed=true";
  const overlaps = (a: { x: number; width: number }, b: { x: number; width: number }) =>
    a.x < b.x + b.width && b.x < a.x + a.width;
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    // The test's own case, which a seeded database alone holds none of (§5).
    await page.goto(
      `/projects/purchasing/cases?view=active&q=${atApproval.run}&insights=${reading}`,
    );
    const pane = page.getByRole("complementary", { name: "Insights" });
    await pane
      .getByRole("button", { name: /^Decision/ })
      .first()
      .click();
    await expect(page).toHaveURL(/drill=/);
    // Four conditions beside the drill, whether or not a case still matches them all.
    await page.goto(`${page.url()}&${flags}`);
    const toolbar = page.locator("#main");
    const right = (await boxOf(toolbar)).x + (await boxOf(toolbar)).width;
    // The drill's chip and its clear, and Clear filters, in full beside the pane.
    for (const control of [
      page.getByRole("button", { name: "Clear the insight's filter" }),
      // The toolbar's, before the empty list's own.
      page.getByRole("button", { name: "Clear filters", exact: true }).first(),
    ]) {
      await expect(control).toBeInViewport({ ratio: 1 });
      const box = await boxOf(control);
      expect(box.x + box.width, `${width}`).toBeLessThanOrEqual(right);
    }
    await expect(page.getByText(/^Stage is Decision$/)).toBeVisible();
    // The chips out of view are counted, without Clear filters, and opened by "+N".
    const more = page.getByRole("button", { name: /^\d+ more filters?$/ });
    if (await more.isVisible()) {
      await more.click();
      const list = page.getByRole("dialog", { name: "Filters" });
      await expect(list.getByRole("button", { name: "Clear overdue" })).toBeVisible();
      await page.keyboard.press("Escape");
    }
    // A full row beside the pane, its hidden chips out of the tab order, passes axe (web-19, 4).
    await expectNoAxeViolations(page);
    // The changed View's actions lie over no tab.
    const reset = page.getByRole("button", { name: "Reset", exact: true });
    await expect(reset).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "Views" }).getByRole("link");
    const resetBox = await boxOf(reset);
    for (const tab of await tabs.all()) {
      if (!(await tab.isVisible())) continue;
      const box = await boxOf(tab);
      const shown = await tab.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const clip = (el.parentElement as HTMLElement).getBoundingClientRect();
        return Math.min(r.right, clip.right) - Math.max(r.left, clip.left);
      });
      if (shown > 0)
        expect(
          overlaps(resetBox, { x: box.x, width: Math.min(box.width, shown) }),
          `${width}`,
        ).toBe(false);
    }
  }
});

test("a View opened from More views is brought into the tabs' view, and More views stays (records-lists part 3, R2-S3)", {
  tag: "@desktop",
}, async ({ page, person, signedIn }) => {
  // The desktop's tabs; a phone chooses its View from a select.
  await page.setViewportSize({ width: 1280, height: 800 });
  const run = marker();
  // A project of the test's own: the reader's own Views take their first tabs by name, so another
  // worker's Views of the same reader in Purchasing would take these tabs' places as they come and go.
  const admin = await person("admin");
  const own = await projectWithTemplate(admin.ctx, `Tab strip ${run}`);
  await grantRole(admin.ctx, "reviewer@example.com", "Finance", own.id);
  const { ctx } = await signedIn("reviewer");
  const project = own.id;
  const made: string[] = [];
  try {
    // Four of the reader's own Views, named to sort first: three are tabs, the fourth is listed.
    for (const n of [1, 2, 3, 4]) {
      const view = await api(ctx).post<{ id: string }>(`/api/v1/projects/${project}/views`, {
        name: `0${n} View with a name long enough to need room ${run}`,
        definition: {
          filter: { field: "overdue", op: "is", value: true },
          sort: "updated",
          direction: "desc",
          group: "none",
        },
      });
      made.push(view.id);
    }
    await page.goto(`/projects/${own.slug}/cases?view=active&final_state=active`);
    const more = page.getByRole("button", { name: "More views" });
    await more.click();
    await page.getByRole("menuitem", { name: new RegExp(`^04 View .*${run}`) }).click();
    const tab = page
      .getByRole("navigation", { name: "Views" })
      .getByRole("link", { name: new RegExp(`^04 View .*${run}`) });
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect(tab).toBeInViewport({ ratio: 1 });
    const strip = await tab.evaluate((el) => {
      const at = el.getBoundingClientRect();
      const room = (el.parentElement as HTMLElement).getBoundingClientRect();
      return at.left >= room.left - 1 && at.right <= room.right + 1;
    });
    expect(strip, "the current tab wholly inside the tabs' strip").toBe(true);
    await expect(more).toBeVisible();
  } finally {
    for (const id of made)
      await ctx.delete(`/api/v1/projects/${project}/views/${id}`, {
        headers: { "content-type": "application/json" },
      });
    await cleanUp(admin.ctx, undefined, own.slug);
  }
});
