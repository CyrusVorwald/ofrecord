import { readFileSync } from "node:fs";
import type { Request } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { countPresses, dropFiles } from "./support/presses.ts";
import { startPurchase } from "./support/purchase.ts";

// Adding a file to a requirement from the case page, against the running app.

const quotePdf = readFileSync(new URL("../src/testing/quote.pdf", import.meta.url));

interface Read {
  evaluation: { requirements: { id: string; explanation: string }[] };
  evidence: { document_name: string | null; file_text: string | null }[];
}

test("a requester drops a PDF on the documents of a new case: one press, added at once, and it opens in the page", async ({
  page,
  signedIn,
  origin,
}) => {
  const requester = await signedIn("requester");
  const run = marker();
  const started = await startPurchase({ requester: requester.ctx, marker: run });
  const read = () => api(requester.ctx).get<Read>(started.casePath);
  const explanation = async () =>
    (await read()).evaluation.requirements.find((r) => r.id === "documents")?.explanation ?? "";
  const requests: { request: Request; at: number }[] = [];
  page.on("request", (request) => requests.push({ request, at: Date.now() }));
  // When the command's answer reached the page, before the page reads anything after it.
  let answeredAt = 0;
  page.on("response", (response) => {
    if (/\/add-evidence$/.test(response.url())) answeredAt = Date.now();
  });

  await page.goto("/work");
  await page.goto(`/projects/purchasing/cases/${started.caseId}?requirement=documents`);
  const detail = page.getByRole("region", { name: "Quote" });
  const before = await explanation();
  await expect(detail.getByText(before, { exact: true })).toBeVisible();
  // No "What is it?" first and no Name field: the file's type and name are read from it.
  await expect(detail.getByRole("combobox", { name: "What is it?" })).toHaveCount(0);
  await expectNoAxeViolations(page);

  const name = `northwind-quote-${run}.pdf`;
  const answered = page.waitForResponse(/\/add-evidence$/);
  // One drop anywhere on the requirement's detail; the quote is the one type missing, by rule.
  const presses = await countPresses(page, async () => {
    await dropFiles(detail.getByText(before, { exact: true }), [
      { name, mimeType: "application/pdf", base64: quotePdf.toString("base64") },
    ]);
    await answered;
  });
  expect(presses.total).toBe(1);

  // The new row, with its file line, takes focus and is marked, and the row as shown and the
  // requirement's explanation now are announced.
  const link = detail.getByRole("link", { name, exact: true });
  await expect(link).toBeFocused();
  await expect(link.locator("xpath=ancestor::li").getByText("Just added")).toBeVisible();
  const after = await read();
  const fileText = after.evidence.find((e) => e.document_name === name)?.file_text;
  expect(fileText).toMatch(/^PDF, /);
  await expect(detail.getByText(fileText as string)).toBeVisible();
  const now = await explanation();
  expect(now).not.toBe(before);
  await expect(detail.getByText(now, { exact: true }).first()).toBeVisible();

  // One reservation, one upload to the app's own origin, one command, and nothing about the case
  // asked again while the command was answered; other reads follow events from other tests.
  const sent = (pattern: RegExp, method: string) =>
    requests.filter(({ request }) => request.method() === method && pattern.test(request.url()));
  expect(sent(/\/uploads$/, "POST")).toHaveLength(1);
  expect(sent(/\/add-evidence$/, "POST")).toHaveLength(1);
  const puts = sent(/./, "PUT");
  expect(puts.map(({ request }) => new URL(request.url()).origin)).toEqual([origin]);
  const command = sent(/\/add-evidence$/, "POST")[0];
  const during = requests.filter(
    ({ request, at }) =>
      command && at > command.at && at < answeredAt && request.url().includes(started.caseId),
  );
  expect(during.map(({ request }) => request.url())).toEqual([]);
  await expectNoAxeViolations(page);

  // Adding left no history entry behind: one Back leaves the case, and Forward returns (R2-B2).
  await page.goBack();
  await expect(page).toHaveURL(/\/work(\?|$)/);
  await page.goForward();
  await expect(link).toBeVisible();
  await link.click();
  const viewer = page.getByRole("region", { name });
  await expect(viewer.getByRole("img", { name: "Page 1" }).locator("img").first()).toBeVisible();
});
