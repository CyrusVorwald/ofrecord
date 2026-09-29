import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Page, Request } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { startPurchase } from "./support/purchase.ts";
import { signedInPage } from "./support/session.ts";

// Adding a file to a requirement from the case page, against the running app.

const quotePdf = readFileSync(new URL("../src/testing/quote.pdf", import.meta.url));

async function axe(page: Page) {
  const scan = await new AxeBuilder({ page }).analyze();
  return scan.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`);
}

interface Read {
  evaluation: { requirements: { id: string; explanation: string }[] };
  evidence: { document_name: string | null; file_text: string | null }[];
}

test("a requester adds a PDF to the documents of a new case, and it opens in the page", async ({
  page,
  playwright,
  baseURL,
}) => {
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  const run = marker();
  const started = await startPurchase({ requester: requester.ctx, marker: run });
  const read = () => api(requester.ctx).get<Read>(started.casePath);
  const explanation = async () =>
    (await read()).evaluation.requirements.find((r) => r.id === "documents")?.explanation ?? "";
  const requests: { request: Request; at: number }[] = [];
  page.on("request", (request) => requests.push({ request, at: Date.now() }));

  await page.goto(`/projects/purchasing/cases/${started.caseId}?requirement=documents`);
  const detail = page.getByRole("region", { name: "Quote and justification" });
  const before = await explanation();
  await expect(detail.getByText(before, { exact: true })).toBeVisible();
  const type = detail.getByRole("combobox", { name: "What is it?" });
  await expect(type).toHaveValue("quote");

  const chooser = page.waitForEvent("filechooser");
  await detail.getByRole("button", { name: "Choose file" }).click();
  await (await chooser).setFiles({
    name: "northwind-quote.pdf",
    mimeType: "application/pdf",
    buffer: quotePdf,
  });
  const name = `Northwind quote ${run}`;
  const nameField = detail.getByRole("textbox", { name: "Name" });
  await expect(nameField).toHaveValue("northwind-quote.pdf");
  await nameField.fill(name);
  expect(await axe(page)).toEqual([]);

  const answered = page.waitForResponse(/\/add-evidence$/);
  await detail.getByRole("button", { name: "Add file" }).click();
  const response = await answered;
  const answeredAt = Date.now();
  expect(response.status()).toBe(200);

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
  await expect(detail.getByRole("status").first().locator("p")).toHaveText([
    name,
    "Just added",
    now,
  ]);
  await expect(type).toHaveValue("justification");

  // One reservation, one upload to the app's own origin, one command, and nothing about the case
  // asked again while the command was answered; other reads follow events from other tests.
  const origin = new URL(baseURL as string).origin;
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
  expect(await axe(page)).toEqual([]);

  await link.click();
  const viewer = page.getByRole("region", { name });
  await expect(viewer.getByRole("img", { name: "Page 1" }).locator("img").first()).toBeVisible();
});
