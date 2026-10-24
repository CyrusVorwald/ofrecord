import { appendFileSync } from "node:fs";
import type { Page, Request } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { dropFiles } from "./support/presses.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";

// A form's problems the browser can find show at once, and a send feels instant (owner, 24 October;
// docs/client-architecture.md, Checking a form): measured from the press, in the page's own clock.

const list = "/projects/purchasing/cases";

/** What a measure waits for: a text shown anywhere on the page, or a busy act. */
type Until = { text: string } | { busy: true };

/**
 * In the page: from the next press of the button labelled `name`, the milliseconds until each of
 * `wanted` first holds, looked for once a frame, so each is when it could first be seen.
 */
function watchFromPress([name, wanted]: [string, Record<string, Until>]) {
  // Where a problem or a reply shows: a field's problem, an alert or status, the toasts' region.
  const places = "[data-slot=field-error], [role=alert], [role=status], [aria-live], [role=region]";
  const shown = (pattern: string) =>
    [...document.querySelectorAll(places)].some((e) =>
      new RegExp(pattern).test(e.textContent ?? ""),
    );
  const test = (u: Until) =>
    "busy" in u ? !!document.querySelector("button[aria-busy=true]") : shown(u.text);
  const w = window as unknown as { __timed?: Promise<Record<string, number>> };
  w.__timed = new Promise((resolve) => {
    let pressed = 0;
    const found: Record<string, number> = {};
    const frame = () => {
      for (const [key, u] of Object.entries(wanted))
        if (found[key] === undefined && test(u)) found[key] = performance.now() - pressed;
      if (Object.keys(found).length === Object.keys(wanted).length) resolve(found);
      else if (performance.now() - pressed > 30_000) resolve(found);
      else requestAnimationFrame(frame);
    };
    const start = (event: Event) => {
      if (!(event.target as HTMLElement).closest("button")?.textContent?.includes(name)) return;
      document.removeEventListener("click", start, true);
      pressed = performance.now();
      (window as unknown as { __pressed: number }).__pressed = pressed;
      requestAnimationFrame(frame);
    };
    document.addEventListener("click", start, true);
  });
}

/**
 * Milliseconds from the next press of the button labelled `button` to the first moment each of
 * `until` holds, in the page's own clock and not the test's.
 */
async function timed<K extends string>(
  page: Page,
  button: string,
  until: Record<K, Until>,
  press: () => Promise<void>,
): Promise<Record<K, number>> {
  await page.evaluate(watchFromPress, [button, until] as [string, Record<string, Until>]);
  await press();
  return page.evaluate(
    () => (window as unknown as { __timed: Promise<Record<string, number>> }).__timed,
  ) as Promise<Record<K, number>>;
}

/** A measure, kept where `FORMS_INSTANT_TIMINGS` names when it is set, for the lane's report. */
function record(line: string) {
  test.info().annotations.push({ type: "timing", description: line });
  const file = process.env.FORMS_INSTANT_TIMINGS;
  if (file) appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
}

/** The requests that would start a case for real, not its dry run. */
function commits(page: Page) {
  const sent: Request[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (r.method() === "POST" && /\/cases$/.test(url.pathname) && !url.searchParams.has("dry_run"))
      sent.push(r);
  });
  return sent;
}

test("an empty New case shows every problem the browser finds at once, and sends nothing to commit", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  const sent = commits(page);
  await page.goto(`${list}/new`);
  const item = page.getByRole("textbox", { name: "Item" });
  await expect(item).toBeFocused();
  // Let the contracts load as an idle page loads them.
  await page.waitForLoadState("networkidle");
  const { shown: ms } = await timed(
    page,
    "Submit request",
    { shown: { text: "Item is required\\." } },
    () => page.getByRole("button", { name: "Submit request" }).click(),
  );
  record(`invalid New case: press to problems shown ${ms.toFixed(1)} ms`);
  expect(ms).toBeLessThan(100);
  await expect(item).toHaveAccessibleDescription(/Item is required\.$/);
  await expect(item).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Vendor" })).toHaveAccessibleDescription(
    "Vendor is required.",
  );
  // Nothing was sent to start a case; only the dry run asked the server.
  await page.waitForLoadState("networkidle");
  expect(sent).toHaveLength(0);
  // A field's problem goes as it is edited, and comes back only on the next submit.
  await item.fill("Chairs");
  await expect(item).not.toHaveAccessibleDescription(/Item is required\.$/);
  expect(await axe(page)).toEqual([]);
});

