import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { addToContext, contextFixtureUrl, expectNoAxeViolations } from "./support/page.ts";
import { startPurchase } from "./support/purchase.ts";
import { actAs } from "./support/session.ts";

// The case brief against the running app (ADR 0018, section 4; wave 6, slice E): the demo's
// scripted meeting arrives on a case with mail and chat linked, the worker drafts the uploader's
// brief past the threshold with the committed replies, "Why is this here" opens the transcript line
// a line rests on, a follow-up is reviewed on its Draft's page and sent there, and the brief turns
// stale once new context arrives.

const VTT = readFileSync(fileURLToPath(new URL("../../../dev/demo-meeting.vtt", import.meta.url)));

test("the demo meeting's brief appears, cites its sources, has a follow-up reviewed and sent, and turns stale", async ({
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
      url: contextFixtureUrl(source, id),
    });
  await actAs(page, requester);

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

  // A follow-up opens its Draft's page by Review, where it is sent as the requester's own comment
  // under the act the server names (`sendLabel`); the page then goes to the case, so the spec goes
  // back to the brief's tab itself, where the follow-up reads Sent.
  const followUps = page.getByRole("region", { name: "Follow-ups" });
  await followUps.getByRole("link", { name: "Review" }).first().click();
  await page.getByRole("button", { name: "Post comment" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/drafts/"));
  await page.goto(`/projects/purchasing/cases/${at.case_id}?tab=brief`);
  await expect(followUps.getByText("Sent")).toBeVisible({ timeout: 15_000 });

  // New context arrives: the brief says it has changed since.
  await client.post(`/api/v1/projects/${at.project_id}/cases/${at.case_id}/context`, {
    url: contextFixtureUrl("slack", "C024BE91L/1760000000.000100"),
  });
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("Something it read has changed since this brief.")).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
});

// A brief asked for in one tab is followed in another as it is written (quality web-9b2): page B
// opens the Brief tab first, then page A, in the same session, drafts the brief. B is told when
// the brief's first Draft is made, reads the brief again, and follows its turn while the fixture
// model writes it, a word every 20 ms.
test("a brief asked for in one tab is followed in another as it is written @desktop", async ({
  page,
  person,
}) => {
  test.setTimeout(90_000);
  const requester = await person("requester");
  await actAs(page, requester);
  const other = await page.context().newPage();
  const driven = await startPurchase({ requester: requester.ctx, marker: marker() });
  const briefTab = `/projects/purchasing/cases/${driven.caseId}?tab=brief`;
  try {
    await other.goto(briefTab);
    await expect(other.getByRole("button", { name: "Draft the brief" })).toBeVisible();
    await page.goto(briefTab);
    await page.getByRole("button", { name: "Draft the brief" }).click();
    await expect(other.getByText(/^Drafting at your request, started at \d\d:\d\d\./)).toBeVisible({
      timeout: 15_000,
    });
    await expect(other.getByRole("button", { name: "Drafting" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(other.getByText(/^Drafted by the assistant for you,/)).toBeVisible({
      timeout: 30_000,
    });
    await expect(other.getByRole("button", { name: "Draft again" })).toBeEnabled();
  } finally {
    await other.close();
  }
});
