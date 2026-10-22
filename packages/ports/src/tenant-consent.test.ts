import { memoryTenantConsent, tenantConsentContract } from "./testing/index.ts";

/** The tenant claim's fake, which the service's tests use, meets the port's contract. */
tenantConsentContract("memory", () => {
  const tenant = "00000000-0000-4000-8000-0000000000bb";
  const port = memoryTenantConsent(tenant);
  return {
    port,
    tenant,
    redirectUri: "https://ofrecord.test/microsoft/consented",
    // The provider's pages send the browser straight back: the consent with its tenant, the
    // sign-in with the code its ID token would answer for.
    async follow(url) {
      const asked = new URL(url);
      if (asked.pathname.endsWith("/adminconsent")) return asked.searchParams;
      const at = asked.pathname.split("/")[1] ?? "";
      return new URLSearchParams({ code: `rowan|${at}|${asked.searchParams.get("nonce") ?? ""}` });
    },
    withdraw: () => port.unconsented.add(tenant),
    outage: () => {
      port.away = true;
    },
  };
});
