import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { addToContext, expectNoAxeViolations } from "./support/page.ts";
import { startPurchase } from "./support/purchase.ts";

// The case brief against the running app (ADR 0018, section 4; wave 6, slice E): the demo's
// scripted meeting arrives on a case with mail and chat linked, the worker drafts the uploader's
// brief past the threshold with the committed replies, "Why is this here" opens the transcript line
// a line rests on, a follow-up is sent in place, and the brief turns stale once new context arrives.

const fixtureUrl = (source: string, id: string) =>
  `https://context.ofrecord.test/${source}/${encodeURIComponent(id)}`;
const VTT = readFileSync(fileURLToPath(new URL("../../../dev/demo-meeting.vtt", import.meta.url)));

test("the demo meeting's brief appears, cites its sources, sends a follow-up, and turns stale", async ({
  page,
  person,
}) => {
  test.setTimeout(180_000);
  const requester = await person("requester");
  const driven = await startPurchase({ requester: requester.ctx, marker: marker() });
  const at = { project_id: driven.projectId, case_id: driven.caseId };
  const client = api(requester.ctx);
  for (const [source, id] of [
    ["outlook", "AAMkAGI2TG94BBB="],
    ["teams", "19:procurement@thread.v2/1760000000001"],
  ] as const)
    await client.post(`/api/v1/projects/${at.project_id}/cases/${at.case_id}/context`, {
      url: fixtureUrl(source, id),
    });
  await page.context().addCookies((await requester.ctx.storageState()).cookies);

  // The meeting arrives: its transcript, uploaded as Teams exports it.
  await page.goto(`/projects/purchasing/cases/${at.case_id}?tab=context`);
  await addToContext(page, "Add meeting");
  const dialog = page.getByRole("dialog", { name: "Add meeting" });
  await dialog.getByRole("textbox", { name: "Title" }).fill("Records retention review");
  await dialog.getByRole("button", { name: "Add" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Records retention review" }),
  ).toBeVisible();
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "review.vtt", mimeType: "text/vtt", buffer: VTT });
  await expect(page.getByText("Uploaded transcript").first()).toBeVisible({ timeout: 15_000 });

  // The worker drafts the uploader's brief without asking; the tab shows it once the server has it.
  await page.goto(`/projects/purchasing/cases/${at.case_id}?tab=brief`);
  await expect(async () => {
    await page.reload();
    await expect(page.getByText(/when a meeting's transcript arrived/)).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByRole("heading", { name: "What conflicts" })).toBeVisible();
  await expect(page.getByText(/30 November 2026 \("the end of next month"\)/)).toBeVisible();
  await expectNoAxeViolations(page);

  // "Why is this here" opens the line of the transcript it rests on, with who said it.
  const line = page.getByRole("listitem").filter({ hasText: "the end of next month" });
  await line.hover();
  await line.getByRole("button", { name: "Why is this here" }).click();
  const why = page.getByRole("dialog");
  await expect(why.getByText(/we can hold the January dates/)).toBeVisible();
  await expect(why.getByText("Dana Pike")).toBeVisible();
  await page.keyboard.press("Escape");

  // A follow-up is sent in place, as the requester's own comment.
  const followUps = page.getByRole("region", { name: "Follow-ups" });
  await followUps.getByRole("button", { name: "Send" }).first().click();
  await expect(followUps.getByText("Sent")).toBeVisible({ timeout: 15_000 });

  // New context arrives: the brief says it has changed since.
  await client.post(`/api/v1/projects/${at.project_id}/cases/${at.case_id}/context`, {
    url: fixtureUrl("slack", "C024BE91L/1760000000.000100"),
  });
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("Something it read has changed since this brief.")).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
});
