import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { signedInPage } from "./support/session.ts";

// An object's attributes against the running app, in a project of the test's own, so the shared
// Purchasing object never gains or loses an attribute under parallel workers.

const inUse =
  "Purchase request uses Amount in Legal review. The form Purchase request sets Amount. Remove it there to archive Amount.";

test("an administrator creates an object, then adds a choice with two options, renames one and makes it required, keeps it across a reload, and archives it, while Amount, which the process uses, is refused", async ({
  page,
  playwright,
  baseURL,
}) => {
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Objects ${marker()}`);
  try {
    await page.goto(`/settings/projects/${slug}`);
    await page.getByRole("button", { name: "New object" }).click();
    const newObject = page.getByRole("form", { name: "New object" });
    await newObject.getByRole("textbox", { name: "Name", exact: true }).fill("Site");
    await newObject.getByRole("textbox", { name: "Plural name" }).fill("Sites");
    await newObject.getByRole("button", { name: "Create object" }).click();
    await expect(page).toHaveURL(`/projects/${slug}/objects/site/attributes`);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(page.getByText("No attributes")).toBeVisible();

    await page.goto(`/projects/${slug}/objects/purchase-request/attributes`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Purchase requests");
    const rows = page.getByRole("list", { name: "Attributes" });
    const row = (name: string) => rows.getByRole("button", { name: new RegExp(`^${name}`) });
    await expect(row("Amount")).toHaveText("AmountCurrencyUSDRequired");

    await page.getByRole("button", { name: "Add attribute" }).click();
    const form = page.getByRole("form", { name: "New attribute" });
    await expect(form.getByRole("textbox", { name: "Name" })).toBeFocused();
    await form.getByRole("textbox", { name: "Name" }).fill("Priority");
    await expect(form.getByText("Key priority")).toBeVisible();
    await form.getByRole("combobox", { name: "Type" }).selectOption({ label: "Choice" });
    await form.getByRole("button", { name: "Add option" }).click();
    await expect(form.getByRole("textbox", { name: "Option 1" })).toBeFocused();
    await page.keyboard.type("Low");
    // Enter in a label adds the next option rather than sending the form.
    await page.keyboard.press("Enter");
    await expect(form.getByRole("textbox", { name: "Option 2" })).toBeFocused();
    await page.keyboard.type("High");
    await form.getByRole("button", { name: "Add attribute" }).click();
    await expect(row("Priority")).toBeFocused();
    await expect(row("Priority")).toHaveText("PriorityChoiceLow, High");
    expect(await axe(page)).toEqual([]);

    await row("Priority").click();
    const open = page.getByRole("group", { name: "Priority" });
    const options = open.getByRole("group", { name: "Options" });
    await expect(options.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
    await options.getByRole("textbox", { name: "Option 2" }).fill("Urgent");
    await open.getByRole("checkbox", { name: "Required" }).check();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(row("Priority")).toBeFocused();
    await expect(row("Priority")).toHaveText("PriorityChoiceRequiredLow, Urgent");

    await page.reload();
    await expect(row("Priority")).toHaveText("PriorityChoiceRequiredLow, Urgent");
    await row("Priority").click();
    await expect(
      page.getByRole("group", { name: "Options" }).getByRole("textbox", { name: "Option 2" }),
    ).toHaveValue("Urgent");
    await page.keyboard.press("Escape");
    await expect(row("Priority")).toBeFocused();

    await row("Amount").click();
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    const confirmAmount = page.getByRole("group", { name: "Archive attribute" });
    await expect(confirmAmount).toContainText("Archive the attribute. Its values stay readable.");
    await confirmAmount.getByRole("button", { name: "Archive attribute" }).click();
    await expect(confirmAmount.getByRole("alert")).toContainText(inUse);
    await confirmAmount.getByRole("button", { name: "Cancel" }).click();
    await page.keyboard.press("Escape");

    await row("Priority").click();
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await page
      .getByRole("group", { name: "Archive attribute" })
      .getByRole("button", { name: "Archive attribute" })
      .click();
    await expect(row("Priority")).toHaveCount(0);
    await expect(page.getByText("Archived (1)")).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
