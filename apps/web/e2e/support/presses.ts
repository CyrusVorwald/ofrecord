import { expect, type Locator, type Page } from "@playwright/test";

// Presses, as the interaction standard counts them (section 3): a pointer press with the primary
// button, a key that is not a held repeat, and, in a text field, only Enter, Escape, Tab and a
// chord with Cmd, Ctrl or Alt (other keys there are typing). A choice in the system's file chooser
// counts 2 (choose, then Open); a drop of files counts 1, added by the helper that drops them,
// since Playwright's drop fires no pointer press.

declare global {
  interface Window {
    __presses?: { pointer: number; keys: number };
  }
}

/** Counts presses in the page as it stands, once; a client-side navigation keeps counting. */
async function install(page: Page) {
  await page.evaluate(() => {
    if (window.__presses) return;
    const counts = { pointer: 0, keys: 0 };
    window.__presses = counts;
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "TEXTAREA" ||
        (target.tagName === "INPUT" &&
          !["checkbox", "radio", "button", "submit", "file", "range"].includes(
            (target as HTMLInputElement).type,
          )));
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (event.isPrimary && event.button === 0) counts.pointer += 1;
      },
      true,
    );
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.repeat || ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
        const chord = event.metaKey || event.ctrlKey || event.altKey;
        if (typing(event.target) && !chord && !["Enter", "Escape", "Tab"].includes(event.key))
          return;
        counts.keys += 1;
      },
      true,
    );
  });
}

const read = (page: Page) =>
  page.evaluate(() => {
    const counts = window.__presses ?? { pointer: 0, keys: 0 };
    return { pointer: counts.pointer, keys: counts.keys };
  });

/** The presses `task` takes: by pointer and by key, with each file chooser counted as 2. */
export async function countPresses(page: Page, task: () => Promise<void>) {
  let chooser = 0;
  const onChooser = () => {
    chooser += 2;
  };
  await install(page);
  const before = await read(page);
  page.on("filechooser", onChooser);
  try {
    await task();
  } finally {
    page.off("filechooser", onChooser);
  }
  const after = await read(page);
  const pointer = after.pointer - before.pointer + chooser;
  const keys = after.keys - before.keys;
  return { pointer, keys, total: pointer + keys };
}

/**
 * Fails when `task` takes more presses than `budget` (interaction standard EF-2). Run once on the
 * pointer path and once on the keyboard path: each must meet the budget.
 */
export async function expectPresses(page: Page, task: () => Promise<void>, budget: number) {
  const counted = await countPresses(page, task);
  expect(
    counted.total,
    `presses (${counted.pointer} pointer, ${counted.keys} keys)`,
  ).toBeLessThanOrEqual(budget);
  return counted;
}

/**
 * Drops `files` on `target` as a drag from the desktop does, and counts it as the one press a drop
 * is (interaction standard, section 3), since Playwright's drop fires no pointer press.
 */
export async function dropFiles(
  target: Locator,
  files: { name: string; mimeType: string; text?: string; base64?: string }[],
) {
  const page = target.page();
  const data = await page.evaluateHandle((list) => {
    const transfer = new DataTransfer();
    for (const f of list) {
      const bytes = f.base64
        ? Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))
        : (f.text ?? "");
      transfer.items.add(new File([bytes], f.name, { type: f.mimeType }));
    }
    return transfer;
  }, files);
  await target.dispatchEvent("dragover", { dataTransfer: data });
  await target.dispatchEvent("drop", { dataTransfer: data });
  await page.evaluate(() => {
    if (window.__presses) window.__presses.pointer += 1;
  });
}

/**
 * The Filter menu by keys alone, in 2 presses: `f`, the words typed, Enter on the first row once
 * `shown` draws (the Filter menu's type-ahead, RL-9).
 */
export async function filterByKeys(page: Page, typed: string, shown: Locator) {
  await expect(page.getByRole("combobox", { name: "Filter", exact: true })).toBeVisible();
  await expectPresses(
    page,
    async () => {
      await page.keyboard.press("f");
      await page.getByRole("combobox", { name: "Filter by" }).fill(typed);
      await expect(shown).toBeVisible();
      await page.keyboard.press("Enter");
    },
    2,
  );
}
