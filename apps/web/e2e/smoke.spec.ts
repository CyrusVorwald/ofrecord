import { expect, test } from "@playwright/test";
import { organizationSlug } from "./support/env";
import { signIn } from "./support/session";

declare global {
  interface Window {
    __policyViolations?: string[];
  }
}

// The server sends an unsigned page request to sign-in, so the shell is judged signed in.
test("the app shell renders for a signed-in Member", async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  const origin = baseURL as string;
  const scripted = testInfo.project.use.javaScriptEnabled !== false;
  const admin = await signIn(playwright, origin, organizationSlug(), "admin");
  try {
    const { cookies } = await admin.ctx.storageState();
    await page.context().addCookies(cookies);
    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    // Registered before any script of the page runs, so a refused inline script is caught.
    await page.addInitScript(() => {
      window.__policyViolations = [];
      document.addEventListener("securitypolicyviolation", (event) => {
        window.__policyViolations?.push(`${event.violatedDirective} ${event.blockedURI}`);
      });
    });

    const response = await page.goto("/");
    await expect(page.getByRole("heading", { name: "OfRecord" })).toBeVisible();
    if (!scripted) return;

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
    expect(consoleErrors).toEqual([]);
  } finally {
    await admin.ctx.dispose();
  }
});
