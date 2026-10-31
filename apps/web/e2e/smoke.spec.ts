import { expect, test } from "./support/fixtures.ts";
import { policyViolations, watchPolicy } from "./support/page.ts";

// The server sends an unsigned page request to sign-in, so the shell is judged signed in.
test("a signed-in member lands in the app shell", async ({ page, signedIn }) => {
  // A member, not the administrator, whom an organization with no case yet (a fresh run's seed)
  // greets with Getting started at `/`.
  await signedIn("requester");
  // A resource that fails to load under load is the network's, not the page's.
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) {
      consoleErrors.push(message.text());
    }
  });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  // Registered before any script of the page runs, so a refused inline script is caught.
  await watchPolicy(page);

  const response = await page.goto("/");
  // The first page is the Inbox, in the shell.
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByRole("main")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeAttached();

  // Hydration proves the scripts ran under the policy: the root layout marks it in an effect.
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  const policy = response?.headers()["content-security-policy"];
  const nonce = policy && /'nonce-([^']+)'/.exec(policy)?.[1];
  expect(nonce, "the page's Content Security Policy names a nonce").toBeTruthy();
  await expect(page.locator('meta[property="csp-nonce"]')).toHaveAttribute(
    "content",
    nonce as string,
  );
  expect(await policyViolations(page)).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
