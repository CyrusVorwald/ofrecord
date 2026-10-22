import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isPortError, PortError } from "../errors.ts";
import type { TenantConsentPort } from "../tenant-consent.ts";

/**
 * What the tenant consent contract runs against: the adapter on a stand-in for the provider; the
 * tenant its administrator consents in; `follow`, which takes a browser to one of the port's pages
 * and answers the query the provider sends it back with; and two turns of the provider: the app's
 * consent withdrawn in the tenant, and its token service failing on the next call.
 */
export interface TenantConsentFixture {
  port: TenantConsentPort;
  tenant: string;
  redirectUri: string;
  follow(url: string): Promise<URLSearchParams>;
  withdraw(): void;
  outage(): void;
}

const VERIFIER = "a-verifier-of-at-least-forty-three-characters-long-xyz";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

const errorOf = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );

/**
 * Behaviour every tenant consent adapter must show (static review SB-1): the tenant is the
 * provider's word, never the browser's; a sign-in elsewhere or with another nonce does not hold; a
 * tenant that withdrew consent is `not_consented`; and a provider that is away is never mistaken
 * for one that refused.
 */
export function tenantConsentContract(
  name: string,
  make: () => TenantConsentFixture | Promise<TenantConsentFixture>,
) {
  /** The code a sign-in to `tenant` with `nonce` brings back. */
  const signIn = async (f: TenantConsentFixture, nonce: string) => {
    const back = await f.follow(
      f.port.signInUrl({
        tenant: f.tenant,
        state: "st-2",
        challenge: CHALLENGE,
        nonce,
        redirectUri: f.redirectUri,
      }),
    );
    return back.get("code") ?? "";
  };
  const confirm = (
    f: TenantConsentFixture,
    code: string,
    input: { tenant?: string; nonce?: string } = {},
  ) =>
    f.port.confirm({
      tenant: input.tenant ?? f.tenant,
      code,
      verifier: VERIFIER,
      nonce: input.nonce ?? "n-1",
      redirectUri: f.redirectUri,
    });

  describe(`${name} tenant consent contract`, () => {
    it("names the tenant consented in, and confirms it by a sign-in there", async () => {
      const f = await make();
      const consented = await f.follow(
        f.port.consentUrl({ state: "st-1", redirectUri: f.redirectUri }),
      );
      expect(consented.get("tenant")).toBe(f.tenant);
      expect(consented.get("state")).toBe("st-1");
      const confirmed = await confirm(f, await signIn(f, "n-1"));
      expect(confirmed.tenantId).toBe(f.tenant);
      expect(confirmed.subject).not.toBe("");
      expect(confirmed.account).not.toBe("");
    });

    it("refuses with invalid_input a sign-in with another nonce, and one read against another tenant", async () => {
      const f = await make();
      const nonce = await errorOf(confirm(f, await signIn(f, "n-1"), { nonce: "other" }));
      expect(isPortError(nonce, "invalid_input"), String(nonce)).toBe(true);
      const elsewhere = await errorOf(
        confirm(f, await signIn(f, "n-1"), { tenant: "11111111-1111-4111-8111-111111111111" }),
      );
      expect(isPortError(elsewhere, "invalid_input"), String(elsewhere)).toBe(true);
    });

    it("refuses with not_consented where the app has no consent of its own", async () => {
      const f = await make();
      const code = await signIn(f, "n-1");
      f.withdraw();
      const error = await errorOf(confirm(f, code));
      expect(isPortError(error, "not_consented"), String(error)).toBe(true);
    });

    it("refuses as the outage it is, timeout or provider_error, never not_consented, when the provider is away", async () => {
      const f = await make();
      const code = await signIn(f, "n-1");
      f.outage();
      const error = await errorOf(confirm(f, code));
      expect(isPortError(error), String(error)).toBe(true);
      expect(["timeout", "provider_error"]).toContain((error as PortError).code);
    });
  });
}

/**
 * Entra's admin consent and the sign-in after it, for the service's tests: consent is given in
 * `tenant`, and a code is `<account>|<tenant>|<nonce>`, the tenant and nonce its ID token would
 * name. A tenant in `unconsented` gives the app no token; while `away`, the token service fails.
 */
export function memoryTenantConsent(
  tenant: string,
): TenantConsentPort & { unconsented: Set<string>; away: boolean } {
  const unconsented = new Set<string>();
  const port = {
    unconsented,
    away: false,
    consentUrl: ({ state, redirectUri }: { state: string; redirectUri: string }) =>
      `https://login.example/organizations/v2.0/adminconsent?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}&tenant=${tenant}`,
    signInUrl: ({
      tenant: at,
      state,
      nonce,
      redirectUri,
    }: {
      tenant: string;
      state: string;
      nonce: string;
      redirectUri: string;
    }) =>
      `https://login.example/${at}/oauth2/v2.0/authorize?state=${encodeURIComponent(state)}&nonce=${nonce}&redirect_uri=${encodeURIComponent(redirectUri)}`,
    async confirm({ tenant: asked, code, nonce }: { tenant: string; code: string; nonce: string }) {
      const [account = "", tenantId = "", said = ""] = code.split("|");
      if (tenantId !== asked || said !== nonce)
        throw new PortError("invalid_input", "That sign-in was not to the tenant consented.");
      if (port.away) throw new PortError("provider_error", "The token service is away.");
      if (unconsented.has(tenantId))
        throw new PortError("not_consented", "The app is not consented in that tenant.");
      return { tenantId, subject: `oid-${account}`, account };
    },
  };
  return port;
}
