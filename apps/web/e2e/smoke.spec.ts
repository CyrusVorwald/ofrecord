import { expect, test } from "@playwright/test";
import { signedInPage } from "./support/session";

declare global {
  interface Window {
    __policyViolations?: string[];
  }
}

// The server sends an unsigned page request to sign-in, so the shell is judged signed in.
test("a signed-in member lands in the app shell", async ({ page, playwright, baseURL }) => {
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  try {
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
    await page.addInitScript(() => {
      window.__policyViolations = [];
      document.addEventListener("securitypolicyviolation", (event) => {
        window.__policyViolations?.push(`${event.violatedDirective} ${event.blockedURI}`);
      });
    });

    const response = await page.goto("/");
    // The first page is the first Project's cases, in the shell.
    await expect(page).toHaveURL(/\/projects\/purchasing\/cases$/);
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Cases" })).toBeAttached();

    // Hydration proves the scripts ran under the policy: the root layout marks it in an effect.
    await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
    const policy = response?.headers()["content-security-policy"];
    // The production process always sends a policy; the Vite dev server sends none.
    if (process.env.E2E_BASE_URL) expect(policy, "the page's Content Security Policy").toBeTruthy();
    if (policy) {
      const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
      expect(nonce, "the policy names a nonce").toBeTruthy();
      await expect(page.locator('meta[property="csp-nonce"]')).toHaveAttribute(
        "content",
        nonce as string,
      );
    }
    expect(await page.evaluate(() => window.__policyViolations ?? [])).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await admin.ctx.dispose();
  }
});
