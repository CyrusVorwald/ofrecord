import { describe, expect, it } from "vitest";
import { identificationText, providerName } from "./identification.ts";
import { identificationMethods } from "./lists.ts";

describe("identification", () => {
  it("names a provider people know, else the issuer's host and path", () => {
    expect(
      providerName("https://login.microsoftonline.com/0190a000-0000-7000-8000-000000000001/v2.0"),
    ).toBe("Microsoft Entra ID");
    expect(providerName("https://login.microsoftonline.us/tenant/v2.0")).toBe("Microsoft Entra ID");
    expect(providerName("https://accounts.google.com")).toBe("Google");
    expect(providerName("https://agency.okta-gov.com/oauth2/default")).toBe("Okta");
    expect(providerName("https://secure.login.gov")).toBe("Login.gov");
    expect(providerName("http://localhost:8080/realms/ofrecord/")).toBe(
      "localhost:8080/realms/ofrecord",
    );
    expect(providerName("not a url")).toBe("not a url");
  });

  it("says every method, and the provider only where the method rests on a sign-in", () => {
    for (const method of identificationMethods)
      expect(identificationText(method, null)).not.toBe("");
    // An Agent is named as itself, never as a person or a token, even beside an issuer (ADR 0017).
    expect(identificationText("agent", "https://accounts.google.com")).toBe(
      "An agent OfRecord runs, as its own actor",
    );
    expect(identificationText("signed_in", "https://accounts.google.com")).toBe(
      "Signed in through Google",
    );
    expect(identificationText("email_link_signed_in", "https://accounts.google.com")).toBe(
      "Emailed link, then signed in through Google",
    );
    expect(identificationText("chat_same_tenant", "https://login.microsoftonline.com/t/v2.0")).toBe(
      "Teams, signed in to the organization's Microsoft Entra tenant",
    );
    expect(identificationText("email_link", null)).toBe("Emailed link, single use");
  });
});