test("a valid New case shows Sending at the press, and is done when the server answers", async ({
  page,
  signedIn,
}) => {
  test.setTimeout(90_000);
  await signedIn("requester");
  for (const files of [2]) {
    const run = marker();
    await page.goto(list);
    await page.locator("#main header").getByRole("link", { name: "New case", exact: true }).click();
    const item = page.getByRole("textbox", { name: "Item" });
    await item.fill(`Chairs ${run}`);
    await page.getByRole("textbox", { name: "Amount" }).fill("1,250.00");
    await page.getByRole("textbox", { name: "Vendor" }).fill(`Northwind ${run}`);
    await page.getByRole("textbox", { name: "Reason for the purchase" }).fill(`Chairs ${run}`);
    const quote = `quote-${run}.txt`;
    if (files) {
      await dropFiles(item, [
        { name: quote, mimeType: "text/plain", text: `Northwind ${run} quote, 1,250.00 USD.` },
        { name: `notes-${run}.txt`, mimeType: "text/plain", text: `Why Northwind ${run}.` },
      ]);
      // Each file uploaded and read, its type set or proposed.
      for (const name of [quote, `notes-${run}.txt`])
        await expect(
          page.getByRole("button", { name: new RegExp(`Type of ${name}$`) }),
        ).toBeVisible({
          timeout: 30_000,
        });
    }
    await page.waitForLoadState("networkidle");
    const ms = await timed(
      page,
      "Submit request",
      { sending: { busy: true }, done: { text: "(Sent to .+ for .+|Started Case \\d+)\\." } },
      () => page.getByRole("button", { name: "Submit request" }).click(),
    );
    // When the start's answer arrived, from the browser's own timing of the request.
    const answered = await page.evaluate(() => {
      const pressed = (window as unknown as { __pressed: number }).__pressed;
      const start = performance
        .getEntriesByType("resource")
        .filter((e) => {
          const url = new URL(e.name);
          return (
            /\/cases$/.test(url.pathname) &&
            !url.searchParams.has("dry_run") &&
            e.startTime >= pressed
          );
        })
        .pop() as PerformanceResourceTiming | undefined;
      return start ? start.responseEnd - pressed : Number.NaN;
    });
    record(
      `valid New case, ${files} files: press to Sending ${ms.sending?.toFixed(1)} ms, to the server's answer ${answered.toFixed(0)} ms, to done ${ms.done?.toFixed(0)} ms`,
    );
    expect(ms.sending).toBeLessThan(100);
    expect(ms.done).toBeGreaterThan(0);
  }
});

test("a form the browser refuses also shows, in the same round, what only the server knows", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const run = marker();
  const project = await projectWithTemplate(admin.ctx, `Instant ${run}`);
  const calls = api(admin.ctx);
  try {
    await grantRole(admin.ctx, "requester@example.com", "Requester", project.id);
    await signedIn("requester");
    // The change feed would tell the page the process went; held, only the server knows.
    await page.route(/\/api\/v1\/events/, () => {});
    const processes = await calls.get<{ items: { id: string; slug: string; name: string }[] }>(
      `/api/v1/projects/${project.id}/processes`,
    );
    const process = processes.items[0];
    if (!process) throw new Error("The template made no process.");
    await page.goto(`/projects/${project.slug}/cases/new`);
    await expect(page.getByRole("textbox", { name: "Item" })).toBeFocused();
    // Archived by another hand while the form is open: only the server knows.
    await calls.post(`/api/v1/projects/${project.id}/processes/${process.id}/archive`, {});
    const sent = commits(page);
    await page.getByRole("button", { name: /^(Submit request|Start case)$/ }).click();
    // The browser's problems at once, the server's refusal beside them once its dry run answers.
    await expect(page.getByRole("textbox", { name: "Item" })).toHaveAccessibleDescription(
      /Item is required\.$/,
    );
    await expect(page.getByText(`${process.name} is archived. Restore it first.`)).toBeVisible();
    expect(sent).toHaveLength(0);
    expect(await axe(page)).toEqual([]);
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});

test("a New case the browser takes but the server refuses shows the server's refusal", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const run = marker();
  const project = await projectWithTemplate(admin.ctx, `Instant ${run}`);
  const calls = api(admin.ctx);
  try {
    await grantRole(admin.ctx, "requester@example.com", "Requester", project.id);
    await signedIn("requester");
    // The change feed would tell the page the process went; held, only the server knows.
    await page.route(/\/api\/v1\/events/, () => {});
    const processes = await calls.get<{ items: { id: string; name: string }[] }>(
      `/api/v1/projects/${project.id}/processes`,
    );
    const process = processes.items[0];
    if (!process) throw new Error("The template made no process.");
    await page.goto(`/projects/${project.slug}/cases/new`);
    await page.getByRole("textbox", { name: "Item" }).fill(`Chairs ${run}`);
    await page.getByRole("textbox", { name: "Amount" }).fill("10");
    await page.getByRole("textbox", { name: "Vendor" }).fill(`Northwind ${run}`);
    await page.getByRole("textbox", { name: "Reason for the purchase" }).fill("Chairs");
    await calls.post(`/api/v1/projects/${project.id}/processes/${process.id}/archive`, {});
    await page.getByRole("button", { name: /^(Submit request|Start case)$/ }).click();
    await expect(page.getByText(`${process.name} is archived. Restore it first.`)).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});
