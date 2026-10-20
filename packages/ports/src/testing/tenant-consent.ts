import { PortError } from "../errors.ts";
import type { TenantConsentPort } from "../tenant-consent.ts";

/**
 * Entra's admin consent and the sign-in after it, for the service's tests: consent is given in
 * `tenant`, and a code is `<account>|<tenant>|<nonce>`, the tenant and nonce its ID token would
 * name. A tenant in `unconsented` gives the app no token.
 */
export function memoryTenantConsent(
  tenant: string,
): TenantConsentPort & { unconsented: Set<string> } {
  const unconsented = new Set<string>();
  return {
    unconsented,
    consentUrl: ({ state, redirectUri }) =>
      `https://login.example/organizations/v2.0/adminconsent?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}&tenant=${tenant}`,
    signInUrl: ({ tenant: at, state, nonce, redirectUri }) =>
      `https://login.example/${at}/oauth2/v2.0/authorize?state=${encodeURIComponent(state)}&nonce=${nonce}&redirect_uri=${encodeURIComponent(redirectUri)}`,
    async confirm({ tenant: asked, code, nonce }) {
      const [account = "", tenantId = "", said = ""] = code.split("|");
      if (tenantId !== asked || said !== nonce)
        throw new PortError("invalid_input", "That sign-in was not to the tenant consented.");
      if (unconsented.has(tenantId))
        throw new PortError("not_consented", "The app is not consented in that tenant.");
      return { tenantId, subject: `oid-${account}`, account };
    },
  };
}
