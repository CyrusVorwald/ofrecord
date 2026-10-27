import { describe, expect, it } from "vitest";
import {
  identificationDetail,
  identificationText,
  providerName,
  signInFactorsOf,
} from "./identification.ts";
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
    expect(identificationText("chat_connected", null, "slack")).toBe(
      "Slack, with an account connected by signing in to OfRecord",
    );
    expect(identificationText("email_link", null)).toBe("Emailed link, single use");
  });

  it("reads multi-factor from the methods or a class known to need it, and nothing from silence", () => {
    const of = (methods: string[] | null, contextClass: string | null = null) =>
      signInFactorsOf({ methods, contextClass });
    expect(of(["pwd", "mfa"])).toBe("multi");
    expect(of(["pwd", "otp"])).toBe("multi");
    expect(of(["hwk", "face"])).toBe("multi");
    expect(of(["pwd"])).toBe("single");
    expect(of(["otp", "sms"])).toBe("single");
    expect(of(["pwd"], "phrh")).toBe("multi");
    expect(of(null, "urn:acr.login.gov:auth-only")).toBe("multi");
    expect(of(null, "http://idmanagement.gov/ns/assurance/aal/2")).toBe("multi");
    expect(of(null, "http://schemas.openid.net/pape/policies/2007/06/multi-factor")).toBe("multi");
    // Keycloak's default class says nothing about factors, and neither does an unknown method.
    expect(of(null, "1")).toBeNull();
    expect(of(["user", "geo"])).toBeNull();
    expect(of(null)).toBeNull();
  });

  it("says the factors and how long before deciding for a method resting on a sign-in", () => {
    const base = {
      identity_provider: "https://agency.okta.com",
      occurred_at: "2026-05-03T14:05:00Z",
    };
    expect(
      identificationDetail({
        ...base,
        identification_method: "signed_in",
        sign_in_factors: "multi",
        signed_in_at: "2026-05-03T14:01:00Z",
      }),
    ).toBe("Signed in through Okta, multi-factor, 4 minutes before deciding");
    expect(
      identificationDetail({
        ...base,
        identification_method: "email_link_signed_in",
        sign_in_factors: "single",
        signed_in_at: "2026-05-03T11:00:00Z",
      }),
    ).toBe("Emailed link, then signed in through Okta, single factor, 3 hours before deciding");
    expect(
      identificationDetail({
        ...base,
        identification_method: "signed_in",
        sign_in_factors: null,
        signed_in_at: null,
      }),
    ).toBe("Signed in through Okta, factors not stated");
    expect(
      identificationDetail({
        ...base,
        identification_method: "email_link",
        identity_provider: null,
        sign_in_factors: null,
        signed_in_at: null,
      }),
    ).toBe("Emailed link, single use");
  });
});
