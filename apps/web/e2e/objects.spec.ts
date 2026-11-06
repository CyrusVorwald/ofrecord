import type { APIRequestContext } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import type { AttributeUses } from "../src/lib/tables.ts";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, typeInCombobox } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";

// An object's attributes against the running app, in a project of the test's own, so the shared
// Purchasing object never gains or loses an attribute under parallel workers.

test("an administrator creates an object, then adds a choice with two options, renames one and makes it required, keeps it across a reload, and archives it, while Amount, which the process uses, is refused", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const { id, slug } = await projectWithTemplate(admin.ctx, `Objects ${marker()}`);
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
    // Each row says what uses it, as the Archive below is then not offered (OR-10).
    await expect(row("Amount")).toHaveAccessibleName(
      "Amount Currency USD Required Used by Purchase request, the form Purchase request",
    );

    await page.getByRole("button", { name: "Add attribute" }).click();
    const form = page.getByRole("form", { name: "New attribute" });
    await expect(form.getByRole("textbox", { name: "Name" })).toBeFocused();
    await form.getByRole("textbox", { name: "Name" }).fill("Priority");
    // The key the API uses waits under More (A18).
    await form.getByRole("button", { name: "More" }).click();
    await expect(form.getByText(/^Key used by the API/)).toHaveText(
      "Key used by the API: priority",
    );
    // The type is chosen by typing, from a list that says what each holds.
    await typeInCombobox(form.getByRole("combobox", { name: "Type" }), "one option");
    await page.getByRole("option", { name: "Choice One option from a list" }).click();
    await form.getByRole("button", { name: "Add option" }).click();
    await expect(form.getByRole("textbox", { name: "Option 1" })).toBeFocused();
    await page.keyboard.type("Low");
    // Enter in a label adds the next option rather than sending the form.
    await page.keyboard.press("Enter");
    await expect(form.getByRole("textbox", { name: "Option 2" })).toBeFocused();
    await page.keyboard.type("High");
    await form.getByRole("button", { name: "Add attribute" }).click();
    await expect(row("Priority")).toBeFocused();
    await expect(row("Priority")).toHaveAccessibleName("Priority Choice Low, High");
    await expectNoAxeViolations(page);

    await row("Priority").click();
    // A row opens a dialog over the list (wave 7, CT-3).
    const open = page.getByRole("dialog", { name: "Edit Priority" });
    const options = open.getByRole("group", { name: "Options" });
    await expect(options.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
    await options.getByRole("textbox", { name: "Option 2" }).fill("Urgent");
    await open.getByRole("checkbox", { name: "Required" }).check();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(row("Priority")).toBeFocused();
    await expect(row("Priority")).toHaveAccessibleName("Priority Choice Low, Urgent Required");

    await page.reload();
    await expect(row("Priority")).toHaveAccessibleName("Priority Choice Low, Urgent Required");
    await row("Priority").click();
    await expect(
      page.getByRole("group", { name: "Options" }).getByRole("textbox", { name: "Option 2" }),
    ).toHaveValue("Urgent");
    await page.keyboard.press("Escape");
    await expect(row("Priority")).toBeFocused();

    // Amount is in use: Archive is not offered, and says why where it stands. The browser never
    // sends it, so the server's own attribute-in-use refusal is proved by the service's
    // attribute-in-use.test.ts and attribute-uses.test.ts, the race included (review S7).
    await row("Amount").click();
    const archiveAmount = page.getByRole("button", { name: "Archive", exact: true });
    await expect(archiveAmount).toBeDisabled();
    await expect(archiveAmount).toHaveAccessibleDescription(await archiveRefusal(admin.ctx, id));
    await page.keyboard.press("Escape");

    await row("Priority").click();
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    // Sent at once, with Undo in its toast, not asked first (final review S15).
    await expect(page.getByText("Archived Priority")).toBeVisible();
    await expect(row("Priority")).toHaveCount(0);
    await expect(page.getByText("Archived (1)")).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

/** Why archiving the purchase request's Amount is refused, as `list-attribute-uses` answers it. */
async function archiveRefusal(ctx: APIRequestContext, projectId: string): Promise<string> {
  const calls = api(ctx);
  const { items: objects } = await calls.get<ListPage<{ id: string; slug: string }>>(
    `/api/v1/objects?project_id=${projectId}`,
  );
  const object = objects.find((o) => o.slug === "purchase-request")?.id;
  const [attributes, uses] = await Promise.all([
    calls.get<ListPage<{ id: string; slug: string }>>(`/api/v1/attributes?object_id=${object}`),
    calls.get<{ items: AttributeUses[] }>(`/api/v1/attribute-uses?object_id=${object}`),
  ]);
  const amount = attributes.items.find((a) => a.slug === "amount")?.id;
  const refusal = uses.items.find((u) => u.attribute_id === amount)?.archive_refusal;
  // Legal review names it, so the refusal says where, as the engine's sentence does.
  expect(refusal, "Amount's archive refusal").toContain("Legal review");
  return refusal as string;
}
