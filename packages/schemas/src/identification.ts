import type { IdentificationMethod } from "./lists.ts";

/**
 * How a Decision's person was identified, as a person reads it (docs/security.md, Identification at
 * decision): the case history's identifiers and the Audit package say it the same way. No zod, so
 * the web app imports it.
 */
const methodText: Record<IdentificationMethod, string> = {
  signed_in: "Signed in",
  email_link: "Emailed link, single use",
  email_link_signed_in: "Emailed link, then signed in",
  participant_link: "Emailed link to an external participant, single use",
  chat_connected: "A chat account connected by signing in to OfRecord",
  chat_same_tenant: "Teams, signed in to the organization's Microsoft Entra tenant",
  api_token: "API token",
  check: "A check",
  system: "The system",
  agent: "An agent OfRecord runs, as its own actor",
};

/** Issuers whose host names a provider people know by name. */
const knownHosts: [RegExp, string][] = [
  [/^login\.microsoftonline\.(com|us|de)$/, "Microsoft Entra ID"],
  [/^accounts\.google\.com$/, "Google"],
  [/(^|\.)okta(-gov)?\.com$/, "Okta"],
  [/(^|\.)login\.gov$/, "Login.gov"],
];

/**
 * A sign-in issuer as a person reads it: a provider known by name, else its host and path, so
 * "https://id.example.test/realms/acme" reads "id.example.test/realms/acme". An Entra issuer's path
 * holds the tenant's id, which the name stands for.
 */
export function providerName(issuer: string): string {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return issuer;
  }
  const known = knownHosts.find(([host]) => host.test(url.hostname));
  if (known) return known[1];
  return `${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

/** The platforms a chat account is connected on, as a person reads them. */
const chatNames: Record<string, string> = { teams: "Teams", slack: "Slack" };

/**
 * "Signed in through Microsoft Entra ID", "Emailed link, single use", "Slack, with an account
 * connected by signing in to OfRecord": a connected chat account names its platform, the Decision's
 * channel, where the caller passes it.
 */
export function identificationText(
  method: IdentificationMethod,
  provider: string | null,
  channel?: string,
): string {
  const platform = channel ? chatNames[channel] : undefined;
  if (method === "chat_connected" && platform)
    return `${platform}, with an account connected by signing in to OfRecord`;
  const text = methodText[method];
  return provider && (method === "signed_in" || method === "email_link_signed_in")
    ? `${text} through ${providerName(provider)}`
    : text;
}
