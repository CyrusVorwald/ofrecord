import { expect, test } from "./support/fixtures.ts";

// The fake Slack workspace and Teams tenant belong to one Organization in the deployment
// (chat_workspaces_live_unique, the tenant's claim), so these tests sign in to the shared seeded one.
test.use({ sharedOrganization: true });

/**
 * OfRecord's tab in Teams (ADR 0014, Boundary installs), as far as a browser outside Teams can go:
 * the tab's page says what it is and links to OfRecord, since Teams' SDK finds no Teams around it;
 * and the tab's sign-in takes a single sign-on token the local fake Teams issues for the app,
 * verified against its Entra keys, and answers a person OfRecord has not seen sign in through that
 * tenant with how to, never a session.
 */
const DEV_TEAMS_APP_ID = "00000000-0000-4000-8000-0000000000aa";
const DEV_TEAMS_TENANT = "00000000-0000-4000-8000-0000000000bb";

test("the tab's address opened in a browser goes straight to OfRecord, with no wait on Teams (ET-12)", {
  tag: "@once",
}, async ({ page, signedIn }) => {
  await signedIn("approver");
  const started = Date.now();
  await page.goto("/teams?view=work");
  await expect(page).toHaveURL(/\/work$/, { timeout: 2_000 });
  expect(Date.now() - started).toBeLessThan(3_000);
});

test("Teams' own load, marked by the manifest, outside Teams says it is Teams' tab and links to OfRecord", {
  tag: "@once",
}, async ({ page, signedIn }) => {
  await signedIn("approver");
  await page.goto("/teams?host=teams&view=work");
  await expect(page.getByText("This page is OfRecord's tab in Microsoft Teams.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("link", { name: "Open OfRecord" })).toHaveAttribute("href", "/work");
});

test("the tab's sign-in verifies Teams' token and names no one OfRecord has not seen sign in through the tenant", {
  tag: "@once",
}, async ({ page, origin }) => {
  const host = new URL(origin).host;
  const issued = await page.request.post(`${origin}/fake-teams/sso`, {
    data: {
      tenantId: DEV_TEAMS_TENANT,
      userId: "oid-never-signed-in",
      name: "Ada in Teams",
      audience: `api://${host}/${DEV_TEAMS_APP_ID}`,
    },
  });
  const { token } = (await issued.json()) as { token: string };
  const answered = await page.request.post(`${origin}/auth/teams`, { data: { token } });
  expect(answered.status()).toBe(404);
  expect(await answered.json()).toMatchObject({
    error: {
      message:
        "Sign in to OfRecord once in your browser with your Microsoft account, then open OfRecord in Teams again.",
    },
  });
  expect(answered.headers()["set-cookie"]).toBeUndefined();
  const elsewhere = await page.request.post(`${origin}/fake-teams/sso`, {
    data: { tenantId: DEV_TEAMS_TENANT, userId: "oid-x", audience: "api://elsewhere/app" },
  });
  const refused = await page.request.post(`${origin}/auth/teams`, {
    data: { token: ((await elsewhere.json()) as { token: string }).token },
  });
  expect(refused.status()).toBe(401);
});
