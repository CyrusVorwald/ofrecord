import type { Page } from "@playwright/test";
import { expect } from "./fixtures.ts";

/**
 * Delegates approvals to Rowan Reviewer in Settings, Delegations, where the page is open: in
 * `projectNames` alone where the form lists the reader's projects, from `starts` when given,
 * through `until`, with `reason`; answers the delegation's id, or its group's for several, once
 * the server made it.
 */
export async function delegateApprovals(
  page: Page,
  {
    projectNames,
    starts,
    until,
    reason,
  }: { projectNames: string[]; starts?: string; until: string; reason?: string },
): Promise<string> {
  await page.getByRole("button", { name: "Delegate", expanded: false }).click();
  const form = page.getByRole("form", { name: "Delegate decisions" });
  await form.getByRole("combobox", { name: "To" }).selectOption({ label: "Rowan Reviewer" });
  const projects = form.getByRole("group", { name: "Projects" });
  if (await projects.count())
    for (const box of await projects.getByRole("checkbox").all()) {
      // The project's name leads its field's text; why a delegate cannot act there follows it.
      const label = await box.evaluate((el) => el.closest("[data-slot=field]")?.textContent ?? "");
      const wanted = projectNames.some((p) => label.startsWith(p));
      if (wanted) await box.check();
      else if ((await box.getAttribute("aria-disabled")) !== "true") await box.uncheck();
    }
  await form.getByRole("checkbox", { name: "Approvals" }).check();
  if (starts) await form.getByLabel("Starting").fill(starts);
  await form.getByLabel("Until").fill(until);
  if (reason) await form.getByRole("textbox", { name: "Reason (optional)" }).fill(reason);
  const [answer] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith("/delegations") && r.request().method() === "POST",
    ),
    form.getByRole("button", { name: "Delegate" }).click(),
  ]);
  expect(answer.status()).toBe(201);
  const made = (await answer.json()) as { id?: string; items?: { group_id: string | null }[] };
  return made.id ?? made.items?.[0]?.group_id ?? "";
}
