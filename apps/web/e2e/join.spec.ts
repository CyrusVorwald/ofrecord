import type { Browser, Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { releaseJoinDomain } from "./support/notices.ts";
import { expectNoAxeViolations } from "./support/page.ts";

// Joining by email domain (owner, 22 October; review B1, B2, S1, S10): an administrator lets their
// own address's domain join, never a public mail service's; a colleague joins from the sign-up
// page, once on a double press; a removed address is refused; an invited one takes its invitation.

const databaseUrl = requireService("DATABASE_URL");
const DOMAIN = "example.com";

/** A fresh browser signed in at the identity provider as `username`, on the sign-up page. */
async function atSignUp(browser: Browser, username: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/auth/sign-up");
  await page.locator("#username").fill(`${username}@example.com`);
  await page.locator("#password").fill("password");
  await page.locator("#kc-login").click();
  await expect(page).toHaveURL("/auth/sign-up");
  return page;
}

test("a colleague joins by their address's domain, once; a removed one is refused, an invited one takes the invitation", {
  tag: "@desktop",
}, async ({ page, browser }) => {
  // The domain is the deployment's to give one organization, so one project runs this.
  // One organization holds a domain at a time.
  test.skip(!databaseUrl, "Needs DATABASE_URL to free the domain an earlier run held.");
  test.setTimeout(120_000);
  await releaseJoinDomain(databaseUrl as string, DOMAIN);
  const run = marker();
  const name = `Join ${run}`;
  // The reviewer makes an organization, whose administrator they are.
  await page.goto("/auth/sign-up");
  await page.locator("#username").fill("reviewer@example.com");
  await page.locator("#password").fill("password");
  await page.locator("#kc-login").click();
  await page.getByLabel("Organization name").fill(name);
  await page.getByLabel("Time zone").selectOption("America/Chicago");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL("/");
  const admin = api(page.request);
  const { slug } = (await admin.get<{ organization: { slug: string } }>("/api/v1/whoami"))
    .organization;
  // Whether the domain was added, so the cleanup deletes what exists and a refusal says so.
  let added = false;
  try {
    await page.goto("/settings/sign-in");
    await page.getByRole("button", { name: "Add domain" }).click();
    const form = page.getByRole("form", { name: "Add domain" });
    await expect(form.getByLabel("Domain")).toHaveValue(DOMAIN);
    await form.getByLabel("They join as").selectOption({ label: "Viewer" });
    // A public mail service's domain is refused.
    await form.getByLabel("Domain").fill("gmail.com");
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await expect(form.getByText(/gmail\.com is a public mail service's/)).toBeVisible();
    await form.getByLabel("Domain").fill(DOMAIN);
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText(`Anyone at ${DOMAIN} can now join`)).toBeVisible();
    added = true;
    await expect(page.getByText("Verified by your address there.")).toBeVisible();
    await expectNoAxeViolations(page);

    // A colleague at the domain is offered it, and a double press joins once.
    const colleague = await atSignUp(browser, "requester");
    await expect(colleague.getByText("Your address lets you join:")).toBeVisible();
    await colleague.getByRole("button", { name: `Join ${name}` }).dblclick();
    await expect(colleague).toHaveURL("/");
    const joined = await api(colleague.request).get<{ organization: { slug: string } }>(
      "/api/v1/whoami",
    );
    expect(joined.organization.slug).toBe(slug);
    const members = await admin.get<{
      items: { id: string; email: string; status: string }[];
    }>("/api/v1/members?limit=100");
    const requester = members.items.filter((m) => m.email === "requester@example.com");
    expect(requester).toHaveLength(1);
    await colleague.context().close();

    // Removed, the address is refused, even from a fresh sign-in.
    await admin.post(`/api/v1/members/${requester[0]?.id}/remove`);
    const removed = await atSignUp(browser, "requester");
    await expect(removed.getByRole("button", { name: `Join ${name}` })).toHaveCount(0);
    const refused = await removed.request.post("/auth/sign-up/join", {
      form: { organization: slug },
      headers: { origin: new URL(removed.url()).origin },
    });
    expect(refused.status()).toBe(403);
    expect(await refused.text()).toContain("An administrator removed this address.");
    await removed.context().close();

    // Invited, the address joins by its invitation: the member the administrator invited.
    const viewer = (
      await admin.get<{ items: { id: string; name: string }[] }>("/api/v1/roles")
    ).items.find((r) => r.name === "Viewer");
    const invited = await admin.post<{ actor_id: string }>("/api/v1/members", {
      email: "approver@example.com",
      grants: [{ role_id: viewer?.id, project_id: null }],
    });
    const approver = await atSignUp(browser, "approver");
    await approver.getByRole("button", { name: `Join ${name}` }).click();
    await expect(approver).toHaveURL("/");
    const who = await api(approver.request).get<{ actor: { id: string } }>("/api/v1/whoami");
    expect(who.actor.id).toBe(invited.actor_id);
    await approver.context().close();
  } finally {
    if (added) await admin.delete(`/api/v1/organization/join-domains/${DOMAIN}`);
  }
});
