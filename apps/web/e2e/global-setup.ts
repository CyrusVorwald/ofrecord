import { readFileSync } from "node:fs";

/**
 * Adds the realm's bouncer to Keycloak when it is missing, so the delivery tests have a person
 * whose address the local mail adapter reports bounced (docs/deployment-profiles.md, Email).
 * Keycloak imports the realm only when it first starts (compose.yaml), so a stack started before
 * the bouncer was added to `dev/keycloak/ofrecord-realm.json` lacks it; recreating Keycloak would
 * sign out every checkout sharing it. This only ever creates that one user, read from the realm
 * file, and changes nothing else: it is looked up by its exact username first, and a create that
 * finds it made meanwhile by another checkout's run is taken as done.
 */
export default async function globalSetup() {
  const issuer = process.env.OIDC_ISSUER;
  if (!issuer)
    throw new Error("OIDC_ISSUER is not set, so the browser tests cannot reach Keycloak.");
  const { origin, pathname } = new URL(issuer);
  const realm = pathname.split("/").at(-1) ?? "";
  const { users } = JSON.parse(
    readFileSync(new URL("../../../dev/keycloak/ofrecord-realm.json", import.meta.url), "utf8"),
  ) as { users: { username: string }[] };
  const bouncer = users.find((u) => u.username === "bouncer");
  if (!bouncer) throw new Error("The realm file has no user bouncer.");

  const reach = async (what: string, url: string, init?: RequestInit) => {
    try {
      return await fetch(url, init);
    } catch (error) {
      throw new Error(`Keycloak at ${origin} could not be reached to ${what}: ${String(error)}`);
    }
  };
  const token = await reach(
    "sign in as its administrator",
    `${origin}/realms/master/protocol/openid-connect/token`,
    {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "password",
        client_id: "admin-cli",
        username: process.env.KEYCLOAK_ADMIN || "admin",
        password: process.env.KEYCLOAK_ADMIN_PASSWORD || "admin",
      }),
    },
  );
  if (!token.ok) throw new Error(`Keycloak refused the administrator's sign-in (${token.status}).`);
  const { access_token } = (await token.json()) as { access_token: string };
  const headers = { authorization: `Bearer ${access_token}`, "content-type": "application/json" };
  const usersUrl = `${origin}/admin/realms/${encodeURIComponent(realm)}/users`;

  const found = await reach("look up the bouncer", `${usersUrl}?username=bouncer&exact=true`, {
    headers,
  });
  if (!found.ok) throw new Error(`Keycloak would not look up the bouncer (${found.status}).`);
  if (((await found.json()) as unknown[]).length > 0) return;
  const made = await reach("add the bouncer", usersUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(bouncer),
  });
  if (made.ok) return;
  if (made.status !== 409)
    throw new Error(`Keycloak would not add the bouncer (${made.status}): ${await made.text()}`);
  // A 409 is another checkout's run adding it meanwhile, or another user holding its address.
  const again = await reach("look up the bouncer", `${usersUrl}?username=bouncer&exact=true`, {
    headers,
  });
  if (!again.ok || ((await again.json()) as unknown[]).length === 0)
    throw new Error(
      "Keycloak refused the bouncer as a conflict, yet has no user bouncer: another user may hold its address.",
    );
}
