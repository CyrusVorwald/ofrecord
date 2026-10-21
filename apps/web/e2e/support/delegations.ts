import type { Page } from "@playwright/test";
import { expect } from "./fixtures.ts";

/**
 * Delegates approvals to Rowan Reviewer in Settings, Delegations, where the page is open: in
 * `projectName` where the form asks, from `starts` when given, through `until`, with `reason`;
 * answers the delegation's id once the server made it.
 */
export async function delegateApprovals(
  page: Page,
  {
    projectName,
    starts,
    until,
    reason,
  }: { projectName: string; starts?: string; until: string; reason?: string },
): Promise<string> {
  await page.getByRole("button", { name: "Delegate", expanded: false }).click();
  const form = page.getByRole("form", { name: "Delegate decisions" });
  const projects = form.getByRole("combobox", { name: "Project" });
  if (await projects.count()) await projects.selectOption({ label: projectName });
  await form.getByRole("combobox", { name: "To" }).selectOption({ label: "Rowan Reviewer" });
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
  return ((await answer.json()) as { id: string }).id;
}
