import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { newestApiVersion } from "@ofrecord/schemas/api-versions";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";

/**
 * Apps and webhooks in the settings (ADR 0014): an administrator installs a private App from its
 * manifest, reads each Scope with its purpose before granting it, ticks the sensitive one, keeps
 * the secrets shown once, and uninstalls it, told first what that stops; then adds a webhook, sees
 * its delivery in the log, and sends it again.
 */
test("an administrator installs an app, then uninstalls it", async ({ page, signedIn }) => {
  test.setTimeout(90_000);
  const run = marker();
  const name = `Expense sync ${run}`;
  await signedIn("admin");
  await page.goto("/settings/apps");
  // Install app opens on the manifest its maker hands over (SA-11).
  await page.getByRole("button", { name: "Install app", expanded: false }).click();
  await page.getByLabel("Manifest").fill(
    JSON.stringify({
      slug: `expense-${run}`,
      name,
      publisher: "Kettle Basin IT",
      api_version: "2026-10-11",
      scopes: [
        { operation: "list-cases", purpose: "Find the purchase requests it filed." },
        { operation: "create-webhook", purpose: "Hear when a request is decided." },
      ],
    }),
  );
  await page.getByRole("button", { name: "Review" }).click();
  const consent = page.getByRole("form", { name: `Install ${name}` });
  await expect(consent.getByText("Find the purchase requests it filed.")).toBeVisible();
  // The tick names the operation plainly and which risk it carries (SA-11).
  await consent
    .getByRole("checkbox", {
      name: "Allow Create webhook. It reaches someone outside the organization.",
    })
    .check();
  const purchasing = consent.getByRole("checkbox", { name: "Purchasing", exact: true });
  await purchasing.check();
  await consent.getByRole("button", { name: "Install" }).click();
  const secrets = page.getByRole("dialog", { name: `${name} is installed` });
  await expect(secrets.getByText(/^appsecret_/)).toBeVisible();
  await secrets.getByRole("button", { name: "Done" }).click();

  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByText("Allowed by name.")).toBeVisible();
  await page.getByRole("button", { name: "Uninstall" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText(`Uninstall ${name}. Its tokens stop at once.`)).toBeVisible();
  await confirm.getByRole("button", { name: "Uninstall" }).click();
  await expect(page.getByText("Uninstalled", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Uninstall" })).toHaveCount(0);
});

test("a webhook delivers, signed, and its log sends a delivery again", async ({
  page,
  signedIn,
  person,
}) => {
  test.setTimeout(90_000);
  const run = marker();
  // Each body with its webhook-id, which a delivery sent again keeps (deliveries.ts).
  const received: { id: string; body: string }[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      // A new webhook's ping is not the event this test waits for.
      if (req.headers["webhook-signature"] && !body.includes('"type":"ping"'))
        received.push({ id: String(req.headers["webhook-id"]), body });
      res.end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  try {
    await signedIn("admin");
    await page.goto("/settings/webhooks");
    await page.getByRole("button", { name: "Add webhook", expanded: false }).click();
    const form = page.getByRole("form", { name: "Add a webhook" });
    await form.getByLabel("Address").fill(url);
    await form.getByLabel("Description").fill(`Installs ${run}`);
    await form.getByRole("radio", { name: "Choose events" }).check();
    await form.getByRole("checkbox", { name: "An app was installed or changed" }).check();
    await form.getByRole("button", { name: "Add webhook" }).click();
    await expect(page.getByText(/^whsec_/)).toBeVisible();
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("heading", { name: `Installs ${run}`, level: 1 })).toBeVisible();

    // An installation's change is an event the administrator reads.
    const admin = await person("admin");
    const projects = await api(admin.ctx).get<{ items: { id: string; slug: string }[] }>(
      "/api/v1/projects",
    );
    const project = projects.items.find((p) => p.slug === "purchasing");
    await api(admin.ctx).post("/api/v1/installations", {
      manifest: {
        slug: `hooked-${run}`,
        name: `Hooked ${run}`,
        api_version: "2026-10-11",
        scopes: [{ operation: "list-cases", purpose: "Read cases." }],
      },
      project_ids: [project?.id],
    });
    await expect.poll(() => received.length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(JSON.parse(received[0]?.body as string)).toMatchObject({
      type: "installation.changed",
      // The webhook's, its owner's newest when made.
      api_version: newestApiVersion,
    });

    // The log hears each try as it is logged (exploratory X-S9), so no reload is needed.
    const log = page.getByRole("list", { name: "Recent deliveries" });
    const event = log.getByRole("button", { name: /installation\.changed/ }).first();
    await expect(event).toBeVisible({ timeout: 30_000 });
    await expect(event).toContainText("Delivered");
    await event.click();
    await log.getByRole("button", { name: "Send again" }).click();
    // The same delivery again, by its id: another worker's install in the Organization is an
    // event this webhook takes too, so a count alone could be met by it. This receiver answers
    // every try with 200, so nothing is retried, and an id seen twice is the one Send again sent.
    const twice = () => received.some((r, i) => received.findIndex((s) => s.id === r.id) !== i);
    await expect.poll(twice, { timeout: 30_000 }).toBe(true);
    await expect(log.getByText(/^Try 2/)).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Remove" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await expect(page).toHaveURL(/\/settings\/webhooks$/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // A test that stopped before Remove leaves no webhook retrying against the closed receiver.
    const admin = api((await person("admin")).ctx);
    const hooks = await admin.get<{ items: { id: string; description: string | null }[] }>(
      "/api/v1/webhooks",
    );
    for (const hook of hooks.items.filter((h) => h.description === `Installs ${run}`))
      await admin.delete(`/api/v1/webhooks/${hook.id}`);
  }
});

test("an app's row menu uninstalls it from the list, asked first, sent once confirmed (SET-X1)", async ({
  page,
  signedIn,
}) => {
  const run = marker();
  const name = `Row app ${run}`;
  const admin = await signedIn("admin");
  const projects = await api(admin.ctx).get<{ items: { id: string; slug: string }[] }>(
    "/api/v1/projects",
  );
  await api(admin.ctx).post("/api/v1/installations", {
    manifest: {
      slug: `row-app-${run.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      name,
      api_version: newestApiVersion,
      scopes: [{ operation: "list-cases", purpose: "Read cases." }],
    },
    project_ids: [projects.items.find((p) => p.slug === "purchasing")?.id],
  });
  await page.goto("/settings/apps");
  const row = page.getByRole("list", { name: "Installed apps" }).getByRole("link", { name });
  await row.focus();
  await page.keyboard.press("Shift+F10");
  const uninstalled = page.waitForRequest(
    (r) => r.method() === "POST" && /\/uninstall$/.test(r.url()),
  );
  await page.getByRole("menuitem", { name: "Uninstall…" }).click();
  const confirm = page.getByRole("alertdialog", { name: `Uninstall ${name}?` });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Uninstall" }).click();
  await uninstalled;
  const gone = page.getByRole("list", { name: "Uninstalled apps" }).getByRole("link", { name });
  await expect(gone).toBeVisible();
  await expect(gone).toBeFocused();
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
});
