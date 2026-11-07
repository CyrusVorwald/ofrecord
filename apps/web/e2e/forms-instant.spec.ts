import { appendFileSync } from "node:fs";
import type { Page, Request } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, followSummary, nextFrames } from "./support/page.ts";
import { dropFiles } from "./support/presses.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";

// A form's problems the browser can find show at once, and a send feels instant (owner, 24 October;
// docs/client-architecture.md, Checking a form): measured from the press, in the page's own clock.

const list = "/projects/purchasing/cases";

/** What a measure waits for: a text shown anywhere on the page, a busy act, or a page opened. */
type Until = { text: string } | { busy: true } | { at: string };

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
    "busy" in u
      ? !!document.querySelector("button[aria-busy=true]")
      : "at" in u
        ? new RegExp(u.at).test(location.pathname)
        : shown(u.text);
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

test("an empty New case shows every problem the browser finds at once, within 150 ms, and sends nothing to commit", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  const sent = commits(page);
  await page.goto(`${list}/new`);
  const item = page.getByRole("textbox", { name: "Item" });
  await expect(item).toBeFocused();
  // Let the contracts load as an idle page loads them (api.ts, preloadChecks, on an idle callback):
  // the page's network gone quiet is that idle, which the press below is timed from.
  await page.waitForLoadState("networkidle");
  const { shown: ms } = await timed(
    page,
    "Submit request",
    { shown: { text: "Item is required\\." } },
    () => page.getByRole("button", { name: "Submit request" }).click(),
  );
  record(`invalid New case: press to problems shown ${ms.toFixed(1)} ms`);
  // At once is about 35 to 50 ms here; 150 leaves room for a loaded machine (seen at load 40)
  // without letting a round trip pass, which takes at least a server's answer.
  expect(ms).toBeLessThan(150);
  await expect(item).toHaveAccessibleDescription(/Item is required\.$/);
  // The error summary takes focus (IN-5, FM-1); its link goes to the field.
  await followSummary(page, "Item is required.", item);
  await expect(page.getByRole("textbox", { name: "Vendor" })).toHaveAccessibleDescription(
    "Vendor is required.",
  );
  // Nothing was sent to start a case; only the dry run asked the server. A start is sent from the
  // press's own handler, so two frames after the problems show, it would have been asked for.
  await nextFrames(page);
  expect(sent).toHaveLength(0);
  // A field's problem goes as it is edited, and comes back only on the next submit.
  await item.fill("Chairs");
  await expect(item).not.toHaveAccessibleDescription(/Item is required\.$/);
  await expectNoAxeViolations(page);
});

test("a valid New case shows Sending at the press, and is done when the server answers", async ({
  page,
  signedIn,
  isMobile,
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
      // A proposed type binds only once the person confirms it (b81e7e78, CP-3), and both files
      // are proposed as quotes.
      for (const name of [quote, `notes-${run}.txt`])
        await page.getByRole("button", { name: `Confirm ${name} is Quote` }).click();
    }
    await page.waitForLoadState("networkidle");
    const ms = await timed(
      page,
      "Submit request",
      // In the dialog the start is said in a toast as the dialog closes; a phone has New case as
      // its page, which says only whom the case went to and opens the case (the route's onStarted).
      isMobile
        ? { sending: { busy: true }, done: { at: "/cases/[0-9a-f-]{36}$" } }
        : { sending: { busy: true }, done: { text: "(Sent to .+ for .+|Started Case \\d+)\\." } },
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
    expect(ms.sending).toBeLessThan(150);
    expect(ms.done).toBeGreaterThan(0);
  }
});

type SignedInAs = Parameters<Parameters<typeof test>[2]>[0]["signedIn"];

/**
 * New case open for the requester in a project of its own, its process archived by another hand
 * once `fill` has run: the change feed held, so only the server knows. Runs `then` with the
 * process's name, and removes the project after.
 */
async function archivedUnderTheForm(
  page: Page,
  signedIn: SignedInAs,
  fill: () => Promise<void>,
  then: (processName: string) => Promise<void>,
) {
  const admin = await signedIn("admin");
  const project = await projectWithTemplate(admin.ctx, `Instant ${marker()}`);
  const calls = api(admin.ctx);
  try {
    await grantRole(admin.ctx, "requester@example.com", "Requester", project.id);
    await signedIn("requester");
    await page.route(/\/api\/v1\/events/, () => {});
    const processes = await calls.get<{ items: { id: string; name: string }[] }>(
      `/api/v1/projects/${project.id}/processes`,
    );
    const process = processes.items[0];
    if (!process) throw new Error("The template made no process.");
    await page.goto(`/projects/${project.slug}/cases/new`);
    await expect(page.getByRole("textbox", { name: "Item" })).toBeFocused();
    await fill();
    await calls.post(`/api/v1/projects/${project.id}/processes/${process.id}/archive`, {});
    await page.getByRole("button", { name: /^(Submit request|Start case)$/ }).click();
    await then(process.name);
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
}

test("a form the browser refuses also shows, in the same round, what only the server knows", async ({
  page,
  signedIn,
}) => {
  const sent = commits(page);
  await archivedUnderTheForm(
    page,
    signedIn,
    async () => {},
    async (process) => {
      // The browser's problems at once, the server's refusal beside them once its dry run answers.
      await expect(page.getByRole("textbox", { name: "Item" })).toHaveAccessibleDescription(
        /Item is required\.$/,
      );
      await expect(page.getByText(`${process} is archived. Restore it first.`)).toBeVisible();
      expect(sent).toHaveLength(0);
      await expectNoAxeViolations(page);
    },
  );
});

test("a New case the browser takes but the server refuses shows the server's refusal", async ({
  page,
  signedIn,
}) => {
  await archivedUnderTheForm(
    page,
    signedIn,
    async () => {
      await page.getByRole("textbox", { name: "Item" }).fill("Chairs");
      await page.getByRole("textbox", { name: "Amount" }).fill("10");
      await page.getByRole("textbox", { name: "Vendor" }).fill("Northwind");
      await page.getByRole("textbox", { name: "Reason for the purchase" }).fill("Chairs");
    },
    async (process) => {
      await expect(page.getByText(`${process} is archived. Restore it first.`)).toBeVisible();
    },
  );
});
